// Playing the mix in the browser. The screens use only this: load, setPlan, play, stop, loop,
// dispose and the onState call. A later engine adapter offers the same five.
//
// Amp models. The mix starts from the small effects file. When the plan names an amp model
// that is on this device, the mix is started again from the larger file (guitar/
// modelModule.js), with what it had been given, but only while nothing plays: until then the
// built-in amp stands in (the plan says what plays instead) and the state says `held`.
import workletUrl from './mix.worklet.js?worker&url';
import { fetchFxBytes } from '../fx/fxHost.js';
import { fetchModelsBytes } from '../guitar/modelModule.js';
import { modelIds, modelsHere } from '../guitar/modelPlay.js';
import { modelBank } from '../guitar/modelStore.js';

export async function createPlayer({ sampleRate, onState, onError, bank = modelBank() }) {
  const context = new AudioContext({ sampleRate, latencyHint: 'interactive' });
  await context.audioWorklet.addModule(workletUrl);
  let node = null;
  let large = false; // started from the file with the amp-model code
  let playing = false;
  let waiting = false; // a model is here, and the mix must stop before it can be taken
  let sources = null;
  let plan = null;
  let looping = false;
  let sent = new Set();
  const send = (message) => node.port.postMessage(message);

  async function start(withModels) {
    const bytes = await (withModels ? fetchModelsBytes() : fetchFxBytes());
    const made = new AudioWorkletNode(context, 'sattari-mix', {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      processorOptions: { bytes },
    });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('The mix did not start.')), 10000);
      made.port.onmessage = ({ data }) => {
        clearTimeout(timer);
        if (data.type === 'ready') resolve();
        else reject(new Error(data.message));
      };
    });
    made.port.onmessage = ({ data }) => {
      if (data.type === 'state') {
        const stopped = playing && !data.playing;
        playing = data.playing;
        onState?.({ ...data, held: data.held || waiting });
        if (stopped) models();
      } else if (data.type === 'error') onError?.(new Error(data.message));
    };
    if (node) {
      node.port.onmessage = null;
      node.port.postMessage({ type: 'close' });
      node.disconnect();
    }
    made.connect(context.destination);
    node = made;
    large = withModels;
    sent = new Set();
    if (sources) send({ type: 'sources', sources });
    if (plan) send({ type: 'plan', plan });
    send({ type: 'loop', on: looping });
  }

  // One at a time: what the plan's amp models need of the player.
  let busy = Promise.resolve();
  const models = () => {
    busy = busy
      .then(async () => {
        const ids = plan ? modelIds(plan) : [];
        if (!ids.length) return;
        const here = await modelsHere(ids, bank, sampleRate);
        if (!Object.keys(here).length) return;
        if (!large) {
          waiting = playing;
          if (playing) return;
          await start(true);
        }
        const fresh = Object.fromEntries(Object.entries(here).filter(([id]) => !sent.has(id)));
        if (!Object.keys(fresh).length) return;
        Object.keys(fresh).forEach((id) => sent.add(id));
        send({ type: 'models', models: fresh });
      })
      .catch((error) => onError?.(error));
    return busy;
  };

  await start(false);
  return {
    context,
    load: (next) => {
      sources = next;
      send({ type: 'sources', sources });
    },
    setPlan: (next) => {
      plan = next;
      send({ type: 'plan', plan });
      models();
    },
    play: async (frame = 0) => {
      await busy;
      await context.resume();
      playing = true;
      send({ type: 'play', frame });
    },
    stop: () => {
      playing = false;
      send({ type: 'stop' });
      models();
    },
    loop: (on) => {
      looping = on;
      send({ type: 'loop', on });
    },
    dispose: () => {
      node.port.onmessage = null;
      node.disconnect();
      context.close();
    },
  };
}
