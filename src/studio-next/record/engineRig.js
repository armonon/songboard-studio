// The Record screen's recorder on the engine that plays Make, so beat and take share one clock.
// The engine chat's engineRecorder does the take (opened on its exact sample), monitoring and
// the microphone; added here:
//   - recorded takes play as engine clips, placed by beat, through their track's effects;
//   - the timing check keeps the delay to the sample, with the instruments silent meanwhile;
//   - `shiftSeconds()`, what the screen moves a take by, includes the engine's own delay.
import { createEngineCapture } from '../engine/engineCapture.js';
import { createEngineRecorder } from '../engine/engineRecorder.js';
import { CMD, LANE, LIMITS, M, command } from '../engine/engineProtocol.js';
import { TAKE_TRACK } from '../make/engineSound.js';
import { kindOfOutput } from './recorder.js';

const EXACT = 'songboard.timing.exact';
const FADE = 0.008; // seconds at each end of a piece of a take, as the browser player has it

export function createRigRecorder(
  context,
  rig,
  {
    recorder: makeRecorder = createEngineRecorder,
    capture: makeCapture = createEngineCapture,
    storage = globalThis.localStorage,
    wait = (seconds) => new Promise((resolve) => setTimeout(resolve, seconds * 1000)),
    ...options
  } = {}
) {
  const { host } = rig;
  const rate = context.sampleRate;
  const under = makeRecorder(context, {
    ...options,
    storage,
    host: async () => rig.captureHost,
  });
  let capture = null;
  let checking = null; // { cancelled }
  let shown = null; // state.timing while the check runs
  const listeners = new Set();
  // The screen reads `state` as React reads a store: the same object until something changes.
  let snapshot = null;
  under.subscribe(() => (snapshot = null));
  const tell = () => {
    snapshot = null;
    listeners.forEach((fn) => fn());
  };

  // ------------------------------------------------------------ the measured delay
  const pair = () => `${under.state.input}|${under.state.output}`;
  const exacts = () => {
    try {
      return JSON.parse(storage.getItem(EXACT)) || {};
    } catch {
      return {};
    }
  };
  // The engine's delay now, without what the voice's own chain adds: that is already allowed
  // for, the take being opened that much later. Effects on the tracks that play are part of it,
  // since what is sung to comes through them.
  const engineDelay = () => (host.mirror()[M.latency] || 0) - (under.monitorFrames?.() ?? 0);
  /** Seconds a take is late: the measured delay, else what was typed, else the engine's. */
  function shiftSeconds() {
    const ms = under.state.timing.ms;
    if (ms == null) return engineDelay() / rate;
    const exact = exacts()[pair()];
    if (exact?.ms !== ms) return ms / 1000;
    // Measured with other effects on the tracks: the difference is added.
    const since = exact.engine === undefined ? 0 : engineDelay() - exact.engine;
    return (exact.frames + since) / rate;
  }
  let chainTracks = {}; // recorded track id -> the engine track its takes play on

  // ------------------------------------------------------------ takes, played as clips
  const sources = new Map(); // audio id -> { slot, rate, ready }
  let used = 0; // clips in the engine
  let turn = 0;

  /** The take's place in the engine, loading it if it has none. `keep`: what is about to play. */
  function source(audio, buffer, keep) {
    let held = sources.get(audio);
    if (!held) {
      let slot = sources.size;
      if (slot === LIMITS.sources) {
        // The oldest that is not about to play gives up its place; it is loaded again when
        // it is wanted again.
        const oldest = [...sources.keys()].find((id) => !keep.has(id));
        if (oldest === undefined) return null;
        slot = sources.get(oldest).slot;
        sources.delete(oldest);
      }
      held = {
        slot,
        rate: buffer.sampleRate,
        ready: host.loadSource(
          slot,
          Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c))
        ),
      };
      sources.set(audio, held);
    }
    return held;
  }

  function stopPlaying() {
    turn += 1;
    const out = [];
    for (let clip = 0; clip < used; clip += 1) out.push(command(0, CMD.clipClear, clip));
    used = 0;
    if (out.length) host.send(out);
  }

  /** `list` as the browser recorder takes it; `beat` is where its `at` 0 falls. */
  async function play(list, { beat = 0, countIn = 0 } = {}) {
    stopPlaying();
    const mine = turn;
    const keep = new Set(list.map((item) => item.audio));
    const found = await Promise.all(
      list.map(async (item) => {
        const buffer = item.buffer ?? (await under.buffer(item.audio));
        if (!buffer) return null;
        const held = source(item.audio, buffer, keep);
        await held?.ready;
        return held;
      })
    );
    if (mine !== turn) return;
    const bpm = rig.bpm;
    const out = [];
    list.forEach((item, i) => {
      const held = found[i];
      if (!held) return;
      const clip = used;
      const step = held.rate / rate;
      const first = Math.round(item.skip * held.rate);
      const frames = Math.round(item.length * rate);
      if (frames < 2 * FADE * rate) return;
      used += 1;
      const fade = Math.round(FADE * rate);
      host.post({ type: 'env', slot: 2 * clip, points: Float64Array.of(0, 0, fade, 1) });
      host.post({
        type: 'env',
        slot: 2 * clip + 1,
        points: Float64Array.of(frames - fade, 1, frames, 0),
      });
      // The count-in does not move the transport, so it is not part of the beat.
      const at = beat + ((item.at - countIn) * bpm) / 60;
      out.push(
        command(
          0,
          CMD.clipSet,
          clip,
          chainTracks[item.track] ?? TAKE_TRACK,
          held.slot,
          at,
          first,
          frames
        ),
        command(0, CMD.clipRate, clip, 0, 0, step),
        command(0, CMD.clipGain, clip, 0, 0, 1),
        command(0, CMD.clipEnv, clip, LANE.fadeIn, 2 * clip),
        command(0, CMD.clipEnv, clip, LANE.fadeOut, 2 * clip + 1)
      );
    });
    if (out.length) host.send(out);
  }

  // ------------------------------------------------------------ the timing check
  async function check() {
    const { mic, output, timing } = under.state;
    if (checking || mic !== 'ready' || under.state.recording) return;
    if (kindOfOutput(output) === 'bluetooth') return;
    const mine = (checking = { cancelled: false });
    const before = timing.ms;
    shown = { phase: 'listening', ms: before, progress: 0 };
    tell();
    await context.resume?.();
    capture ||= makeCapture({ host: rig.captureHost, rate });
    stopPlaying();
    rig.mute(true);
    // "Hear myself" off meanwhile: the voice's chain would add its delay to the round trip.
    const heard = under.state.hear;
    if (heard) {
      under.setHear(false);
      await wait(0.1);
    }
    let frames;
    let engine;
    try {
      engine = engineDelay();
      frames = await capture.measure(wait);
    } finally {
      if (heard) under.setHear(true);
      rig.mute(false);
      host.send([command(0, CMD.seek)]);
    }
    checking = null;
    if (mine.cancelled) return;
    const ms = frames === null ? -1 : Math.round((frames / rate) * 1000);
    if (ms < 0 || ms > 250) shown = { phase: 'failed', ms: before };
    else {
      const exact = { ms, frames, engine };
      storage.setItem(EXACT, JSON.stringify({ ...exacts(), [pair()]: exact }));
      under.setShift(ms);
      shown = null;
    }
    tell();
  }

  const api = {
    ...under,
    get state() {
      snapshot ||= shown ? { ...under.state, timing: shown } : under.state;
      return snapshot;
    },
    subscribe(fn) {
      listeners.add(fn);
      const off = under.subscribe(fn);
      return () => {
        listeners.delete(fn);
        off();
      };
    },
    open(inputId) {
      shown = null;
      snapshot = null;
      return under.open(inputId);
    },
    start(plan) {
      return under.start(plan);
    },
    stop: () => under.stop(),
    play,
    /** `chains`: recorded track id -> racks. Takes of those tracks play through them. */
    setTakeChains(chains) {
      chainTracks = rig.takeChains?.(chains) ?? {};
    },
    stopPlaying,
    check,
    cancelCheck() {
      if (checking) checking.cancelled = true;
      checking = null;
      shown = null;
      under.cancelCheck();
      tell();
    },
    setShift(ms) {
      shown = null;
      snapshot = null;
      under.setShift(ms);
    },
    shiftSeconds,
    close() {
      if (checking) checking.cancelled = true;
      stopPlaying();
      // Left on the tracks, the effects would go on adding their delay to Make.
      chainTracks = rig.takeChains?.({}) ?? {};
      under.close();
    },
  };
  // The screen sets `onLost` on what it holds; the recorder underneath calls its own.
  under.onLost = (result) => api.onLost?.(result);
  return api;
}
