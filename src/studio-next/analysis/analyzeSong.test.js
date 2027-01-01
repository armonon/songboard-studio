// The song analysis as the screens call it, with the committed WebAssembly and a Worker stood
// in for. Generated clicks, which are not real music; wasm/analysis/test has the rest.
// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createAnalyzer } from './analysisCore.js';
import { analyzeSong } from './analyzeSong.js';

const SR = 44100;
const analyze = await createAnalyzer(
  readFileSync(new URL('./sattari-analysis.wasm', import.meta.url))
);

function clicks(bpm, seconds = 12) {
  const data = new Float32Array(seconds * SR);
  for (let beat = 0; ; beat += 1) {
    const at = Math.round((0.5 + (beat * 60) / bpm) * SR);
    if (at >= data.length) break;
    for (let i = 0; i < 1300 && at + i < data.length; i += 1)
      data[at + i] = 0.8 * Math.exp(-i / 220) * Math.sin((2 * Math.PI * 1800 * i) / SR);
  }
  return { numberOfChannels: 1, sampleRate: SR, getChannelData: () => data };
}

const worker = () => {
  const stand = {
    terminate() {},
    postMessage({ id, channels, sampleRate }) {
      stand.onmessage({ data: { id, result: analyze(channels, sampleRate) } });
    },
  };
  return stand;
};

describe('analyzeSong', () => {
  it('gives the tempo, the second reading and the beats of a click track', async () => {
    const found = await analyzeSong(clicks(128), { makeWorker: worker });
    expect(found.bpm).toBeCloseTo(128, 0);
    expect(found.secondBpm).not.toBeNull();
    expect(found.firstBeat).toBeCloseTo(0.5, 1);
    expect(found.beats.length).toBeGreaterThan(20);
    expect(found.seconds).toBeCloseTo(12, 5);
  });

  it('gives nulls for silence', async () => {
    const data = new Float32Array(SR);
    const found = await analyzeSong(
      { numberOfChannels: 1, sampleRate: SR, getChannelData: () => data },
      { makeWorker: worker }
    );
    expect(found).toMatchObject({ bpm: null, secondBpm: null, key: null, beats: [] });
  });

  it('refuses with the words of the Worker', async () => {
    const failing = () => {
      const stand = {
        terminate() {},
        postMessage: () => stand.onmessage({ data: { error: 'no room' } }),
      };
      return stand;
    };
    await expect(analyzeSong(clicks(100, 2), { makeWorker: failing })).rejects.toThrow('no room');
  });
});

it('transfers only a disposable mix, keeping original channels and drum takes usable', async () => {
  const drums = [new Float32Array([0.25, 0.5])];
  const makeWorker = () => ({
    terminate() {},
    postMessage(data, transfer) {
      const received = structuredClone(data, { transfer });
      this.onmessage({ data: { result: received.channels[0][0] } });
    },
  });
  const mix = new Float32Array([0.125, 0.25]);
  const buffer = { numberOfChannels: 1, sampleRate: 48000, getChannelData: () => mix };
  expect(await analyzeSong(buffer, { drums, makeWorker })).toBe(0.125);
  expect(mix.byteLength).toBe(8);
  expect(await analyzeSong(buffer, { drums, makeWorker, transferChannels: true })).toBe(0.125);
  expect(mix.byteLength).toBe(0);
  expect(drums[0][0]).toBe(0.25);
});
