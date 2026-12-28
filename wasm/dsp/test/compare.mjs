// Native against WebAssembly: the same input and settings through both builds of the C
// interface, in blocks of 128, and the difference in dB. Also times every WebAssembly block
// (in Node, which uses the same V8 engine as Chrome, but not on an audio thread).
//
//   node wasm/dsp/test/compare.mjs [corpus.json]
//
// Without a corpus it uses generated signals only. With the plug-in suite's
// validation/corpus/auto-pitch.json it also runs the real clips listed there; they are read
// where they live and nothing is copied into this repository.
//
// Pass mark: every case at or below PASS_DB, where the figure is the RMS of (wasm - native)
// against the RMS of the native output.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const PASS_DB = -100;
const here = dirname(fileURLToPath(import.meta.url));
const render = join(here, '..', 'build', 'native', 'sat_render');
const wasmPath = join(here, '..', 'build', 'wasm', 'sattari-dsp.wasm');
for (const [path, how] of [
  [render, 'npm run build:dsp:native'],
  [wasmPath, 'npm run build:dsp:wasm'],
]) {
  if (!existsSync(path)) {
    console.error(`Missing ${path}. Build first: ${how}`);
    process.exit(2);
  }
}
const corpusPath = process.argv[2];

/** The module wants three WASI calls for a console it never uses. Give it ones that do nothing. */
async function load() {
  const module = await WebAssembly.compile(readFileSync(wasmPath));
  const imports = {};
  for (const { module: from, name } of WebAssembly.Module.imports(module)) {
    imports[from] ??= {};
    imports[from][name] = () => 0;
  }
  const { exports } = await WebAssembly.instantiate(module, imports);
  exports._initialize?.();
  return exports;
}

function readWav(path) {
  const bytes = readFileSync(path);
  let at = 12;
  let format = null;
  while (at + 8 <= bytes.length) {
    const id = bytes.toString('latin1', at, at + 4);
    const size = bytes.readUInt32LE(at + 4);
    if (id === 'fmt ') {
      format = {
        channels: bytes.readUInt16LE(at + 10),
        sampleRate: bytes.readUInt32LE(at + 12),
        bits: bytes.readUInt16LE(at + 22),
      };
    } else if (id === 'data' && format) {
      const width = format.bits / 8;
      const frames = Math.floor(Math.min(size, bytes.length - at - 8) / (width * format.channels));
      const out = new Float32Array(frames);
      const scale = 1 / 2 ** (format.bits - 1);
      for (let i = 0; i < frames; i += 1) {
        let sum = 0;
        for (let c = 0; c < format.channels; c += 1) {
          sum += bytes.readIntLE(at + 8 + (i * format.channels + c) * width, width);
        }
        out[i] = (sum / format.channels) * scale;
      }
      return { samples: out, sampleRate: format.sampleRate };
    }
    at += 8 + size + (size % 2);
  }
  throw new Error(`not a PCM WAV file: ${path}`);
}

/** A sung-like tone: six harmonics, pitch from `midiAt(seconds)`, level from `levelAt`. */
function voice(sampleRate, seconds, midiAt, levelAt = () => 0.25) {
  const out = new Float32Array(Math.round(sampleRate * seconds));
  let phase = 0;
  for (let i = 0; i < out.length; i += 1) {
    const t = i / sampleRate;
    phase += (2 * Math.PI * 440 * 2 ** ((midiAt(t) - 69) / 12)) / sampleRate;
    let v = 0;
    for (let h = 1; h <= 6; h += 1) v += Math.sin(phase * h) / h;
    out[i] = v * levelAt(t) * Math.min(1, t / 0.02);
  }
  return out;
}

function noise(sampleRate, seconds) {
  const out = new Float32Array(Math.round(sampleRate * seconds));
  let seed = 12345;
  for (let i = 0; i < out.length; i += 1) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    out[i] = (seed / 2 ** 31 - 1) * 0.2;
  }
  return out;
}

