import { test, expect } from 'vitest';
import { drumHits, drumPhase, keepHits, lockDrums, restoreAttacks } from './transients.js';
test.each([44100, 48000])('early and late hits stay stereo and land on beats at %i', (rate) => {
  const a = new Float32Array(rate * 4);
  const beats = [0.5, 1, 1.5, 2, 2.5, 3];
  const offsets = [-0.025, 0.055, -0.048, 0.025, 0.015, -0.052];
  beats.forEach((t, i) => (a[Math.round(rate * (t + offsets[i]))] = 1));
  const [l, r] = lockDrums([a, a.map((x) => -x)], rate, 120, 0);
  expect(l.length).toBe(a.length);
  expect(l.every((x, i) => Number.isFinite(x) && x === -r[i])).toBe(true);
  expect(l.reduce((n, x) => n + (x !== 0), 0)).toBe(beats.length);
  for (const beat of beats) {
    const sample = Math.round(beat * rate),
      radius = Math.ceil(0.004 * rate);
    expect(l.subarray(sample - radius, sample + radius).includes(1)).toBe(true);
  }
});
test('quiet material and aligned hits stay untouched', () => {
  const a = new Float32Array(96000);
  expect(lockDrums([a], 48000, 120, 0)[0]).toBe(a);
  a[24000] = 1;
  expect(lockDrums([a], 48000, 120, 0)[0]).toBe(a);
});
test('source dynamics recover an attack in the stretched signal without changing polarity', () => {
  const x = new Float32Array(48000);
  const y = new Float32Array(24000);
  x.fill(0.75, 24000, 26000);
  y.fill(0.25, 12000, 13000);
  const [l, r] = restoreAttacks([x, x], [y, y.map((v) => -v)], 48000, 2, 0);
  expect(l[12500]).toBeGreaterThan(0.4);
  expect(l.every((v, i) => Number.isFinite(v) && v === -r[i])).toBe(true);
  expect(l[0]).toBe(0);
});

test('a recurring accent corrects beat phase but silence leaves it alone', () => {
  const a = new Float32Array(48000 * 10);
  expect(drumPhase([a], 48000, 120, 0.5)).toBe(0.5);
  for (let t = 0.55; t < 10; t += 0.5) a[Math.round(t * 48000)] = 1;
  expect(drumPhase([a], 48000, 120, 0.5)).toBeCloseTo(0.55, 2);
});
test('locking a soft kick leaves the offbeat in place and keeps headroom', () => {
  const a = new Float32Array(48000);
  a[24000 + 1680] = 0.25;
  a[36000] = 0.6;
  const [out] = lockDrums([a], 48000, 120, 0);
  expect(out[36000]).toBeCloseTo(0.6);
  expect(out[24000 + 1680]).toBe(0);
  expect(out.slice(23904, 24097).some((v) => v > 0.25 && v <= 0.36)).toBe(true);
});

test('compact correction keeps a small timing offset and moves the late hit only', () => {
  const drums = new Float32Array(96000);
  drums[24288] = 0.8;
  drums[50400] = 1;
  const [out] = lockDrums([drums], 48000, 120, 0, true);
  expect(out[24288]).toBe(drums[24288]);
  expect(out[50400]).toBe(0);
  expect(out[48000]).toBe(1);
  expect(drums[50400]).toBe(1);
  const [legacy] = lockDrums([drums], 48000, 120, 0);
  expect(legacy[24288]).toBe(0);
});
test('should return output unchanged when speed is 1', () => {
  const source = [new Float32Array([0, 1, 0])];
  const out = [new Float32Array([0, 1, 0])];
  const result = restoreAttacks(source, out, 44100, 1, 0);
  expect(result).toBe(out);
});

test('should return output unchanged when pitch is not 0', () => {
  const source = [new Float32Array([0, 1, 0])];
  const out = [new Float32Array([0, 1, 0])];
  const result = restoreAttacks(source, out, 44100, 2, 1);
  expect(result).toBe(out);
});

test('should not produce silent output for non-silent input', () => {
  const source = [new Float32Array([0, 1, 0])];
  const out = [new Float32Array([0, 1, 0])];
  const result = restoreAttacks(source, out, 44100, 2, 0);
  expect(result[0].some((val) => val !== 0)).toBe(true);
});

test('should handle empty output gracefully', () => {
  const source = [new Float32Array([0, 1, 0])];
  const out = [];
  const result = restoreAttacks(source, out, 44100, 2, 0);
  expect(result).toBe(out);
});

