// The mix as samples through the engine (engine/enginePlayer.js over directEngine.js), run as
// fast as it will go: the same engine file and commands as live playback.
import { createDirectEngine } from '../engine/directEngine.js';
import { createEnginePlayer } from '../engine/enginePlayer.js';
import { LIMITS, M } from '../engine/engineProtocol.js';
import { MissingEffect, engineHas } from './engineHas.js';

/** Like renderPlan: `frames` of the song plus `tail`, with the effects' delay taken out. */
export async function renderPlanEngine(bytes, rate, sources, plan, { frames, tail = 0 } = {}) {
  if (!engineHas(plan)) throw new MissingEffect('The engine does not have one of these effects.');
  const engine = await createDirectEngine(bytes, { sampleRate: rate, tracks: LIMITS.tracks });
  let failed = null;
  const player = await createEnginePlayer({
    sampleRate: rate,
    onError: (error) => (failed = error),
    start: async () => ({ context: {}, host: engine }),
    timers: false,
  });
  player.load(sources);
  player.setPlan(plan);
  player.play(0);
  await player.idle();
  if (failed) throw failed;
  if (player.skipped.length) throw new Error('Too many effects on one track for the engine.');
  const song = frames ?? Math.max(0, ...Object.values(sources).map((s) => s.l.length));
  const length = song + tail;
  const l = new Float32Array(length);
  const r = new Float32Array(length);
  // The delay is known once the engine has run a block.
  const first = engine.render(128);
  const skip = engine.mirror()[M.latency];
  const rest = engine.render(length + skip);
  for (let i = 0; i < length; i += 1) {
    const at = i + skip;
    l[i] = at < 128 ? first[0][at] : rest[0][at - 128];
    r[i] = at < 128 ? first[1][at] : rest[1][at - 128];
  }
  return { l, r };
}