const notes = [57, 60, 64, 62, 0, 69, 65, 57, 0, 55, 62, 67, 64, 60];
const generated = (sampleRate) => [
  {
    name: 'held note, 35 cents flat',
    samples: voice(sampleRate, 4, () => 57 - 0.35),
  },
  {
    name: 'line with leaps, gaps and vibrato',
    samples: voice(
      sampleRate,
      notes.length * 0.45,
      (t) => (notes[Math.floor(t / 0.45)] || 60) + 0.2 + 0.15 * Math.sin(2 * Math.PI * 5.5 * t),
      (t) => (notes[Math.floor(t / 0.45)] ? 0.25 : 0)
    ),
  },
  {
    name: 'slow slide over an octave',
    samples: voice(sampleRate, 6, (t) => 50 + 2 * t),
  },
  { name: 'white noise', samples: noise(sampleRate, 3) },
];

const pattern = () => {
  const lines = [];
  for (let s = 0; s < 16; s += 4) lines.push(`${1000 + s} 1`);
  for (let s = 4; s < 16; s += 8) lines.push(`${1000 + 64 + s} 0.9`);
  for (let s = 0; s < 16; s += 2) lines.push(`${1000 + 128 + s} 0.6`);
  for (let s = 6; s < 16; s += 8)
    lines.push(`${1000 + 4 * 64 + s} 0.7`, `${1000 + 5 * 64 + s} 0.7`);
  lines.push('2 0.3', '0 97', '1 1');
  return lines.join('\n');
};

const work = mkdtempSync(join(tmpdir(), 'sat-compare-'));
const dsp = await load();
const heap = () => new Float32Array(dsp.memory.buffer);
const inPtr = dsp.sat_buffer_create(128);
const outPtr = dsp.sat_buffer_create(128);
const rows = [];

function compareCase({ module, name, sampleRate, settings, samples, frames }) {
  const settingsPath = join(work, 'settings.txt');
  const inputPath = join(work, 'in.f32');
  const outputPath = join(work, 'out.f32');
  writeFileSync(settingsPath, settings);
  if (samples)
    writeFileSync(inputPath, Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength));
  const nativeInfo = JSON.parse(
    execFileSync(
      render,
      [module, String(sampleRate), settingsPath, samples ? inputPath : String(frames), outputPath],
      { encoding: 'utf8', env: { ...process.env, SAT_REPEATS: '3' } }
    )
  );
  const raw = readFileSync(outputPath);
  const native = new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);

  const pairs = settings
    .trim()
    .split('\n')
    .map((line) => line.split(' ').map(Number));
  const tuner = module === 'tuner';
  const handle = tuner ? dsp.sat_tuner_create() : dsp.sat_drums_create();
  const set = tuner ? dsp.sat_tuner_set_param : dsp.sat_drums_set_param;
  if (tuner) for (const [id, value] of pairs) set(handle, id, value);
  (tuner ? dsp.sat_tuner_prepare : dsp.sat_drums_prepare)(handle, sampleRate, 128);
  for (const [id, value] of pairs) set(handle, id, value);

  const total = native.length;
  const wasm = new Float32Array(total);
  const micros = new Float64Array(total / 128);
  // Three passes from a reset, keeping each block's fastest time, as the native tool does.
  for (let pass = 0; pass < 3; pass += 1) {
    if (pass > 0 && tuner) dsp.sat_tuner_reset(handle);
    if (pass > 0 && !tuner) {
      set(handle, 1, 0);
      dsp.sat_drums_reset(handle);
      set(handle, 1, 1);
    }
    for (let at = 0, block = 0; at < total; at += 128, block += 1) {
      if (tuner) {
        const view = heap();
        for (let i = 0; i < 128; i += 1)
          view[(inPtr >> 2) + i] = at + i < samples.length ? samples[at + i] : 0;
      }
      const start = performance.now();
      if (tuner) dsp.sat_tuner_process(handle, inPtr, outPtr, 128);
      else dsp.sat_drums_process(handle, outPtr, 128);
      const took = (performance.now() - start) * 1000;
      micros[block] = pass === 0 ? took : Math.min(micros[block], took);
      wasm.set(heap().subarray(outPtr >> 2, (outPtr >> 2) + 128), at);
    }
  }
  (tuner ? dsp.sat_tuner_destroy : dsp.sat_drums_destroy)(handle);

  let diff = 0;
  let ref = 0;
  let peak = 0;
  for (let i = 0; i < total; i += 1) {
    const d = wasm[i] - native[i];
    diff += d * d;
    ref += native[i] * native[i];
    peak = Math.max(peak, Math.abs(d));
  }
  const db = diff === 0 ? -Infinity : 10 * Math.log10(diff / Math.max(ref, 1e-30));
  const sorted = [...micros].sort((a, b) => a - b);
  const at = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
  rows.push({
    module,
    name,
    sampleRate,
    seconds: total / sampleRate,
    db,
    peak,
    silent: ref === 0,
    wasm: { p50: at(0.5), p95: at(0.95), p99: at(0.99), max: sorted[sorted.length - 1] },
    native: nativeInfo.blockMicros,
    budget: (1e6 * 128) / sampleRate,
  });
}

