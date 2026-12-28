// Recording through the WebAssembly engine, with a software loopback: what comes out goes back
// in, `ROUND` frames later, as a microphone beside a speaker would hear it.
// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createDirectEngine } from './directEngine.js';
import { createEngineCapture } from './engineCapture.js';

const SR = 48000;
const bytes = readFileSync(new URL('./sattari-engine.wasm', import.meta.url));

/** `round`: frames from the engine's output to its input, a whole number of blocks or not. */
async function rig(round, block) {
  const engine = await createDirectEngine(bytes, { sampleRate: SR, tracks: 4 });
  const line = new Float32Array(1 << 17); // what has been sent out, waiting to come back
  let at = 0;
  const out = [];
  const run = (frames) => {
    for (let done = 0; done < frames; done += block) {
      const n = Math.min(block, frames - done);
      const input = new Float32Array(n);
      for (let k = 0; k < n; ++k)
        input[k] = at + k >= round ? line[(at + k - round) % line.length] : 0;
      const [left] = engine.render(n, input);
      for (let k = 0; k < n; ++k) line[(at + k) % line.length] = left[k];
      out.push(left);
      at += n;
    }
  };
  const capture = createEngineCapture({ host: engine, rate: SR });
  const wait = async (seconds) => run(Math.round(seconds * SR));
  return { engine, capture, run, wait };
}

const onsets = (x) => {
  const found = [];
  let top = 0;
  for (const v of x) top = Math.max(top, Math.abs(v));
  for (let i = 0, quiet = Infinity; i < x.length; i += 1) {
    if (Math.abs(x[i]) > top / 3) {
      if (quiet > 2000) found.push(i);
      quiet = 0;
    } else quiet += 1;
  }
  return found;
};

describe('recording through the engine', () => {
  // The loopback cannot be shorter than the block the input is handed over in.
  for (const [round, block] of [
    [128, 128],
    [1000, 128],
    [2611, 97],
  ]) {
    it(`puts a looped-back click on the grid after the timing check (${round} frames round)`, async () => {
      const { capture, wait } = await rig(round, block);
      const offset = await capture.measure(wait);
      expect(offset).toBe(round + 64); // the loop, and the engine's own look-ahead
      capture.start({ beat: 4, countIn: 4, offset, click: true });
      await wait(2 + 2);
      const done = capture.stop();
      await wait(0.2);
      const take = await done;
      // 120 bpm again: a click every 24000 frames, the first one on the take's first sample.
      const found = onsets(take.data);
      expect(found.length).toBeGreaterThanOrEqual(3);
      found.forEach((at, i) => expect(Math.abs(at - i * 24000)).toBeLessThanOrEqual(1));
      expect(take.lost).toBe(0);
    });
  }

  it('gives one take, marked at every time round the loop', async () => {
    const { capture, wait } = await rig(512, 128);
    capture.start({ beat: 0, loop: [0, 2], offset: 576, click: true });
    await wait(2.6);
    const done = capture.stop();
    await wait(0.2);
    const take = await done;
    expect(take.passes.map((p) => p.from)).toEqual([0, 48000, 96000]);
    expect(take.passes.reduce((n, p) => n + p.frames, 0)).toBe(take.data.length);
  });

  it('says nothing was heard when nothing comes back', async () => {
    const engine = await createDirectEngine(bytes, { sampleRate: SR, tracks: 4 });
    const capture = createEngineCapture({ host: engine, rate: SR });
    expect(await capture.measure(async (s) => engine.render(Math.round(s * SR)))).toBeNull();
  });
});
