/* global console, process, window, document, performance, requestAnimationFrame, setTimeout, PerformanceObserver -- a command-line tool; some functions run in the page */
/* eslint-disable no-console */
// What the timeline costs on 30 tracks of an hour, in headless Chrome:
// building peaks, frames while scrolling and zooming, long tasks while playing,
// time for an edit, memory. Writes JSON beside what it prints.
//   node src/studio-next/timeline/bench/measure.mjs [out.json]
import fs from 'node:fs';
import os from 'node:os';
import { start } from './serve.mjs';

const bench = await start();
const context = await bench.browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
const cdp = await context.newCDPSession(page);
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.addInitScript(() => {
  window.longTasks = [];
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) window.longTasks.push(entry.duration);
  }).observe({ type: 'longtask', buffered: true });
});

const load = () => os.loadavg()[0].toFixed(1);
const result = {
  machine: `${os.cpus()[0].model}, ${os.cpus().length} cores, ${Math.round(os.totalmem() / 2 ** 30)} GB`,
  browser: `headless Chrome ${bench.browser.version()}, 1440x900`,
  material: '30 tracks of 60 minutes, generated sound (not music), blocks of 4 to 32 bars',
  loadAtStart: load(),
};
const ready = () =>
  page.waitForFunction(() => window.bench?.api.current?.stats().peaks?.waiting === 0, null, {
    timeout: 600000,
    polling: 100,
  });
const percentile = (list, p) => {
  const sorted = [...list].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : 0;
};
const spread = (list) => ({
  p50: +percentile(list, 0.5).toFixed(2),
  p95: +percentile(list, 0.95).toFixed(2),
  worst: +percentile(list, 1).toFixed(2),
});
const memory = async () => {
  await cdp.send('HeapProfiler.collectGarbage');
  const heap = await cdp.send('Runtime.getHeapUsage');
  const own = await page.evaluate(() => {
    const canvas = document.querySelector('.sbt-canvas');
    return {
      peaks: window.bench.api.current.stats().peaks.bytes,
      canvas: canvas.width * canvas.height * 4,
      elements: document.getElementsByTagName('*').length,
    };
  });
  const mb = (n) => +(n / 2 ** 20).toFixed(1);
  return {
    jsHeapMB: mb(heap.usedSize),
    arrayBuffersMB: mb(heap.backingStorageSize ?? 0),
    peaksMB: mb(own.peaks),
    canvasMB: mb(own.canvas),
    domElements: own.elements,
  };
};

const url = `${bench.url}?scene=long&tracks=30&minutes=60`;
let began = Date.now();
await page.goto(url);
await page.waitForSelector('.sbt-canvas');
result.firstDrawMs = Date.now() - began;
await ready();
// Only the rows on screen have asked so far: visit every row.
const visitAll = async () => {
  for (let y = 0; y <= 30 * 60; y += 500) {
    await page.evaluate((top) => window.bench.api.current.setView({ scrollY: top }), y);
    await page.waitForTimeout(60);
    await ready();
  }
  await page.evaluate(() => window.bench.api.current.setView({ scrollY: 0 }));
};
await visitAll();
result.peaksColdMs = Date.now() - began;
result.memoryAfterPeaks = await memory();
result.loadTasks = spread(await page.evaluate(() => window.longTasks));

await page.reload();
await page.waitForSelector('.sbt-canvas');
began = Date.now();
await visitAll();
result.peaksFromStoreMs = Date.now() - began;

