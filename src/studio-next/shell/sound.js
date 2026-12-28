// One audio context and one sound for the whole app, so moving between places does not start
// them again. Call getSound() inside a press: that is what lets it be heard.
//
// The sound is the engine's where it can start, so that a take is on the beat's own clock;
// otherwise it is the instruments' worklet over plain Web Audio, with the browser recorder.
import { createEngineSound } from '../make/engineSound.js';
import { createInstrumentSound } from '../make/sound.js';
import { createSharedSound, engineCanRun } from './sharedSound.js';

let made = null;

export function getSound() {
  made ||= (async () => {
    const context = new AudioContext({ latencyHint: 'interactive' });
    const web = () => createInstrumentSound(context);
    if (!engineCanRun(context)) return web();
    let engine;
    try {
      engine = await createEngineSound(context);
    } catch (error) {
      console.error(error);
      return web();
    }
    return createSharedSound(context, engine, web);
  })();
  return made;
}
