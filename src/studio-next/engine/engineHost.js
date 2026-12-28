// Page side of the engine worklet: compiles the WebAssembly module, starts the AudioWorklet,
// and gives the page commands in, state out, audio data in, and the load and dropout meter.
//
// Commands and state travel through shared memory when the page is cross-origin isolated,
// and through the worklet's message port otherwise. The page code is the same either way.
import wasmUrl from './sattari-engine.wasm?url';
// The same engine with the amp-model code: fetched only when a project holds a model.
import modelsUrl from './sattari-engine-models.wasm?url';
import { CMD, LIMITS, M } from './engineProtocol.js';

const RECORD = 8;
const RING = 4096;
const CHUNK = 65536; // frames of audio sent to the audio thread in one message

export async function fetchEngineBytes() {
  const response = await fetch(wasmUrl);
  if (!response.ok) throw new Error('The engine file could not be loaded.');
  return response.arrayBuffer();
}

export async function fetchEngineModelsBytes() {
  const response = await fetch(modelsUrl);
  if (!response.ok) throw new Error('The amp-model engine file could not be loaded.');
  return response.arrayBuffer();
}

/**
 * Starts the engine on `context`. `config`: { tracks, tunerPool, echoPool }.
 * `shared`: use shared memory (default: whenever the page is cross-origin isolated).
 */
