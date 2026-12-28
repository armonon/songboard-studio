// The Record screen's recorder, over the engine. Same calls as record/recorder.js, which it
// is built on: that one still asks for the microphone, draws the level, stores and plays
// recordings. The engine takes over the take itself, "Hear myself" and the timing check.
//
//   const recorder = createEngineRecorder(context);
//   recorder.setMonitorChain(racks);   // what "Hear myself" is heard through; [] for none
//   recorder.setHear(true);
//
// `racks` is a track's chain as mix/plan.js gives it (buildPlan(...).tracks[i].racks). It is
// heard only: the stored take is the microphone as it came in. Auto Pitch is put at its Lowest
// delay. What the chain adds to the engine's delay also delays what is sung to, so a take
// recorded through it is opened that much later and lines up as before.
//
// The take opens on the exact sample of the moment asked for, on the engine's clock. It is
// not moved by the round trip: the screen already does that, with the milliseconds that
// state.timing.ms reports. If the engine cannot start, every call is the browser recorder's.
import { createRecorder, kindOfOutput, levelOf } from '../record/recorder.js';
import { createTakeStore } from '../record/takeStore.js';
import { MODEL_FAILED, modelIdsOf, modelMessage, withStandIns } from './ampModels.js';
import { createEngineCapture } from './engineCapture.js';
import { createChainPlace } from './chainPlace.js';
import { createEngineHost, fetchEngineModelsBytes } from './engineHost.js';
import { M, MODEL_RACK, RACK } from './engineProtocol.js';

const WAVE_SECONDS = 0.05; // one value of state.wave
const STORE_SECONDS = 0.5; // one stored piece
const MONITOR_TRACK = 4; // Make's instruments are on 0 to 2 and the takes on 3
const MONITOR_RACKS = 200; // from here to the engine's last handle, 255
const SLOTS = 8;
const PITCH_DELAY = 4; // Auto Pitch's "Delay" control: 0 is Lowest

async function startHost(context, { withModels = false } = {}) {
  const bytes = withModels ? await fetchEngineModelsBytes() : undefined;
  const host = await createEngineHost(context, { tracks: 8 }, { bytes });
  host.node.connect((context.rawContext || context).destination);
  return host;
}

