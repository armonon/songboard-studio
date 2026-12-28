// The text behind "Copy results" on the engine bench. A pure function, so the wording can be
// read and tested without a browser.
const ms = (value, digits = 3) => (value == null ? 'not measured' : `${value.toFixed(digits)} ms`);
const share = (value, budget) =>
  value == null ? '' : ` (${((100 * value) / budget).toFixed(1)}% of a block)`;

export function engineBenchReport(result) {
  const { scene, device, run, compare } = result;
  const lines = ['Sattari engine bench (web DAW phase 1)', ''];
  lines.push(
    `Scene: ${scene.tracks} tracks, ${scene.effects} effects on each, tuner on ${scene.tuners}, drums ${scene.drums ? 'on (the last track)' : 'off'}, tempo changes ${scene.tempoChange ? 'on' : 'off'}, loop ${scene.loop ? 'on' : 'off'}`
  );
  lines.push(
    `Browser: ${device.userAgent}`,
    `Sample rate ${device.sampleRate} Hz, latency hint "${device.latencyHint}", baseLatency ${ms(device.baseLatency * 1000, 1)}, outputLatency ${ms(device.outputLatency * 1000, 1)}`,
    `Page: ${device.visibility}, ${device.focused ? 'has focus' : 'no focus'}, output level ${device.level}${device.tone ? `, 1009 Hz tone at ${device.tone}` : ''}, cross-origin isolated ${device.isolated ? 'yes' : 'no'}, commands by ${device.sharedMemory ? 'shared memory' : 'message port'}`,
    `Engine: latency ${device.engineLatency} samples, memory ${(device.engineBytes / 1048576).toFixed(1)} MB of ${(device.memoryBytes / 1048576).toFixed(0)} MB`
  );
  if (run) {
    const { load, playback, page, worker, mirror } = run;
    lines.push('', `Timed run: ${run.seconds} s, ${load ? load.blocks : 0} blocks timed`);
    if (!run.measured) lines.push('Audio-thread timing was switched off for this run.');
    if (load) {
      if (load.fineClock)
        lines.push(
          `Engine load on the audio thread, every block: p50 ${ms(load.p50Ms)}${share(load.p50Ms, load.budgetMs)}, p95 ${ms(load.p95Ms)}${share(load.p95Ms, load.budgetMs)}, p99 ${ms(load.p99Ms)}, max ${ms(load.maxMs)}${share(load.maxMs, load.budgetMs)}; blocks over budget: ${load.overBudget}`
        );
      else
        lines.push(
          `Engine load on the audio thread: no fine clock (1 ms steps); blocks that read over budget: ${load.overBudget}`
        );
      lines.push(
        `Time between audio callbacks: usual burst every ${load.burstMs ?? '?'} ms, longest wait ${ms(load.longestCallMs, 1)}, waits of 15 ms or more: ${load.longCalls.length}${
          load.longCalls.length
            ? ` (${load.longCalls
                .slice(0, 12)
                .map((c) => `${c.ms.toFixed(0)} ms at ${c.seconds.toFixed(1)} s`)
                .join(', ')}${load.longCalls.length > 12 ? ', ...' : ''})`
            : ''
        }`,
        `Page's dropout count (audio clock against wall clock, on the audio thread): ${load.steps.length} lasting steps, ${load.lostMs.toFixed(1)} ms lost, about ${load.missedBlocks} blocks${load.steps.length ? ` (${load.steps.map((s) => `${s.ms.toFixed(1)} ms at ${s.index} s`).join(', ')})` : ''}`
      );
    }
    if (worker && !worker.error)
      lines.push(
        `Engine load in a worker (same file, same scene, ${worker.audioSeconds.toFixed(0)} s of audio in ${worker.seconds.toFixed(2)} s, averages of 40 blocks): p50 ${ms(worker.blockMs?.p50)}${share(worker.blockMs?.p50, run.budgetMs)}, p95 ${ms(worker.blockMs?.p95)}${share(worker.blockMs?.p95, run.budgetMs)}, max ${ms(worker.blockMs?.max)}${share(worker.blockMs?.max, run.budgetMs)}`
      );
    lines.push(
      playback
        ? `Chrome's dropout count (playbackStats): ${playback.underrunEvents} events, ${(playback.underrunSeconds * 1000).toFixed(1)} ms; its latency figures: average ${ms(playback.averageLatency * 1000, 1)}, lowest ${ms(playback.minimumLatency * 1000, 1)}, highest ${ms(playback.maximumLatency * 1000, 1)}`
        : "Chrome's dropout count: this browser has no playbackStats"
    );
    if (page)
      lines.push(
        `Output clock seen from the page (getOutputTimestamp, ${page.series.length} readings): ${page.steps.length} lasting steps, ${page.lostMs.toFixed(1)} ms${page.steps.length ? ` (${page.steps.map((s) => s.ms.toFixed(1)).join(', ')} ms)` : ''}`
      );
    lines.push(
      `Engine counters: dropped clip blocks ${mirror.droppedBlocks}, dropped frames ${mirror.droppedFrames}, late commands ${mirror.lateCommands}, queue full ${mirror.queueFull}, inserts refused ${mirror.fxRefused}, loop wraps ${mirror.loopWraps}, drum hits ${mirror.drumHits}, lowest limiter gain seen ${mirror.limiterLow.toFixed(3)}`
    );
  }
  if (compare)
    lines.push(
      '',
      compare.error
        ? `Offline against live: failed (${compare.error})`
        : `Offline against live: ${compare.seconds} s (${compare.frames} frames, both sides). Largest difference ${compare.largest === 0 ? '0 (identical)' : compare.largest.toExponential(2)}, samples that differ: ${compare.different}. Peak of the live recording ${compare.peak.toFixed(3)}. Late commands in the live run: ${compare.lateCommands}. The offline render took ${compare.renderSeconds.toFixed(2)} s (${(compare.seconds / compare.renderSeconds).toFixed(0)} times real time).`
    );
  return lines.join('\n');
}