// One change of view per frame, as a finger or wheel would give.
const run = (kind, pxPerBeat, frames = 240) =>
  page.evaluate(
    ({ kind: how, pxPerBeat: zoom, frames: count }) =>
      new Promise((done) => {
        const api = window.bench.api.current;
        const { width } = api.size();
        const whole = width / 7200;
        const samples = 8 * 48000 * 0.5;
        const level = zoom === 'song' ? whole : zoom === 'samples' ? samples : zoom;
        api.setView({ pxPerBeat: level, scrollBeat: 3000, scrollY: 0 });
        const gaps = [];
        const draws = [];
        let last;
        let i = 0;
        window.longTasks.length = 0;
        const tick = (now) => {
          if (last !== undefined) {
            gaps.push(now - last);
            draws.push(api.stats().lastMs);
          }
          last = now;
          if (i >= count) {
            done({ gaps, draws, longTasks: [...window.longTasks] });
            return;
          }
          const view = api.getView();
          const t = i / count;
          if (how === 'across') api.setView({ scrollBeat: view.scrollBeat + 40 / view.pxPerBeat });
          if (how === 'down') api.setView({ scrollY: (t < 0.5 ? t : 1 - t) * 2 * 1300 });
          if (how === 'zoom') {
            const depth = t < 0.5 ? t * 2 : (1 - t) * 2;
            api.setView({ pxPerBeat: whole * (samples / whole) ** depth, scrollBeat: 3000 });
          }
          i += 1;
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
    { kind, pxPerBeat, frames }
  );

result.frames = {};
for (const [name, kind, zoom] of [
  ['scroll along, whole hour', 'across', 'song'],
  ['scroll along, 16 bars', 'across', 17],
  ['scroll along, 2 bars', 'across', 138],
  ['scroll along, single samples', 'across', 'samples'],
  ['scroll down, 16 bars', 'down', 17],
  ['scroll down, whole hour', 'down', 'song'],
  ['zoom hour to samples and back', 'zoom', 17],
]) {
  const got = await run(kind, zoom);
  result.frames[name] = {
    frameMs: spread(got.gaps),
    drawMs: spread(got.draws),
    over20ms: got.gaps.filter((g) => g > 20).length,
    longTasks: got.longTasks.length,
    load: load(),
  };
  console.log(name, JSON.stringify(result.frames[name]));
}

// The playhead running: nothing to do with sound, the page only draws.
result.playing = {};
for (const [name, zoom] of [
  ['16 bars', 17],
  ['2 bars', 138],
]) {
  await page.goto(`${url}&play=1`);
  await page.waitForSelector('.sbt-canvas');
  await ready();
  await page.evaluate((z) => window.bench.api.current.setView({ pxPerBeat: z }), zoom);
  await page.waitForTimeout(500);
  const got = await page.evaluate(
    () =>
      new Promise((done) => {
        window.longTasks.length = 0;
        const gaps = [];
        const before = window.bench.api.current.stats().draws;
        let last;
        const until = performance.now() + 20000;
        const tick = (now) => {
          if (last !== undefined) gaps.push(now - last);
          last = now;
          if (now < until) requestAnimationFrame(tick);
          else {
            done({
              gaps,
              longTasks: [...window.longTasks],
              redraws: window.bench.api.current.stats().draws - before,
            });
          }
        };
        requestAnimationFrame(tick);
      })
  );
  result.playing[name] = {
    seconds: 20,
    frameMs: spread(got.gaps),
    redraws: got.redraws,
    longTasks: got.longTasks.length,
    longestTaskMs: Math.round(Math.max(0, ...got.longTasks)),
    load: load(),
  };
  console.log('playing', name, JSON.stringify(result.playing[name]));
}

// An edit goes through React: the key press to the frame after it.
await page.goto(url);
await page.waitForSelector('.sbt-canvas');
await ready();
result.blocks = await page.evaluate(() =>
  window.bench.project().tracks.reduce((n, t) => n + t.blocks.length, 0)
);
const edits = await page.evaluate(async () => {
  const times = [];
  const button = document.querySelector('[data-block]');
  button.focus();
  for (let i = 0; i < 20; i += 1) {
    const began = performance.now();
    button.dispatchEvent(
      new window.KeyboardEvent('keydown', { key: ']', bubbles: true, cancelable: true })
    );
    await new Promise((done) => requestAnimationFrame(() => setTimeout(done, 0)));
    times.push(performance.now() - began);
  }
  return times;
});
result.editMs = spread(edits);
result.memoryAtEnd = await memory();
result.loadAtEnd = load();
result.errors = errors;
await bench.close();
const text = JSON.stringify(result, null, 2);
console.log(text);
if (process.argv[2]) fs.writeFileSync(process.argv[2], `${text}\n`);
process.exit(errors.length ? 1 : 0);
