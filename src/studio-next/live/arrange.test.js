import { test, expect } from 'vitest';
import { Voice } from './mixer.worklet.js';
import { blocksOf, paint, cut } from './arrange.js';
import { writeWav, readWav } from '../export/wav.js';

test.each([false, true])(
  'mute, gain, re-entry, cut and WAV match live samples (effects and loop %s)',
  (effects) => {
    const n = 20000;
    const data = [Float32Array.from({ length: n }, (_, i) => Math.sin(i * 0.09))];
    const events = [{ type: 'load', ref: 0, song: 0, at: 0 }];
    const v = new Voice(),
      l = new Float32Array(n),
      r = new Float32Array(n);
    let start = 0;
    for (const [at, gain, glide] of [
      [0, 0.6, 0],
      [502, 0.3, 960],
      [1378, 0, 1440],
      [6000, 0.75, 1440],
      [8000, 0.1, 960],
    ]) {
      v.mix(l, r, start, at);
      const c = {
        index: 0,
        ...(effects
          ? { loop: { start: 45, end: 333 }, tone: [gain, 1, 0.7], cutoff: 0.25 + gain / 2 }
          : {}),
        muted: gain === 0,
        gain,
        glide,
        ...(at ? {} : { pos: 0, playing: true }),
      };
      v.apply({ ...c, data });
      events.push({ at, changes: [c] });
      start = at;
    }
    v.mix(l, r, start, n);
    events.push({ type: 'end', at: n });
    const blocks = blocksOf({ events });
    expect(blocks).toHaveLength(2);
    const left = new Float32Array(n),
      right = new Float32Array(n);
    for (const b of blocks.flatMap((x) => cut(x, 6600).flatMap((y) => cut(y, 8100))))
      paint(b, data, left, right);
    const wav = readWav(writeWav({ l: left, r: right }, 48000, { bits: 32 }));
    expect(wav.l.every((x, i) => x === l[i])).toBe(true);
    expect(wav.r.every((x, i) => x === r[i])).toBe(true);
  }
);

test('whole song and replacement stems crossfade without a dip or a repeated frame', () => {
  const data = [Float32Array.from({ length: 1500 }, (_, i) => i / 1500)];
  const old = new Voice(),
    tail = new Voice();
  const l = new Float32Array(1200),
    r = new Float32Array(1200);
  old.apply({ data, pos: 0, gain: 1, playing: true });
  old.mix(l, r, 0, 100);
  old.apply({ next: data });
  old.handoffTo(tail, 720);
  old.apply({ activate: true, pos: 100, gain: 1, glide: 720 });
  old.mix(l, r, 100, 1200);
  tail.mix(l, r, 100, 820);
  expect(l.every((v, i) => Math.abs(v - data[0][i]) < 1e-6)).toBe(true);
  expect(tail.gain).toBe(0);
});

test('short stem ramp is continuous and advances through a muted loop', () => {
  const v = new Voice();
  const l = new Float32Array(1024),
    r = l.slice();
  v.apply({
    data: [new Float32Array(600).fill(1)],
    playing: true,
    pos: 0,
    loop: { start: 10, end: 510 },
    gain: 1,
    glide: 0,
  });
  v.mix(l, r, 0, 128);
  v.apply({ gain: 0, glide: 192 });
  v.mix(l, r, 128, 320);
  v.mix(l, r, 320, 448);
  v.mix(l, r, 448, 576);
  expect(v.pos).toBe(76);
  v.apply({ gain: 1, glide: 192 });
  v.mix(l, r, 576, 768);
  expect(l[319]).toBe(0);
  expect(l[575]).toBe(0);
  expect(l[767]).toBe(1);
  expect(l.slice(1, 768).every((x, i) => Math.abs(x - l[i]) < 0.0053)).toBe(true);
  expect(l).toEqual(r);
});
