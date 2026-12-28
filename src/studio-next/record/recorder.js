// The recorder the Record screen talks to, made from what the browser gives. The fake with
// the same calls is fakeRecorder.js. The engine's version takes this one's place later.
//
//   state / subscribe(fn)
//   open(inputId?)        ask for the microphone and listen
//   setOutput(id)         where the browser lets a page choose
//   setHear(on)
//   start(plan)           { id, project, meta, countIn (s), lead (s) }: keeps samples from
//                         countIn after now
//   stop()                -> { id, rate, seconds, shift, gaps, data } (null if nothing)
//   samples(id), recordings(project), forget(id), finish(id)
//   check()               the timing check; state.timing says how it went
//   setShift(ms)          by hand
//   play(list) / stopPlaying()   list: [{ audio, at (s from now), skip (s), length (s) }]
//   tuner()               Hz or null
//   close()
//
// Approximate until the engine records: the take starts within a few milliseconds of the
// bar line, not on its sample; playback is scheduled with Web Audio beside the beat, not
// inside it; "Hear myself" goes through the browser's own buffers.
import workletUrl from './capture.worklet.js?url&no-inline';
import { measureLoopback, probeSignal } from '../../utils/latencyProbe.js';
import { detectPitch } from './pitch.js';
import { createTakeStore } from './takeStore.js';

const TIMING = 'songboard.timing';
const LEAD = 0.01; // seconds: playback is asked for and starts in the same breath as the beat

export const kindOfOutput = (label = '') =>
  /bluetooth|airpods|buds\b|wireless/i.test(label)
    ? 'bluetooth'
    : /headphone|headset|earphone/i.test(label)
      ? 'headphones'
      : 'speakers';

/** 0 to 1 over the top 48 dB. */
export const levelOf = (peak) => Math.max(0, Math.min(1, 1 + (20 * Math.log10(peak || 1e-6)) / 48));