export function createEngineRecorder(
  context,
  {
    host: makeHost = startHost,
    base: makeBase = createRecorder,
    media = globalThis.navigator?.mediaDevices,
    storage = globalThis.localStorage,
    store = createTakeStore(),
    newId = () => globalThis.crypto.randomUUID(),
    wait = (seconds) => new Promise((resolve) => setTimeout(resolve, seconds * 1000)),
    models, // (ids) => { id: { head, weights } }; without it the stand-ins play (ampModels.js)
    onError,
  } = {}
) {
  const rate = context.sampleRate;
  let host = null;
  let capture = null;
  let hosting = null;
  let source = null;
  let take = null; // { id, chunks, held, heldFrames, written, release, lost }
  let checking = null; // { cancelled }
  let own = { recording: false, hear: false, timing: null, wave: [], gaps: 0, error: null };
  const listeners = new Set();
  let chain = []; // the racks asked for
  let inPlace = 0; // how many are in the engine
  let chainPlace = null;
  let without = null; // the engine's delay before the chain was put in
  let withModels = false; // the engine came from the file with the amp-model code
  let found = {}; // the amp models on this device that the chain names
  let stopHearing = null;
  let changing = Promise.resolve();
  const set = (part) => {
    own = { ...own, ...part };
    for (const fn of listeners) fn();
  };

  // The browser recorder's microphone is the engine's too: each stream it gets is connected.
  let stream = null;
  const listen = () => {
    source?.disconnect();
    source = null;
    if (!host || !stream) return;
    source = context.createMediaStreamSource(stream);
    source.connect(host.node);
  };
  const tapped = media && {
    async getUserMedia(constraints) {
      stream = await media.getUserMedia(constraints);
      const mine = stream;
      mine.getAudioTracks?.()[0]?.addEventListener?.('ended', () => {
        if (stream === mine && take) api.stop().then((result) => api.onLost?.(result));
      });
      listen();
      return stream;
    },
    enumerateDevices: () => media.enumerateDevices(),
    addEventListener: (...args) => media.addEventListener?.(...args),
  };
  const base = makeBase(context, { media: tapped, storage, store, newId });

  // One wave value per 50 ms of the take, and half-second pieces for the store.
  let wavePeak = 0;
  let waveFrames = 0;
  const flushStore = () => {
    if (!take?.heldFrames) return;
    const data = new Float32Array(take.heldFrames);
    let at = 0;
    for (const part of take.held) {
      data.set(part, at);
      at += part.length;
    }
    take.held = [];
    take.heldFrames = 0;
    const { id } = take;
    const index = take.chunks++;
    take.written = take.written
      .then(() => store.chunk(id, index, data))
      .catch(() => set({ error: 'storage' }));
  };
  function onPiece(data) {
    if (!take) return;
    take.held.push(data.slice());
    take.heldFrames += data.length;
    if (take.heldFrames >= STORE_SECONDS * rate) flushStore();
    const step = Math.round(WAVE_SECONDS * rate);
    const wave = [];
    for (let i = 0; i < data.length; i += 1) {
      wavePeak = Math.max(wavePeak, Math.abs(data[i]));
      waveFrames += 1;
      if (waveFrames === step) {
        wave.push(Math.round(levelOf(wavePeak) * 100) / 100);
        wavePeak = waveFrames = 0;
      }
    }
    if (wave.length) set({ wave: [...own.wave, ...wave] });
  }

  // Commands for the chain go by the same way as the effects themselves, so they arrive after.
  const post = (commands) =>
    host.post({ type: 'commands', list: Float64Array.from(commands.flat()) });

  /** Puts the chain in the monitoring track, or takes it out: only while it is heard, since
   *  its delay is the whole engine's. */
  function place(racks) {
    if (!host || (!racks.length && !inPlace)) return;
    if (!inPlace) without = host.mirror()[M.latency] || 0;
    const commands = chainPlace.set(racks, {
      track: MONITOR_TRACK,
      params: (rack) => {
        const list = Object.entries(rack.params).map(([id, value]) => [Number(id), value]);
        if (rack.type !== RACK.autopitch) return list;
        return [...list.filter(([id]) => id !== PITCH_DELAY), [PITCH_DELAY, 0]];
      },
    });
    if (commands.length) post(commands);
    inPlace = racks.length;
  }

  /** Monitoring as it is wanted now. */
  function armNow(on = own.hear) {
    const racks = withStandIns(chain, (rack) => withModels && !!found[rack.model]);
    place(on ? racks : []);
    if (on && racks.length) capture.arm({ track: MONITOR_TRACK, hear: 'effects' });
    else capture.arm({ hear: on ? 'direct' : 'off' });
  }

  /** Frames the chain adds to the engine's delay. */
  const chainFrames = () => (inPlace ? Math.max(0, host.mirror()[M.latency] - without) : 0);

  const takeIn = (made) => {
    host = made;
    // A model is built only when the chain is put in, never during a take.
    chainPlace = createChainPlace({
      host,
      handles: Array.from({ length: 256 - MONITOR_RACKS }, (_, i) => 255 - i),
      made: (handle, rack) => {
        if (rack.type === MODEL_RACK) host.post(modelMessage(handle, found[rack.model]));
      },
    });
    capture = createEngineCapture({ host, rate, onPiece });
    stopHearing = host.listen?.((message) => {
      if (message.type === 'modelFailed') onError?.(new Error(MODEL_FAILED));
    });
    listen();
  };

  /** The chain's models looked up and, for the first of them, the engine started again from
   *  the file with the amp-model code. Never during a take or a timing check. */
  const settleModels = () =>
    (changing = changing.then(async () => {
      const ids = modelIdsOf(chain);
      if (!ids.length || !models) return;
      found = await models(ids);
      if (!capture || take || checking) return;
      if (!withModels && Object.keys(found).length) {
        let made;
        try {
          made = await makeHost(context, { withModels: true });
        } catch (error) {
          console.error(error);
          onError?.(new Error(MODEL_FAILED));
          return;
        }
        stopHearing?.();
        capture.arm({ hear: 'off' });
        host.node?.disconnect?.();
        host.dispose?.();
        inPlace = 0;
        withModels = true;
        takeIn(made);
        // The chain's delay is counted from the engine's own, which a new engine reports only
        // once it has run a block.
        for (let tries = 0; tries < 100 && !(host.mirror()[M.latency] > 0); tries += 1)
          await new Promise((resolve) => setTimeout(resolve, 5));
      }
      if (own.hear) armNow();
    }));

  const engine = () => {
    hosting ||= makeHost(context).then(
      (made) => takeIn(made),
      (error) => {
        console.error(error);
      }
    );
    return hosting;
  };

  const api = {
    ...base,
    get state() {
      if (!capture) return base.state;
      return {
        ...base.state,
        recording: own.recording,
        hear: own.hear,
        wave: own.wave,
        gaps: own.gaps,
        error: own.error,
        timing: own.timing ?? base.state.timing,
      };
    },
    subscribe(fn) {
      listeners.add(fn);
      const off = base.subscribe(fn);
      return () => {
        listeners.delete(fn);
        off();
      };
    },
    rate,
    async open(inputId = '') {
      if (take) return;
      own.timing = null;
      await Promise.all([engine(), base.open(inputId)]);
      await settleModels();
      set({});
    },
    async setOutput(id) {
      own.timing = null;
      await base.setOutput(id);
    },
    /** `countIn` in seconds, as the screen gives it; `meta.from` in bars of four beats. */
    async start(plan) {
      if (!capture) return base.start(plan);
      await changing;
      const { project, meta, countIn = 0 } = plan;
      if (take || base.state.mic !== 'ready') return null;
      await context.resume?.();
      const id = newId();
      // Held while recording, so another tab does not take this for an interrupted one.
      let release = () => {};
      globalThis.navigator?.locks?.request(
        `songboard-take-${id}`,
        () => new Promise((resolve) => (release = resolve))
      );
      await store.put({ id, project, rate, meta, done: false });
      take = {
        id,
        chunks: 0,
        held: [],
        heldFrames: 0,
        written: Promise.resolve(),
        release: () => release(),
      };
      wavePeak = waveFrames = 0;
      set({ recording: true, wave: [], gaps: 0, error: null });
      capture.setTempoMap([{ beat: 0, bpm: meta.bpm }]);
      armNow();
      capture.start({
        offset: chainFrames(),
        beat: (meta.from - 1) * 4,
        countIn: (countIn * meta.bpm) / 60,
        // The screen's beat plays the click, so the engine's is silent.
        level: 0,
      });
      return id;
    },
    async stop() {
      if (!capture) return base.stop();
      if (!take) return null;
      const current = take;
      const result = await capture.stop();
      flushStore();
      take = null;
      await current.written;
      current.release();
      set({ recording: false, gaps: result?.lost ? 1 : 0 });
      // The take's Play used each model's spare copy; the chain may also have changed.
      for (const handle of chainPlace?.handlesInPlace ?? [])
        host.post({ type: 'rackModelSpare', handle });
      settleModels();
      if (!result?.data.length) {
        await store.remove(current.id);
        return null;
      }
      return {
        id: current.id,
        rate,
        seconds: result.seconds,
        shift: (base.state.timing.ms ?? 0) / 1000,
        gaps: own.gaps,
        data: result.data,
      };
    },
    setHear(on) {
      if (!capture) return base.setHear(on);
      own.hear = on;
      if (!take) armNow(on);
      // During a take the chain stays as it is: taking it out would move the take.
      else if (!inPlace) capture.arm({ hear: on ? 'direct' : 'off' });
      else capture.arm({ track: MONITOR_TRACK, hear: on ? 'effects' : 'off' });
      set({ hear: on });
    },
    /** `racks` from mix/plan.js, at most eight; [] to hear the microphone as it is. Changed
     *  during a take, it takes effect with the next. */
    setMonitorChain(racks = []) {
      chain = racks.slice(0, SLOTS);
      if (modelIdsOf(chain).length && models) settleModels();
      else if (capture && own.hear && !take) armNow();
    },
    /** When what the chain asked of the engine is done. */
    idle: () => changing,
    /** Frames the chain in place adds to what is heard. */
    monitorFrames() {
      return host ? chainFrames() : 0;
    },
    async check() {
      if (!capture) return base.check();
      if (checking || take || base.state.mic !== 'ready') return;
      if (kindOfOutput(base.state.output) === 'bluetooth') return;
      const mine = (checking = { cancelled: false });
      const before = base.state.timing.ms;
      set({ timing: { phase: 'listening', ms: before, progress: 0 } });
      await context.resume?.();
      // The check measures the round trip without monitoring in the way.
      const heard = own.hear;
      armNow(false);
      if (heard) await wait(0.1);
      const found = await capture.measure(wait);
      armNow(heard);
      checking = null;
      if (mine.cancelled) return;
      // What the engine's own delay adds is not part of the round trip the screen uses.
      const trip = found === null ? -1 : found - (host.mirror()[M.latency] || 0);
      const ms = Math.round((trip / rate) * 1000);
      if (trip < 0 || ms > 250) set({ timing: { phase: 'failed', ms: before } });
      else {
        base.setShift(ms);
        set({ timing: { phase: 'measured', ms, fresh: true } });
      }
    },
    cancelCheck() {
      if (checking) checking.cancelled = true;
      own.timing = null;
      base.cancelCheck();
    },
    setShift(ms) {
      own.timing = null;
      base.setShift(ms);
    },
    close() {
      if (checking) checking.cancelled = true;
      if (take) api.stop();
      source?.disconnect();
      source = stream = null;
      if (capture) armNow(false);
      own = { ...own, hear: false, timing: null };
      base.close();
    },
  };
  return api;
}
