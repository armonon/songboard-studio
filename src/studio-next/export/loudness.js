// Finish: bring the whole song to a chosen loudness under a true-peak ceiling.
import { applyStage, measure } from '../mix/render.js';

export const TARGETS = { streaming: -14, apple: -16, loud: -9, asIs: null };
export const CEILING_DB = -1;

/**
 * `mix`: { l, r } before any Finish stage. Returns the audio, the settings that made it (the
 * same ones the player uses) and what the meter reads on it. With no target nothing changes.
 * `reached` is false when the limiter cannot get that loud.
 */
export function finishTo(x, rate, mix, target, { ceilingDb = CEILING_DB } = {}) {
  const before = measure(x, rate, mix);
  if (target === null || before.lufs <= -100) {
    return { ...mix, finish: null, before, after: before, reached: target === null };
  }
  let gainDb = target - before.lufs;
  let best = null;
  let last = null; // the pass before, to see how much loudness a dB of gain still buys
  // Limiting takes some loudness away again, so the gain is found in a few passes. Past what
  // the limiter can give (24 dB of gain) there is no more. The limiter can also let a peak a
  // few hundredths of a dB past what it aims at (seen at low sample rates): then it is asked
  // for that much less, so the file always reads under the ceiling.
  let aim = ceilingDb;
  for (let pass = 0; pass < 16; pass += 1) {
    const finish = { gainDb: Math.min(24, gainDb), ceilingDb: aim };
    const out = applyStage(x, rate, mix, finish);
    const after = measure(x, rate, out);
    const miss = target - after.lufs;
    // Room for the rounding of the 24-bit file as well.
    const over = after.truePeakDb - (ceilingDb - 0.002);
    if (over > 0) {
      aim -= over + 0.005;
      continue;
    }
    if (!best || Math.abs(miss) < Math.abs(target - best.after.lufs)) {
      best = { ...out, finish, before, after };
    }
    if (Math.abs(miss) < 0.02 || (finish.gainDb >= 24 && miss > 0)) break;
    let slope = 1;
    if (last && Math.abs(finish.gainDb - last.gainDb) > 1e-3) {
      slope = (after.lufs - last.lufs) / (finish.gainDb - last.gainDb);
    }
    last = { gainDb: finish.gainDb, lufs: after.lufs };
    gainDb = finish.gainDb + miss / Math.max(0.15, Math.min(1, slope));
  }
  return { ...best, reached: Math.abs(target - best.after.lufs) <= 0.1 };
}
