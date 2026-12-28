// The load and dropout meter: turns what the worklet, Chrome and the page each see into
// figures. Pure functions, so they can be tested without a browser.
const BINS_PER_DOUBLING = 8;

/** The block time, in ms, that `share` of the blocks stayed under (upper edge of the bin). */
export function percentileMs(histogram, share) {
  let total = 0;
  for (const count of histogram) total += count;
  if (!total) return null;
  let seen = 0;
  for (let bin = 0; bin < histogram.length; bin += 1) {
    seen += histogram[bin];
    if (seen >= share * total) return 2 ** ((bin + 1) / BINS_PER_DOUBLING) / 1000;
  }
  return null;
}

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};

/**
 * Finds lasting steps in a series of "how far is the audio clock behind the wall clock"
 * readings (ms). A step is a rise of `least` ms or more between the level of the `span`
 * readings before a point and the `span` readings from it on. Timing that wanders and comes
 * back is not a step. Returns [{ index, ms }].
 */
export function findSteps(series, least = 2, span = 5) {
  const steps = [];
  let level = null;
  for (let i = span; i + span <= series.length; i += 1) {
    const before = level ?? median(series.slice(i - span, i));
    const after = median(series.slice(i, i + span));
    const lowAfter = Math.min(...series.slice(i, i + span));
    if (lowAfter - before >= least && after - before >= least) {
      // Put the step where the series first leaves the old level.
      steps.push({ index: i, ms: after - before });
      level = after;
      i += span - 1;
    } else level = null;
  }
  return steps;
}

/** Sums up a worklet 'stats' message. */
export function summariseStats(stats, sampleRate) {
  if (!stats) return null;
  const budgetMs = (128 * 1000) / sampleRate;
  const steps = findSteps(stats.gaps);
  // The device asks for audio in bursts: most waits between calls are near 0 and the rest
  // sit at the burst period. That period is the device's callback size.
  let burstBin = 2;
  let total = 0;
  for (let bin = 0; bin < stats.callGaps.length; bin += 1) {
    total += stats.callGaps[bin];
    if (bin > 2 && stats.callGaps[bin] > stats.callGaps[burstBin]) burstBin = bin;
  }
  const longCalls = [];
  for (let i = 0; i < stats.longCalls.length; i += 2)
    longCalls.push({ seconds: stats.longCalls[i] / sampleRate, ms: stats.longCalls[i + 1] });
  return {
    blocks: stats.blocks,
    budgetMs,
    fineClock: stats.fineClock,
    meanMs: stats.blocks ? stats.sumMs / stats.blocks : null,
    p50Ms: stats.fineClock ? percentileMs(stats.histogram, 0.5) : null,
    p95Ms: stats.fineClock ? percentileMs(stats.histogram, 0.95) : null,
    p99Ms: stats.fineClock ? percentileMs(stats.histogram, 0.99) : null,
    maxMs: stats.maxMs,
    overBudget: stats.overBudget,
    burstMs: total && stats.callGaps[burstBin] ? burstBin : null,
    longestCallMs: stats.longestCall,
    longCalls,
    steps,
    lostMs: steps.reduce((sum, step) => sum + step.ms, 0),
    missedBlocks: Math.round(steps.reduce((sum, step) => sum + step.ms, 0) / budgetMs),
    gaps: Array.from(stats.gaps),
  };
}

/** Chrome's own playback figures, or null where the browser has none. */
export function readPlaybackStats(context) {
  const stats = context.playbackStats;
  if (!stats) return null;
  return {
    underrunEvents: stats.underrunEvents ?? stats.fallbackFramesEvents ?? null,
    underrunSeconds: stats.underrunDuration ?? stats.fallbackFramesDuration ?? null,
    totalSeconds: stats.totalDuration ?? stats.totalFramesDuration ?? null,
    averageLatency: stats.averageLatency ?? null,
    minimumLatency: stats.minimumLatency ?? null,
    maximumLatency: stats.maximumLatency ?? null,
  };
}

/**
 * Watches the output from the page, without the audio thread's help: Chrome's
 * getOutputTimestamp() pairs a context time with a wall-clock time, and their difference
 * only moves when the output stalls. Returns { stop() -> { series, steps, lostMs } }.
 */
export function watchOutput(context, everyMs = 250) {
  const series = [];
  const read = () => {
    const stamp = context.getOutputTimestamp?.();
    if (stamp && stamp.contextTime > 0)
      series.push(stamp.performanceTime - stamp.contextTime * 1000);
  };
  const timer = setInterval(read, everyMs);
  return {
    stop() {
      clearInterval(timer);
      const steps = findSteps(series, 2, 4);
      return { series, steps, lostMs: steps.reduce((sum, step) => sum + step.ms, 0) };
    },
  };
}
