import { pack } from './pack.js';
import { test, expect } from 'vitest';

test('pack handles extrema', () => {
  const input = [new Float32Array([-1, 32767 / 32768])];
  const result = pack(input);
  expect(result[0]).toBeInstanceOf(Int16Array);
  expect(result[0][0]).toBe(-32768);
  expect(result[0][1]).toBe(32767);
});

test('pack handles stereo', () => {
  const input = [new Float32Array([0.5, -0.5]), new Float32Array([-0.25, 0.25])];
  const result = pack(input);
  expect(result[0]).toBeInstanceOf(Int16Array);
  expect(result[1]).toBeInstanceOf(Int16Array);
});

test('pack handles fractional values', () => {
  const input = [new Float32Array([0.1, 0.9])];
  const result = pack(input);
  expect(result).toBe(input);
});

test('pack handles positive full scale', () => {
  const input = [new Float32Array([0.5, 1.0])];
  const result = pack(input);
  expect(result).toBe(input);
});

import { Voice } from './mixer.worklet.js';

test('worklet reads both compact channels without a change in level', () => {
  const data = [Float32Array.of(-1, 0.5), Float32Array.of(32767 / 32768, -0.25)];
  const v = new Voice();
  v.apply({ data: pack(data), gain: 1, playing: true });
  const l = new Float32Array(2),
    r = new Float32Array(2);
  v.mix(l, r, 0, 2);
  expect([l, r]).toEqual(data);
});
