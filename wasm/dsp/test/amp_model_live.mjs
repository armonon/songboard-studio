// Changing a player's amp model while the mix plays: how many blocks are missed.
//
//   node wasm/dsp/test/amp_model_live.mjs file.nam [file.nam ...]
//
// The mix worklet (src/studio-next/mix/mix.worklet.js) is run here as a browser's audio thread
// runs it: one call per block of 128 frames, with its messages handled between two calls. The
// time of each call, with the messages before it, is measured. A call that takes as long as a
// block or longer is late with its sound: it "misses" one block for each whole block's time it
// took. One second of a guitar track with a model plays, the model is changed, two more
// seconds play, then Stop.
//
// Two ways of changing are measured for each file:
//   as built   what the mix does (mixCore.js): while sound runs, a model is built only when
//              the page measured its build at under a quarter of a block, and without its
//              warm-up; any other waits for the stop.
//   at once    what must not happen: the model built, with its warm-up, on the audio thread
//              while sound runs. It is here to show that the measure sees a late block.
//
// Each run is made five times and every call's quickest time is kept, so another program
// taking the processor for a moment is not counted as a late block, while a build, which is
// there every time, is. This is Node's WebAssembly, not a browser's audio thread. Model files
// are test input by path and are not in the repository; the guitar is generated; nothing was
// listened to.
import { readFileSync } from 'node:fs';
import { loadavg } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { instantiateFx } from '../../../src/studio-next/fx/fxModule.js';
import { buildTime, checkModel, readModelText } from '../../../src/studio-next/guitar/modelFile.js';
import { BLOCK } from '../../../src/studio-next/mix/mixCore.js';

const here = dirname(fileURLToPath(import.meta.url));
const bytes = readFileSync(join(here, '../../../src/studio-next/fx/sattari-fx-models.wasm'));
const RATE = 48000;
const BLOCK_MS = (BLOCK * 1000) / RATE;
const RUNS = 5;
const BEFORE = Math.round(RATE / BLOCK); // blocks before the change: one second
const AFTER = 2 * BEFORE;

let Processor;
globalThis.sampleRate = RATE;
globalThis.AudioWorkletProcessor = class {
  constructor() {
    this.port = { postMessage() {}, onmessage: null };
  }
};
globalThis.registerProcessor = (_, made) => {
  Processor = made;
};
await import('../../../src/studio-next/mix/mix.worklet.js');

// Plucked strings (noise in a delay line, averaged as it goes round), generated.
function guitar(frames) {
  const out = new Float32Array(frames);
  let seed = 11;
  const rand = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const notes = [82.41, 110, 146.83, 196, 246.94, 329.63, 164.81, 220];
  for (let k = 0; k * 0.4 * RATE < frames; k += 1) {
    const period = Math.round(RATE / notes[(k * 3) % 8]);
    const line = Float32Array.from({ length: period }, () => 0.5 * (rand() * 2 - 1));
    for (let i = Math.round(k * 0.4 * RATE), n = 0; i < frames && n < RATE * 2; i += 1, n += 1) {
      const at = n % period;
      const next = 0.498 * (line[at] + line[(at + 1) % period]);
      out[i] += 0.5 * line[at];
      line[at] = next;
    }
  }
  return out;
}

const frames = RATE * 4;
const sources = { g: { l: guitar(frames), r: guitar(frames) } };
// One guitar track whose amp is the model `id`, as mix/plan.js writes it (input 0 dB,
// output 0 dB, even level on).
const plan = (id) => ({
  bpm: 120,
  masterDb: 0,
  finish: null,
  tracks: [
    {
      id: 'g',
      levelDb: 0,
      pan: 0,
      audible: true,
      racks: [{ key: 'a:amp', bypass: false, type: 22, params: { 0: 0, 1: 0, 2: 1 }, model: id }],
    },
  ],
});
// The page's rule (guitar/modelStore.js, quickEnough): under a quarter of a block.
const quickEnough = (buildMs) => buildMs <= 0.25 * BLOCK_MS;

/** One run. Returns each call's time in ms, the Stop's time, and whether the change waited. */
function run(model, atOnce) {
  const made = new Processor({ processorOptions: { bytes } });
  const tell = (data) => made.port.onmessage({ data });
  const out = [[new Float32Array(BLOCK), new Float32Array(BLOCK)]];
  tell({ type: 'models', models: { A: model, B: model } });
  tell({ type: 'sources', sources });
  tell({ type: 'plan', plan: plan('A') });
  tell({ type: 'play', frame: 0 });
  const times = [];
  let held = false;
  for (let block = 0; block < BEFORE + AFTER; block += 1) {
    const from = performance.now();
    if (block === BEFORE) {
      // "At once": the core is told nothing plays, so it builds the model whole, here.
      if (atOnce) made.core.live = false;
      tell({ type: 'plan', plan: plan('B') });
      made.core.live = true;
      held = made.core.held;
    }
    made.process([], out);
    times.push(performance.now() - from);
  }
  const from = performance.now();
  tell({ type: 'stop' });
  const stop = performance.now() - from;
  tell({ type: 'close' });
  return { times, stop, held };
}

function measure(model, atOnce) {
  let best = null;
  let stop = Infinity;
  let held = false;
  for (let i = 0; i < RUNS; i += 1) {
    const one = run(model, atOnce);
    best = best ? best.map((t, at) => Math.min(t, one.times[at])) : one.times;
    stop = Math.min(stop, one.stop);
    held = one.held;
  }
  const missed = best.reduce((sum, t) => sum + Math.floor(t / BLOCK_MS), 0);
  return { missed, worst: Math.max(...best), atChange: best[BEFORE], stop, held };
}

const files = process.argv.slice(2);
if (!files.length) {
  console.log('Give model files by path.');
  process.exit(2);
}
const load = () => loadavg()[0].toFixed(1);
console.log(
  `Changing an amp model while the mix plays. ${RATE} Hz, blocks of ${BLOCK} (${BLOCK_MS.toFixed(3)} ms each), ` +
    `${BEFORE + AFTER} blocks a run, quickest of ${RUNS} runs for each block. Load average ${load()} at the start.`
);
console.log(
  'file | build, ms (away from the audio thread) | as built: change | missed blocks | slowest block, ms | Stop, ms || at once: missed blocks | block with the change, ms'
);
const copy = instantiateFx(new WebAssembly.Module(bytes));
let failed = 0;
let seen = 0;
for (const path of files) {
  const read = readModelText(readFileSync(path, 'utf8'));
  checkModel(copy, read, RATE);
  const buildMs = buildTime(copy, read, RATE);
  const model = { head: read.head, weights: read.weights, quick: quickEnough(buildMs) };
  const built = measure(model, false);
  const once = measure({ ...model, quick: true }, true);
  if (built.missed > 0) failed += 1;
  seen += once.missed;
  console.log(
    [
      basename(path),
      buildMs.toFixed(3),
      built.held ? 'waits for the stop' : 'while playing',
      built.missed,
      built.worst.toFixed(3),
      built.stop.toFixed(1),
      `| ${once.missed}`,
      once.atChange.toFixed(1),
    ].join(' | ')
  );
}
console.log(`Load average ${load()} at the end.`);
if (!seen) {
  console.log('FAIL: building at once missed no block, so this measure would not see one.');
  process.exit(1);
}
console.log(
  failed
    ? `FAIL: ${failed} files missed a block as built`
    : `PASS: no block missed as built, ${files.length} files; building at once missed ${seen} blocks in all`
);
process.exit(failed ? 1 : 0);
