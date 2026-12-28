// What the screens play through: the engine, with the mix core (player.js) when the engine
// cannot start, a track has more effects than the engine has slots, or the engine lacks one. The same calls as both.
import { createEnginePlayer, mixSong } from '../engine/enginePlayer.js';
import { withoutModels } from '../guitar/modelPlay.js';
import { engineHas } from './engineHas.js';
import { createPlayer as createCorePlayer } from './player.js';

const fits = (plan, sampleRate) =>
  engineHas(plan) && !mixSong(plan, new Map(), { sampleRate }).skipped.length;

export async function createPlayer(asked, make = {}) {
  const engine = make.engine ?? createEnginePlayer;
  const core = make.core ?? createCorePlayer;
  let kind = 'engine';
  let inner;
  let playing = false;
  // An amp model the engine does not have was added while it played: the built-in amp stands
  // in, and the move to the mix core waits for the stop, so the sound goes on.
  let waiting = false;
  const options = {
    ...asked,
    onState: (state) => {
      const ended = playing && !state.playing;
      playing = state.playing;
      asked.onState?.({ ...state, held: Boolean(state.held) || waiting });
      if (ended) moveIfWaiting();
    },
  };
  try {
    inner = await engine(options);
  } catch (error) {
    console.warn('The engine did not start; playing through the mix core.', error);
    kind = 'core';
    inner = await core(options);
  }
  let sources = null;
  let plan = null;
  let looping = false;
  let starting = Promise.resolve();

  /** Over to the mix core, keeping what was asked for. The playing stops. */
  async function fallBack() {
    kind = 'core';
    const old = inner;
    old.stop();
    inner = await core(options);
    old.dispose();
    if (sources) inner.load(sources);
    if (plan) inner.setPlan(plan);
    inner.loop(looping);
  }

  function moveIfWaiting() {
    if (!waiting) return;
    waiting = false;
    starting = fallBack();
  }

  return {
    get kind() {
      return kind;
    },
    load: (next) => {
      sources = next;
      inner.load(next);
    },
    setPlan: (next) => {
      plan = next;
      if (kind !== 'engine' || fits(next, options.sampleRate)) {
        waiting = false;
        inner.setPlan(next);
        return;
      }
      const standIn = withoutModels(next);
      if (playing && fits(standIn, options.sampleRate)) {
        waiting = true;
        inner.setPlan(standIn);
      } else starting = fallBack();
    },
    play: async (frame) => {
      await starting;
      playing = true;
      return inner.play(frame);
    },
    stop: () => {
      inner.stop();
      playing = false;
      moveIfWaiting();
    },
    loop: (on) => {
      looping = on;
      inner.loop(on);
    },
    dispose: () => inner.dispose(),
  };
}
