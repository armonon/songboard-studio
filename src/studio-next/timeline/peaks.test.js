import { describe, expect, it, vi } from 'vitest';
import { BUCKETS, buildPeaks, peakBetween, peakBytes } from './peaks.js';
import { createPeaksCache } from './peaksCache.js';
import { peaksKey, readSource } from './sources.js';

const length = 200000;
const samples = new Float32Array(length);
samples[1000] = 0.5;
samples[100000] = -1;
const source = { id: 'a', kind: 'pcm', samples, sampleRate: 48000, length };
const peaks = buildPeaks(length, (at, into) => readSource(source, at, into));

describe('peaks', () => {
  it('has a level for each bucket size', () => {
    expect(peaks.levels.map((l) => l.length / 2)).toEqual(
      BUCKETS.map((b) => Math.ceil(length / b))
    );
  });

  it('finds the loudest sample at every zoom', () => {
    for (const span of [256, 3000, 70000]) {
      expect(
        peakBetween(peaks, 1000 - (1000 % span), 1000 - (1000 % span) + span)
      ).toBeGreaterThanOrEqual(0.49);
    }
    expect(peakBetween(peaks, 0, length)).toBe(1);
    expect(peakBetween(peaks, 2000, 3000)).toBe(0);
  });

  it('asks for the samples themselves when the zoom is finer than a bucket', () => {
    expect(peakBetween(peaks, 1000, 1100)).toBeNull();
  });

  it('keeps an hour of audio under two megabytes', () => {
    const hour = 3600 * 48000;
    const bytes = BUCKETS.reduce((sum, b) => sum + 2 * Math.ceil(hour / b), 0);
    expect(bytes).toBeLessThan(2 * 1024 * 1024);
    expect(peakBytes(peaks)).toBeLessThan(length / 64);
  });

  it('reads a generated source the same way from any starting point', () => {
    const made = {
      id: 'g',
      kind: 'generated',
      seed: 3,
      sampleRate: 48000,
      length: 100000,
      quiet: [[0.4, 0.5]],
    };
    const whole = new Float32Array(100000);
    readSource(made, 0, whole);
    const part = new Float32Array(3000);
    readSource(made, 39000, part);
    expect(Array.from(part)).toEqual(Array.from(whole.subarray(39000, 42000)));
    expect(Math.max(...whole.subarray(40000, 50000))).toBeLessThan(0.05);
  });
});

describe('peaks cache', () => {
  const made = (seed) => ({
    id: `s${seed}`,
    kind: 'generated',
    seed,
    sampleRate: 48000,
    length: 65536,
  });
  const fakeWorker = (log) => () => {
    const worker = {
      terminate: vi.fn(),
      postMessage({ key, source: s }) {
        log.push(s.seed);
        const result = buildPeaks(s.length, (at, into) => readSource(s, at, into));
        queueMicrotask(() => worker.onmessage({ data: { key, peaks: result } }));
      },
    };
    return worker;
  };
  const settle = () => new Promise((done) => setTimeout(done, 0));

  it('builds once, then answers from memory', async () => {
    const log = [];
    const ready = vi.fn();
    const cache = createPeaksCache({ makeWorker: fakeWorker(log), onReady: ready });
    expect(cache.get(made(1))).toBeNull();
    cache.get(made(1));
    await settle();
    expect(cache.get(made(1))).not.toBeNull();
    expect(log).toEqual([1]);
    expect(ready).toHaveBeenCalledWith(peaksKey(made(1)));
    cache.close();
  });

  it('takes what the store already has without building', async () => {
    const log = [];
    const kept = new Map();
    const store = { get: async (k) => kept.get(k) ?? null, put: async (k, v) => kept.set(k, v) };
    const first = createPeaksCache({ makeWorker: fakeWorker(log), store });
    first.get(made(2));
    await settle();
    first.close();
    const second = createPeaksCache({ makeWorker: fakeWorker(log), store });
    second.get(made(2));
    await settle();
    expect(second.get(made(2))).not.toBeNull();
    expect(log).toEqual([2]);
  });

  it('drops the least recently drawn when over its budget', async () => {
    const log = [];
    const one = peakBytes(buildPeaks(65536, (at, into) => readSource(made(1), at, into)));
    const cache = createPeaksCache({ makeWorker: fakeWorker(log), budget: one * 2 });
    for (const seed of [1, 2, 3]) {
      cache.get(made(seed));
      await settle();
    }
    expect(cache.stats().held).toBe(2);
    expect(cache.stats().bytes).toBeLessThanOrEqual(one * 2);
    cache.close();
  });
});
