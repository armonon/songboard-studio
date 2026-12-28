// Page side of the effect worklet: makes one effect as an AudioNode.
//
//   const fx = await createFxNode(context, info, { preset: 'Clean vocal' });
//   source.connect(fx.node).connect(context.destination);
//   fx.setParam('g2', -3);
import wasmUrl from './sattari-fx.wasm?url';
import { presetValues } from './fxModule.js';

let bytesOnce;
const loaded = new WeakMap(); // context -> addModule promise

export function fetchFxBytes() {
  bytesOnce ??= fetch(wasmUrl).then((response) => {
    if (!response.ok) throw new Error('The effects file could not be loaded.');
    return response.arrayBuffer();
  });
  return bytesOnce;
}

/**
 * `info`: one entry of catalog.json. Options: preset (its name), bypass, transport
 * ({ bpm, beat, playing }), onState ({ latency, readings }).
 */
export async function createFxNode(
  context,
  info,
  { preset, bypass = false, transport, onState } = {}
) {
  const bytes = await fetchFxBytes();
  if (!loaded.has(context)) {
    loaded.set(
      context,
      context.audioWorklet.addModule(new URL('./fx.worklet.js', import.meta.url).href)
    );
  }
  await loaded.get(context);
  const node = new AudioWorkletNode(context, 'sattari-fx', {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [2],
    processorOptions: {
      bytes,
      type: info.type,
      values: presetValues(info, preset),
      bypass,
      transport,
    },
  });
  const latency = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('The effect did not start.')), 10000);
    node.port.onmessage = ({ data }) => {
      if (data.type === 'ready') {
        clearTimeout(timer);
        resolve(data.latency);
      } else if (data.type === 'error') {
        clearTimeout(timer);
        reject(new Error(data.message));
      }
    };
  });
  node.port.onmessage = ({ data }) => {
    if (data.type === 'state') onState?.(data);
  };
  const indexOf = (id) => {
    const index = info.params.findIndex((p) => p.id === id);
    if (index < 0) throw new Error(`${info.name} has no control called ${id}.`);
    return index;
  };
  return {
    node,
    latency,
    setParam: (id, value) => node.port.postMessage({ type: 'param', id: indexOf(id), value }),
    setBypass: (on) => node.port.postMessage({ type: 'bypass', on }),
    setTransport: (t) => node.port.postMessage({ type: 'transport', ...t }),
    reset: () => node.port.postMessage({ type: 'reset' }),
    destroy: () => {
      node.port.onmessage = null;
      node.disconnect();
    },
  };
}