export async function createEngineHost(context, config, { shared, bytes } = {}) {
  const wasm = bytes || (await fetchEngineBytes());
  const module = await WebAssembly.compile(wasm);
  // `context` is a native AudioContext or the studio's Tone context, whose wrapped context
  // makes worklet nodes through its own call.
  const raw = context.rawContext || context;
  await raw.audioWorklet.addModule(new URL('./engine.worklet.js', import.meta.url).href);
  // One input, for recording; with nothing connected to it the engine hears silence.
  const options = { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] };
  const node = context.createAudioWorkletNode
    ? context.createAudioWorkletNode('sattari-engine', options)
    : new AudioWorkletNode(raw, 'sattari-engine', options);
  const isolated = !!globalThis.crossOriginIsolated && typeof SharedArrayBuffer === 'function';
  const useShared = shared ?? isolated;
  let ringHead = null;
  let ring = null;
  let sharedSeq = null;
  let sharedMirror = null;
  let sharedBuffers = null;
  if (useShared && isolated) {
    sharedBuffers = {
      commands: new SharedArrayBuffer(16 + RING * RECORD * 8),
      mirror: new SharedArrayBuffer(8 + M.size * 8),
    };
    ringHead = new Int32Array(sharedBuffers.commands, 0, 2);
    ring = new Float64Array(sharedBuffers.commands, 16, RING * RECORD);
    sharedSeq = new Int32Array(sharedBuffers.mirror, 0, 1);
    sharedMirror = new Float64Array(sharedBuffers.mirror, 8, M.size);
  }

  let latestMirror = new Float64Array(M.size);
  let latestStats = null;
  let origin = null;
  let nextId = 1;
  const waiting = new Map();
  const captures = [];
  const listeners = new Set();
  const takeListeners = new Set();

  const info = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('The engine did not start.')), 15000);
    node.port.onmessage = ({ data }) => {
      if (data.type === 'ready') {
        clearTimeout(timer);
        resolve(data);
      } else if (data.type === 'error') {
        clearTimeout(timer);
        reject(new Error(data.message));
        listeners.forEach((listener) => listener({ type: 'error', message: data.message }));
      } else if (data.type === 'mirror') latestMirror = data.data;
      else if (data.type === 'stats') {
        latestStats = data;
        listeners.forEach((listener) => listener(data));
      } else if (data.type === 'sourceReady' || data.type === 'sourceFailed') {
        const held = waiting.get(data.id);
        waiting.delete(data.id);
        if (data.type === 'sourceReady') held?.resolve();
        else held?.reject(new Error('There is not enough memory for this audio.'));
      } else if (data.type === 'capture') captures.shift()?.(data);
      else if (data.type === 'take' || data.type === 'takeEnd')
        takeListeners.forEach((listener) => listener(data));
      else if (data.type === 'readings' || data.type === 'modelFailed')
        takeListeners.forEach((listener) => listener(data));
      else if (data.type === 'origin') origin = data.frame;
    };
    // Some browsers cannot post a compiled module to the audio thread; then send the bytes.
    const init = (withModule) =>
      node.port.postMessage({
        type: 'init',
        module: withModule ? module : null,
        bytes: wasm,
        config,
        shared: sharedBuffers,
      });
    node.port.onmessageerror = () => init(false);
    try {
      init(true);
    } catch {
      init(false);
    }
  });

  /** The engine's state: a copy of the mirror (see M in engineProtocol.js). */
  function mirror() {
    if (!sharedMirror) return latestMirror;
    const copy = new Float64Array(M.size);
    for (let tries = 0; tries < 8; tries += 1) {
      const before = Atomics.load(sharedSeq, 0);
      copy.set(sharedMirror);
      if (before % 2 === 0 && Atomics.load(sharedSeq, 0) === before) break;
    }
    return copy;
  }

  /** Sends commands (arrays of 8 numbers, frame first, in rising frame order). */
  function send(commands) {
    if (!commands.length) return true;
    if (ring) {
      const read = Atomics.load(ringHead, 1);
      let written = Atomics.load(ringHead, 0);
      if (((written - read) | 0) + commands.length > RING) return false;
      for (const command of commands) {
        ring.set(command, (((written % RING) + RING) % RING) * RECORD);
        written = (written + 1) | 0;
      }
      Atomics.store(ringHead, 0, written);
      return true;
    }
    const list = new Float64Array(commands.length * RECORD);
    commands.forEach((command, index) => list.set(command, index * RECORD));
    node.port.postMessage({ type: 'commands', list }, [list.buffer]);
    return true;
  }

  /**
   * Sends commands whose frames count from "soon": returns the engine frame that their
   * frame 0 was put on (a block start, `lead` seconds from now).
   */
  function schedule(commands, lead = 0.15) {
    const now = mirror()[M.frame];
    const base = (Math.ceil((now + lead * info.sampleRate) / 128) + 1) * 128;
    send(commands.map(([frame, ...rest]) => [base + frame, ...rest]));
    return base;
  }

  /** Copies audio into the engine, a piece at a time, and resolves when it is playable;
   *  rejects when the engine has no memory left for it. */
  function loadSource(slot, channels) {
    if (slot < 0 || slot >= LIMITS.sources) throw new Error('No such source slot.');
    const frames = channels[0].length;
    node.port.postMessage({ type: 'sourceBegin', slot, channels: channels.length, frames });
    channels.forEach((data, channel) => {
      for (let offset = 0; offset < frames; offset += CHUNK) {
        const piece = data.slice(offset, Math.min(frames, offset + CHUNK));
        node.port.postMessage({ type: 'sourceChunk', slot, channel, offset, data: piece }, [
          piece.buffer,
        ]);
      }
    });
    const id = nextId;
    nextId += 1;
    return new Promise((resolve, reject) => {
      waiting.set(id, { resolve, reject });
      node.port.postMessage({ type: 'sourceEnd', slot, frames, id });
    });
  }

  /** Records the engine's own output for `frames` from engine frame `startFrame`. */
  function capture(startFrame, frames) {
    return new Promise((resolve) => {
      captures.push(resolve);
      node.port.postMessage({ type: 'capture', startFrame, frames });
    });
  }

  /** A fine clock for the audio thread (isolated pages only). Returns stop(), or null. */
  function startFineClock() {
    if (!isolated) return null;
    const buffer = new SharedArrayBuffer(8);
    const worker = new Worker(new URL('./engineClock.worker.js', import.meta.url), {
      type: 'module',
    });
    worker.postMessage({ buffer });
    node.port.postMessage({ type: 'clock', buffer });
    return () => {
      node.port.postMessage({ type: 'clockOff' });
      worker.terminate();
    };
  }

  return {
    node,
    info,
    bytes: wasm,
    isolated,
    sharedMemory: !!ring,
    mirror,
    send,
    schedule,
    /** Any other worklet message (chunks, curves), in order with port-sent commands. */
    post: (message, transfer) => node.port.postMessage(message, transfer || []),
    /** The context frame of engine frame 0, once audio has started; null before. */
    origin: () => origin,
    loadSource,
    /** The take as it is recorded (engineCapture.js) and effect meters (`watch`). */
    listen: (listener) => {
      takeListeners.add(listener);
      return () => takeListeners.delete(listener);
    },
    /** An instrument's pad audio: `channels` (one or two Float32Array) recorded at `rate`. */
    loadPadAudio: (instrument, slot, channels, rate) =>
      node.port.postMessage({ type: 'padSource', instrument, slot, channels, rate }),
    freePadAudio: (instrument, slot) =>
      node.port.postMessage({ type: 'padSourceFree', instrument, slot }),
    capture,
    startFineClock,
    stats: () => latestStats,
    onStats: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    resetStats: () => node.port.postMessage({ type: 'resetStats' }),
    /** Ends this engine; its memory goes with it. */
    dispose: () => {
      node.port.postMessage({ type: 'dispose' });
      node.disconnect();
    },
    setMeasuring: (on) => node.port.postMessage({ type: 'measure', on }),
    play: () => schedule([[0, CMD.play, 0, 0, 0, 0, 0, 0]], 0.05),
    stop: () => schedule([[0, CMD.stop, 0, 0, 0, 0, 0, 0]], 0.05),
  };
}
