import { expect, test, vi } from 'vitest';
import { chooseOutput, outputStatus, readBuffer, saveBuffer } from './output.js';
test('unknown output latency and unavailable counters are not zero', () => {
  expect(outputStatus({ state: 'suspended' })).toBeNull();
  expect(outputStatus({ state: 'running', outputLatency: 0 })).toEqual({ ms: null, drops: null });
});
test('includes base delay and reports underruns separately', () => {
  expect(
    outputStatus({
      state: 'running',
      baseLatency: 0.003,
      outputLatency: 0.024,
      playbackStats: { underrunEvents: 4 },
    })
  ).toEqual({ ms: 27, drops: 4 });
});
test('only switches to an explicitly selected sink', async () => {
  const ctx = { setSinkId: vi.fn() };
  const selectAudioOutput = vi
    .fn()
    .mockRejectedValueOnce(new DOMException('cancel', 'AbortError'))
    .mockResolvedValueOnce({ deviceId: 'wired' });
  await chooseOutput(ctx, { selectAudioOutput });
  expect(ctx.setSinkId).not.toHaveBeenCalled();
  await chooseOutput(ctx, { selectAudioOutput });
  expect(ctx.setSinkId).toHaveBeenCalledWith('wired');
});
test('a larger buffer is opt-in and unknown values return to fast playback', () => {
  try {
    const data = new Map();
    vi.stubGlobal('localStorage', {
      getItem: (key) => data.get(key),
      setItem: (key, value) => data.set(key, value),
    });
    expect(readBuffer()).toBe(128);
    expect(saveBuffer(512)).toBe(true);
    expect(readBuffer()).toBe(512);
    saveBuffer(-1);
    expect(readBuffer()).toBe(128);
    vi.stubGlobal('localStorage', undefined);
    expect(saveBuffer(512)).toBe(false);
    expect(readBuffer()).toBe(128);
  } finally {
    vi.unstubAllGlobals();
  }
});