try {
  const inputs = [];
  for (const sampleRate of [48000, 44100]) {
    for (const g of generated(sampleRate)) inputs.push({ ...g, sampleRate });
  }
  if (corpusPath) {
    for (const clip of JSON.parse(readFileSync(corpusPath, 'utf8')).clips) {
      if (existsSync(clip.source_path))
        inputs.push({ name: `clip ${clip.clip_id}`, ...readWav(clip.source_path) });
    }
  }
  for (const input of inputs) {
    for (const [delay, label] of [
      [0, 'Lowest'],
      [1, 'Live'],
    ]) {
      compareCase({
        module: 'tuner',
        name: `${input.name}, ${label}, C major`,
        sampleRate: input.sampleRate,
        settings: `0 0\n1 0\n2 ${delay}\n3 0\n`,
        samples: input.samples,
      });
    }
  }
  for (const sampleRate of [48000, 44100]) {
    compareCase({
      module: 'drums',
      name: 'kick, snare, hats, clap, tom, 97 bpm, swing 0.3',
      sampleRate,
      settings: pattern(),
      frames: sampleRate * 60,
    });
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

const f = (n) => n.toFixed(0);
console.log(`Pass mark: ${PASS_DB} dB or lower. Block times: fastest of 3 passes, in µs.`);
console.log(
  '| Module | Material | Rate | Length | wasm - native, dB | Largest sample difference | Native p50 / p99 / max | wasm p50 / p99 / max | wasm p50 over native | wasm max, share of budget |'
);
console.log('|---|---|---|---|---|---|---|---|---|---|');
let failed = 0;
for (const r of rows) {
  const ok = r.db <= PASS_DB;
  if (!ok) failed += 1;
  console.log(
    `| ${r.module} | ${r.name} | ${r.sampleRate} | ${r.seconds.toFixed(1)} s | ${r.db === -Infinity ? 'identical' : r.db.toFixed(1)}${ok ? '' : ' FAIL'} | ${r.peak.toExponential(1)} ` +
      `| ${f(r.native.p50)} / ${f(r.native.p99)} / ${f(r.native.max)} | ${f(r.wasm.p50)} / ${f(r.wasm.p99)} / ${f(r.wasm.max)} ` +
      `| ${(r.wasm.p50 / r.native.p50).toFixed(2)}x | ${((100 * r.wasm.max) / r.budget).toFixed(1)}% |`
  );
}
console.log(
  failed
    ? `FAIL: ${failed} of ${rows.length} cases above ${PASS_DB} dB`
    : `PASS: ${rows.length} cases`
);
process.exit(failed ? 1 : 0);
