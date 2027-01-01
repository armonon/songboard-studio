import { test, expect } from 'vitest';
import { vocalIndex, bothSing } from './forecast.js';

test('vocalIndex processes audio correctly', () => {
  const audio = new Float32Array(1000).fill(0.5);
  const result = vocalIndex([audio], 1000);
  expect(result).toBeInstanceOf(Uint8Array);
  expect(result.length).toBe(20);
});

test('vocalIndex applies RMS with floor', () => {
  const audio = new Float32Array(1000).fill(0.001);
  const result = vocalIndex([audio], 1000);
  expect(result[0]).toBe(0); // Should be floored to 0
});

test('vocalIndex removes short bursts', () => {
  const audio = new Float32Array(1000).fill(0);
  audio[500] = 0.5;
  const result = vocalIndex([audio], 1000);
  expect(result[10]).toBe(0); // Short burst should be removed
});

test('bothSing handles overlapping cases', () => {
  const a = new Uint8Array(40).fill(0);
  const b = new Uint8Array(40).fill(0);
  a[10] = 1;
  b[10] = 1;
  expect(bothSing(a, b, 10, 10, 1000, 120)).toBeNull();
});

test('bothSing calculates bars correctly', () => {
  const a = new Uint8Array(40).fill(0);
  const b = new Uint8Array(40).fill(0);
  a.fill(1, 10, 18);
  b.fill(1, 30, 38);
  expect(bothSing(a, b, 0, 1000, 1000, 120)).toBe(1);
});

test('bothSing handles boundary conditions', () => {
  const a = new Uint8Array(40).fill(0);
  const b = new Uint8Array(40).fill(0);
  expect(bothSing(a, b, 0, 0, 1000, 120)).toBeNull();
});

test('bothSing handles silence', () => {
  const a = new Uint8Array(40).fill(0);
  const b = new Uint8Array(40).fill(0);
  expect(bothSing(a, b, 10, 20, 1000, 120)).toBeNull();
});