export function createRecorder(
  context,
  {
    media = globalThis.navigator?.mediaDevices,
    storage = globalThis.localStorage,
    store = createTakeStore(),
    newId = () => globalThis.crypto.randomUUID(),
  } = {}
) {
  let state = {
    mic: 'off', // off | asking | ready | blocked | none
    inputs: [],
    inputId: '',
    input: '',
    outputs: [],
    outputId: '',
    output: '',
    canChooseOutput: typeof context.setSinkId === 'function',
    processed: false, // the browser kept echo cancellation or the like on
    level: 0,
    hold: 0,
    over: false,
    hear: false,
    recording: false,
    wave: [],
    gaps: 0,
    error: null, // 'storage' when a chunk could not be written
    timing: { phase: 'idle', ms: null },
    freeMinutes: null,
    buffers: new Map(),
  };
  const listeners = new Set();
  const set = (part) => {
    state = { ...state, ...part };
    for (const fn of listeners) fn();
  };

  let stream = null;
  let source = null;
  let node = null;
  let analyser = null;
  let monitor = null;
  let loading = null;
  let take = null; // { id, record, written: Promise, release }
  let done = null;
  let probe = null; // collects samples for the timing check
  let holdAt = 0;
  let overUntil = 0;
  const playing = new Set();

  const pair = () => `${state.input}|${state.output}`;
  const timings = () => {
    try {
      return JSON.parse(storage.getItem(TIMING)) || {};
    } catch {
      return {};
    }
  };
  const stored = () => timings()[pair()] ?? null;

  function onMessage({ data }) {
    if (data.type === 'level') {
      const now = context.currentTime;
      const level = levelOf(data.peak);
      if (data.peak >= 0.98) overUntil = now + 2;
      let hold = state.hold;
      if (level >= hold || now - holdAt > 1.5) {
        hold = level;
        holdAt = now;
      }
      set({
        level,
        hold,
        over: now < overUntil,
        wave: state.recording ? [...state.wave, Math.round(level * 100) / 100] : state.wave,
      });
    } else if (data.type === 'chunk') {
      if (probe) probe.parts.push(data.data);
      else if (take) {
        const { id } = take;
        take.written = take.written
          .then(() => store.chunk(id, data.i, data.data))
          .catch(() => set({ error: 'storage' }));
      }
    } else if (data.type === 'gap') set({ gaps: state.gaps + 1 });
    else if (data.type === 'done') done?.();
  }

  async function prepare() {
    loading ||= context.audioWorklet.addModule(workletUrl).catch((error) => {
      loading = null;
      throw error;
    });
    await loading;
    // Not awaited: before the first press on the page the browser keeps the context still.
    context.resume?.();
  }

  async function devices() {
    const all = await media.enumerateDevices();
    const named = (kind) =>
      all
        .filter((d) => d.kind === kind && d.deviceId && d.deviceId !== 'communications')
        .map((d) => ({ id: d.deviceId, label: d.label }));
    return { inputs: named('audioinput'), outputs: named('audiooutput') };
  }

  function shut() {
    stream?.getTracks().forEach((track) => {
      track.onended = null;
      track.stop();
    });
    source?.disconnect();
    node?.disconnect();
    monitor?.disconnect();
    analyser?.disconnect();
    stream = source = node = monitor = analyser = null;
  }

  async function space() {
    const estimate = await globalThis.navigator?.storage?.estimate?.().catch(() => null);
    if (estimate?.quota)
      set({
        freeMinutes: Math.floor(
          (estimate.quota - (estimate.usage || 0)) / (context.sampleRate * 4 * 60)
        ),
      });
  }

  async function open(inputId = '') {
    if (state.recording) return;
    if (!media?.getUserMedia) return set({ mic: 'none' });
    set({ mic: 'asking' });
    try {
      await prepare();
      const next = await media.getUserMedia({
        audio: {
          ...(inputId ? { deviceId: { exact: inputId } } : {}),
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
      shut();
      stream = next;
      const track = stream.getAudioTracks()[0];
      const got = track.getSettings();
      track.onended = () => {
        if (take) api.stop().then((result) => api.onLost?.(result));
        shut();
        set({ mic: 'none', level: 0, hold: 0 });
      };
      source = context.createMediaStreamSource(stream);
      node = new AudioWorkletNode(context, 'songboard-capture', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
        channelCount: 1,
        channelCountMode: 'explicit',
      });
      node.port.onmessage = onMessage;
      source.connect(node);
      node.connect(context.destination); // silent; it keeps the node running
      analyser = context.createAnalyser();
      analyser.fftSize = 4096;
      source.connect(analyser);
      monitor = context.createGain();
      monitor.gain.value = state.hear ? 1 : 0;
      source.connect(monitor);
      monitor.connect(context.destination);
      const { inputs, outputs } = await devices();
      const out = outputs.find((d) => d.id === (context.sinkId || 'default')) || outputs[0] || null;
      set({
        mic: 'ready',
        inputs,
        inputId: got.deviceId || inputId,
        input: track.label || '',
        outputs,
        outputId: out?.id || '',
        output: (out?.label || '').replace(/^Default - /, ''),
        processed: Boolean(got.echoCancellation || got.noiseSuppression || got.autoGainControl),
      });
      set({ timing: { phase: 'idle', ms: stored() } });
      await space();
    } catch (error) {
      set({
        mic:
          error.name === 'NotAllowedError' || error.name === 'SecurityError' ? 'blocked' : 'none',
      });
    }
  }

  const deviceChange = () => {
    if (state.mic === 'ready' && !state.recording) open(state.inputId);
    else if (state.mic === 'none') open();
  };
  media?.addEventListener?.('devicechange', deviceChange);
  const wake = () => context.state === 'suspended' && context.resume?.();
  globalThis.addEventListener?.('pointerdown', wake);
  globalThis.addEventListener?.('keydown', wake);

  async function start({ project, meta, countIn = 0 }) {
    if (!node || take) return null;
    await context.resume?.();
    const id = newId();
    const record = { id, project, rate: context.sampleRate, meta, done: false };
    // Held while recording, so another tab does not take this for an interrupted recording.
    let release = () => {};
    globalThis.navigator?.locks?.request(
      `songboard-take-${id}`,
      () => new Promise((resolve) => (release = resolve))
    );
    await store.put(record);
    take = { id, record, written: Promise.resolve(), release: () => release() };
    // The same quantum the beat's transport message lands in.
    const at = Math.round((context.currentTime + countIn) * context.sampleRate);
    node.port.postMessage({ type: 'start', at });
    set({ recording: true, wave: [], gaps: 0, error: null });
    return id;
  }

  const flush = () =>
    new Promise((resolve) => {
      const timer = setTimeout(resolve, 1000);
      done = () => {
        clearTimeout(timer);
        resolve();
      };
      node?.port.postMessage({ type: 'stop' });
      if (!node) done();
    });

  async function stop() {
    if (!take) return null;
    const current = take;
    await flush();
    take = null;
    await current.written;
    set({ recording: false });
    const data = await store.samples(current.id);
    current.release();
    if (!data) {
      await store.remove(current.id);
      return null;
    }
    await space();
    return {
      id: current.id,
      rate: current.record.rate,
      seconds: data.length / current.record.rate,
      shift: (stored() ?? 0) / 1000,
      gaps: state.gaps,
      data,
    };
  }

  /** The recording as an AudioBuffer, kept once read; null when it is not on this device. */
  async function buffer(id) {
    if (state.buffers.has(id)) return state.buffers.get(id);
    const [record, sides] = await Promise.all([store.get(id), store.channels(id)]);
    let made = null;
    if (record && sides) {
      made = context.createBuffer(sides.length, sides[0].length, record.rate);
      sides.forEach((data, c) => made.copyToChannel(data, c));
    }
    state.buffers.set(id, made);
    set({ buffers: state.buffers });
    return made;
  }

  /** Forgets what was read: the recording has been put back on this device. */
  function reload(id) {
    state.buffers.delete(id);
    return buffer(id);
  }

  function stopPlaying() {
    for (const node_ of playing) {
      node_.onended = null;
      node_.stop();
    }
    playing.clear();
  }

  // Arranged tracks arrive rendered, not as stored takes.
  const copies = new WeakMap();
  function copied(source) {
    let made = copies.get(source);
    if (!made) {
      made = context.createBuffer(source.numberOfChannels, source.length, source.sampleRate);
      for (let c = 0; c < source.numberOfChannels; c += 1)
        made.copyToChannel(source.getChannelData(c), c);
      copies.set(source, made);
    }
    return made;
  }

  async function play(list) {
    stopPlaying();
    const asked = context.currentTime;
    const buffers = await Promise.all(
      list.map((item) => (item.buffer ? copied(item.buffer) : buffer(item.audio)))
    );
    const t0 = asked + LEAD;
    list.forEach((item, i) => {
      if (!buffers[i]) return;
      let at = t0 + item.at;
      let skip = item.skip;
      let length = item.length;
      const late = context.currentTime - at;
      if (late > 0) {
        at += late;
        skip += late;
        length -= late;
      }
      if (length <= 0.02 || skip >= buffers[i].duration) return;
      const voice = context.createBufferSource();
      voice.buffer = buffers[i];
      const gain = context.createGain();
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(1, at + 0.008);
      gain.gain.setValueAtTime(1, at + length - 0.008);
      gain.gain.linearRampToValueAtTime(0, at + length);
      voice.connect(gain).connect(context.destination);
      voice.start(at, Math.max(0, skip), length);
      playing.add(voice);
      voice.onended = () => playing.delete(voice);
    });
  }

  /** Three short bursts out of the output, listened for at the microphone. */
  async function check() {
    if (!node || take || state.timing.phase === 'listening') return;
    if (kindOfOutput(state.output) === 'bluetooth') return;
    const rate = context.sampleRate;
    const signal = probeSignal();
    const sound = context.createBuffer(1, signal.length, rate);
    sound.copyToChannel(signal, 0);
    probe = { parts: [], cancelled: false };
    const mine = probe;
    set({ timing: { phase: 'listening', ms: stored(), progress: 0 } });
    const from = Math.round((context.currentTime + 0.3) * rate);
    node.port.postMessage({ type: 'start', at: from });
    const starts = [0.5, 1.6, 2.7].map((s) => Math.round(s * rate));
    for (const start_ of starts) {
      const voice = context.createBufferSource();
      voice.buffer = sound;
      const loud = context.createGain();
      loud.gain.value = 4;
      voice.connect(loud).connect(context.destination);
      voice.start((from + start_) / rate);
      playing.add(voice);
      voice.onended = () => playing.delete(voice);
    }
    for (let step = 1; step <= 8; step += 1) {
      await new Promise((resolve) => setTimeout(resolve, 480));
      if (mine.cancelled) break;
      set({ timing: { ...state.timing, progress: Math.round((step / 8) * 100) } });
    }
    await flush();
    probe = null;
    if (mine.cancelled) return;
    const captured = new Float32Array(mine.parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const part of mine.parts) {
      captured.set(part, at);
      at += part.length;
    }
    try {
      const result = measureLoopback(captured, signal, starts, rate);
      const ms = Math.round(result.medianMs);
      if (ms > 250) throw new Error('too long');
      keep(ms);
      set({ timing: { phase: 'measured', ms, fresh: true } });
    } catch {
      set({ timing: { phase: 'failed', ms: stored() } });
    }
  }

  function keep(ms) {
    storage.setItem(TIMING, JSON.stringify({ ...timings(), [pair()]: ms }));
  }

  const api = {
    get state() {
      return state;
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    rate: context.sampleRate,
    open,
    start,
    stop,
    check,
    cancelCheck() {
      if (probe) probe.cancelled = true;
      stopPlaying();
      set({ timing: { phase: 'idle', ms: stored() } });
    },
    setShift(ms) {
      if (!Number.isFinite(ms) || ms < 0 || ms > 250) return;
      keep(Math.round(ms));
      set({ timing: { phase: 'measured', ms: Math.round(ms), fresh: false } });
    },
    setHear(on) {
      if (monitor) monitor.gain.value = on ? 1 : 0;
      set({ hear: on });
    },
    async setOutput(id) {
      if (!context.setSinkId) return;
      await context.setSinkId(id === 'default' ? '' : id);
      const out = state.outputs.find((d) => d.id === id);
      set({ outputId: id, output: (out?.label || '').replace(/^Default - /, '') });
      set({ timing: { phase: 'idle', ms: stored() } });
    },
    /** What the browser says monitoring takes, in ms. An estimate, not a measurement. */
    hearDelay: () => Math.round(1000 * ((context.baseLatency || 0) + (context.outputLatency || 0))),
    tuner() {
      if (!analyser) return null;
      const data = new Float32Array(analyser.fftSize);
      analyser.getFloatTimeDomainData(data);
      return detectPitch(data, context.sampleRate);
    },
    buffer,
    reload,
    play,
    stopPlaying,
    recordings: (project) => store.list(project),
    samples: (id) => store.samples(id),
    finish: async (id) => {
      const record = await store.get(id);
      if (record && !record.done) await store.put({ ...record, done: true });
    },
    forget: (id) => store.remove(id),
    /** True when no tab is recording into it. */
    async idle(id) {
      if (!globalThis.navigator?.locks) return true;
      return globalThis.navigator.locks.request(
        `songboard-take-${id}`,
        { ifAvailable: true },
        (lock) => Boolean(lock)
      );
    },
    close() {
      stopPlaying();
      if (probe) probe.cancelled = true;
      if (take) stop();
      shut();
      set({ mic: 'off', level: 0, hold: 0, hear: false });
    },
  };
  return api;
}
