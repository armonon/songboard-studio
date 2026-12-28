// Page side of the bench's instrument worklet, and the page's own copy of the module for
// finding slices and timing blocks (so neither ever runs on the audio thread).
import wasmUrl from './sattari-inst.wasm?url';
import { instantiate } from './instrumentRuntime.js';

export async function loadInstrumentModule() {
  const response = await fetch(wasmUrl);
  if (!response.ok) throw new Error('The instrument file could not be loaded.');
  const bytes = await response.arrayBuffer();
  const module = await WebAssembly.compile(bytes);
  return { bytes, module, x: instantiate(module) };
}

/** Starts the worklet on `context`. Returns { node, latency, send, sendTagged, transport,
 * sample }. */
export async function createInstrumentHost(context, { module, bytes }, onState) {
  await context.audioWorklet.addModule(new URL('./inst.worklet.js', import.meta.url).href);
  const node = new AudioWorkletNode(context, 'sattari-inst', {
    numberOfInputs: 0,
    numberOfOutputs: 1,
    outputChannelCount: [2],
  });
  const ready = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('The instruments did not start.')), 15000);
    node.port.onmessage = ({ data }) => {
      if (data.type === 'ready') {
        clearTimeout(timer);
        resolve(data);
      } else if (data.type === 'state' || data.type === 'played') onState?.(data);
      else if (data.type === 'error') {
        clearTimeout(timer);
        reject(new Error(data.message));
        onState?.(data);
      }
    };
    try {
      node.port.postMessage({ type: 'init', module });
    } catch {
      node.port.postMessage({ type: 'init', bytes });
    }
  });
  node.connect(context.destination);
  return {
    node,
    latency: ready.latency,
    memoryBytes: ready.memoryBytes,
    send: (to, ...list) => node.port.postMessage({ type: 'commands', to, list }),
    transport: (change) => node.port.postMessage({ type: 'transport', ...change }),
    sendTagged: (to, list, tag) => node.port.postMessage({ type: 'commands', to, list, tag }),
    sample: (slot, rate, channels, then, to) =>
      node.port.postMessage({ type: 'sample', slot, rate, channels, then, to }),
  };
}