test.each([44100, 48000])(
  'natural correction protects accents and corrects a lone late hit at %i',
  (rate) => {
    const a = new Float32Array(rate * 3);
    const index = (t) => Math.round(t * rate);
    a[index(0.506)] = 1;
    a[index(0.75)] = 0.5;
    a[index(1.03)] = 1;
    a[index(1.5)] = 0.95;
    a[index(1.535)] = 1;
    a[a.length - 1] = 0.7;
    const [l, r] = lockDrums([a, a.map((v) => -v)], rate, 120, 0, 'natural');
    expect(l[index(0.506)]).toBe(1);
    expect(l[index(0.75)]).toBe(0.5);
    expect(l[index(1.03)]).toBe(0);
    expect(l.slice(index(0.995), index(1.005)).includes(1)).toBe(true);
    expect(l[index(1.5)]).toBe(a[index(1.5)]);
    expect(l[index(1.535)]).toBe(1);
    expect(l[l.length - 1]).toBe(a[a.length - 1]);
    expect(l.filter(Boolean)).toHaveLength(6);
    expect(l.every((v, i) => Number.isFinite(v) && v === -r[i])).toBe(true);
  }
);
test('focused recovery keeps both channels linked and bypasses pitch changes', () => {
  const a = Float32Array.from({ length: 48000 }, (_, i) =>
    i > 24000 && i < 25000 ? (i % 2 ? 1 : -1) : 0
  );
  const b = Float32Array.from(a.slice(12000, 36000), (v) => v / 8);
  const source = [a, a],
    out = [b, b.map((x) => -x)];
  const before = b.slice();
  restoreAttacks(source, out, 48000, 2, 2, true);
  expect(b).toEqual(before);
  restoreAttacks(source, out, 48000, 2, 0, true);
  expect(Math.abs(b[12250])).toBeGreaterThan(0.14);
  expect(b.every((v, i) => Number.isFinite(v) && v === -out[1][i])).toBe(true);
});

test.each([
  [44100, 0.8],
  [48000, 1.25],
])('hits return at full strength on the new beat at %i, speed %f', (rate, speed) => {
  const n = rate * 2;
  const src = new Float32Array(n);
  const marks = [0.5, 0.8, 1.4].map((t) => Math.round(t * rate));
  for (const m of marks)
    for (let i = 0; i < 400; i++) src[m + i] = (i % 2 ? -0.8 : 0.8) * (1 - i / 400);
  const hop = Math.round(rate * 0.002);
  const found = drumHits([src], rate);
  expect(found).toHaveLength(3);
  found.forEach((h, i) => expect(Math.abs(h - marks[i])).toBeLessThanOrEqual(hop));
  // A smeared render: quiet hits with energy ahead of them.
  const size = Math.round(n / speed);
  const smear = Float32Array.from({ length: size }, (_, i) => 0.05 * Math.sin(i / 9));
  const l = smear.slice(),
    r = smear.map((v) => -v);
  const out = keepHits([src, src.map((v) => -v)], [l, r], rate, speed, 0);
  expect(out[0]).toBe(l);
  expect(l.every((v, i) => Number.isFinite(v) && v === -r[i])).toBe(true);
  found.forEach((h) => {
    const to = Math.round(h / speed);
    for (let k = -Math.round(0.013 * rate); k < Math.round(0.005 * rate); k++)
      expect(l[to + k]).toBeCloseTo(src[h + k], 6);
  });
  // Between hits nothing changes.
  const quiet = Math.round(marks[1] / speed + 0.05 * rate);
  expect(l.slice(quiet, quiet + 2000)).toEqual(smear.slice(quiet, quiet + 2000));
});
test('exact hits leave pitch changes, original tempo and silence alone', () => {
  const src = new Float32Array(48000);
  src[24000] = 1;
  const out = [new Float32Array(38400).fill(0.1)];
  const before = out[0].slice();
  expect(keepHits([src], out, 48000, 1.25, 2)[0]).toEqual(before);
  expect(keepHits([src], out, 48000, 1, 0)[0]).toEqual(before);
  expect(keepHits([new Float32Array(48000)], out, 48000, 1.25, 0)[0]).toEqual(before);
});
test('closely spaced hits do not overlap or exceed the source peak', () => {
  const src = new Float32Array(48000);
  for (let i = 0; i < 12; i++) src[6000 + i * 2400] = i % 2 ? -0.9 : 0.9;
  const out = keepHits([src], [new Float32Array(Math.round(48000 / 1.4))], 48000, 1.4, 0)[0];
  expect(out.every((v) => Math.abs(v) <= 0.9 + 1e-6)).toBe(true);
  expect(out.filter((v) => Math.abs(v) > 0.8)).toHaveLength(12);
});
