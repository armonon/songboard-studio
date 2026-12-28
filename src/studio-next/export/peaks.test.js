import { describe, expect, it } from 'vitest';
import { keepUnderZero } from './peaks.js';

// The meter is stood in for: a file that reads `over` dB above the gain it was made with.
const run = (over, slope = 1) => {
  const made = [];
  return keepUnderZero(
    async (gainDb) => {
      made.push(gainDb);
      return gainDb;
    },
    async (gainDb) => ({ truePeakDb: over + gainDb * slope })
  ).then((out) => ({ ...out, made }));
};

describe('keepUnderZero', () => {
  it('keeps the chosen loudness when the file is not over', async () => {
    for (const over of [-0.6, 0]) {
      expect(await run(over)).toMatchObject({ turnedDownDb: 0, made: [0] });
    }
  });

  it('turns a file that is over down by just enough', async () => {
    const out = await run(0.5);
    expect(out.turnedDownDb).toBe(0.6);
    expect(out.read.truePeakDb).toBeLessThanOrEqual(0);
    expect(out.made).toEqual([0, -0.6]);
  });

  it('goes again when the peak moves less than the gain', async () => {
    const out = await run(1, 0.5);
    expect(out.read.truePeakDb).toBeLessThanOrEqual(0);
    expect(out.made.length).toBeGreaterThan(2);
  });

  it('gives no file rather than one that is over', async () => {
    await expect(run(1, 0)).rejects.toThrow('0 dB');
  });
});
