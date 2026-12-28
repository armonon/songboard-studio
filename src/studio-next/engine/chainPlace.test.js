// Sounds changed under a steady tone, in the real engine: heard through the monitoring with the
// transport stopped, and on a clip while it plays. No click, and afterwards the same sound as
// an engine that had that Sound from the start.
// @vitest-environment node
import { readFileSync } from 'node:fs';
import process from 'node:process';
import { describe, expect, it } from 'vitest';
import { chainRacks, setAmp, soundChain } from '../guitar/guitarChain.js';
import { createChainPlace } from './chainPlace.js';
import { createDirectEngine } from './directEngine.js';
import { CMD, LIMITS, command } from './engineProtocol.js';

const RATE = 48000;
const TRACK_AT = 4;
const bytes = readFileSync(new URL('./sattari-engine.wasm', import.meta.url));
const tone = (from, n) =>
  Float32Array.from(
    { length: n },
    (_, i) => (8000 / 32768) * Math.sin((2 * Math.PI * 220 * (from + i)) / RATE)
  );

async function rig(playing) {
  const engine = await createDirectEngine(bytes, { sampleRate: RATE, tracks: LIMITS.tracks });
  const post = (list) => engine.post({ type: 'commands', list: Float64Array.from(list.flat()) });
  const place = createChainPlace({
    host: { post: (m) => engine.post(m) },
    handles: Array.from({ length: 56 }, (_, i) => 255 - i),
    freeAfter: 3600000,
  });
  // Record keeps a second chain for the takes on the next track, changed in the same message.
  const takes = createChainPlace({
    host: { post: (m) => engine.post(m) },
    handles: Array.from({ length: 56 }, (_, i) => 56 - i),
    freeAfter: 3600000,
  });
  let at = 0;
  if (playing) {
    const clip = tone(0, RATE * 30);
    await engine.loadSource(0, [clip, clip]);
    post([command(0, CMD.clipSet, 0, TRACK_AT, 0, 0, 0, clip.length), command(0, CMD.play)]);
  } else {
    engine.post({ type: 'recordPrepare' });
    post([command(0, CMD.arm, TRACK_AT, 1, 1)]);
  }
  return {
    set(chain) {
      post(takes.set(chainRacks(chain), { track: TRACK_AT + 1 }));
      post(place.set(chainRacks(chain), { track: TRACK_AT }));
    },
    run(seconds) {
      const n = Math.round(seconds * RATE);
      const out = engine.render(n, playing ? null : tone(at, n))[0];
      at += n;
      return out;
    },
  };
}

const step = (x) => {
  let worst = 0;
  for (let i = 1; i < x.length; i += 1) worst = Math.max(worst, Math.abs(x[i] - x[i - 1]));
  return worst;
};
const level = (x) => 10 * Math.log10(x.reduce((a, v) => a + v * v, 0) / x.length + 1e-20);

describe.each([
  ['listened to, transport stopped', false],
  ['on a clip, playing', true],
])('changing the guitar Sound %s', (_, playing) => {
  it('does not click, and ends as that Sound sounds', async () => {
    const live = await rig(playing);
    let chain = setAmp(soundChain('clean'), { gain: 10 });
    live.set(chain);
    live.run(1.5);
    let before = step(live.run(0.5));
    const rows = [];
    for (const name of ['clean', 'crunch', 'lead', 'bass', 'clean']) {
      chain = soundChain(name);
      live.set(chain);
      const during = step(live.run(0.5));
      live.run(1);
      const settled = live.run(0.5);
      const after = step(settled);
      const fresh = await rig(playing);
      fresh.set(chain);
      fresh.run(2);
      rows.push({
        name,
        step: during / Math.max(before, after),
        off: level(settled) - level(fresh.run(0.5)),
      });
      before = after;
    }
    process.stdout.write(
      rows
        .map((r) => `${r.name}: step x${r.step.toFixed(2)}, ${r.off.toFixed(2)} dB off`)
        .join('; ') + '\n'
    );
    for (const r of rows) {
      expect(r.step).toBeLessThan(1.3);
      expect(Math.abs(r.off)).toBeLessThan(0.5);
    }
  }, 120000);
});
