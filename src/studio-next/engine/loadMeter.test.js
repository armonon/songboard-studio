import { describe, expect, it } from 'vitest';
import { barsAndBeats } from './engineProtocol.js';
import { findSteps, percentileMs, summariseStats } from './loadMeter.js';

describe('findSteps', () => {
  it('finds nothing in a steady series that wanders and comes back', () => {
    const series = Array.from(
      { length: 120 },
      (_, i) => 3 + (i % 7 === 0 ? 4 : 0) + 0.3 * Math.sin(i)
    );
    expect(findSteps(series)).toEqual([]);
  });

  it('finds each lasting step with its size', () => {
    const series = [];
    for (let i = 0; i < 100; i += 1)
      series.push((i >= 30 ? 10.7 : 0) + (i >= 70 ? 32 : 0) + 0.2 * (i % 3));
    const steps = findSteps(series);
    expect(steps.map((step) => step.index)).toEqual([30, 70]);
    expect(steps[0].ms).toBeCloseTo(10.7, 0);
    expect(steps[1].ms).toBeCloseTo(32, 0);
  });

  it('does not count slow drift between two clocks', () => {
    const series = Array.from({ length: 600 }, (_, i) => i * 0.01);
    expect(findSteps(series)).toEqual([]);
  });
});

describe('summariseStats', () => {
  it('turns steps into missed blocks and reads the burst period', () => {
    const callGaps = new Uint32Array(128);
    callGaps[0] = 3000;
    callGaps[11] = 1000;
    const gaps = Array.from({ length: 60 }, (_, i) => (i >= 20 ? 32 : 0));
    const histogram = new Uint32Array(96);
    histogram[40] = 90;
    histogram[60] = 10;
    const summary = summariseStats(
      {
        blocks: 100,
        sumMs: 5,
        maxMs: 0.4,
        overBudget: 0,
        fineClock: true,
        histogram,
        callGaps,
        longestCall: 43,
        longCalls: [48000, 43],
        gaps,
      },
      48000
    );
    expect(summary.burstMs).toBe(11);
    expect(summary.missedBlocks).toBe(12);
    expect(summary.longCalls).toEqual([{ seconds: 1, ms: 43 }]);
    expect(summary.p50Ms).toBeCloseTo(percentileMs(histogram, 0.5));
  });
});

describe('barsAndBeats', () => {
  it('counts from 1 in 4/4 and in 6/8', () => {
    expect(barsAndBeats(0)).toEqual({ bar: 1, beat: 1, sixteenth: 1 });
    expect(barsAndBeats(5.25)).toEqual({ bar: 2, beat: 2, sixteenth: 2 });
    expect(barsAndBeats(3, 6, 8)).toEqual({ bar: 2, beat: 1, sixteenth: 1 });
  });
});
