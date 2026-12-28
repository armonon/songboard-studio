// The amp-model effect, native against WebAssembly, and what a block costs in WebAssembly for
// each model size. Needs both builds:
//   bash wasm/dsp/test/amp_model_build_native.sh            (leaves build/fx/model/amp_model_check)
//   source ~/emsdk/emsdk_env.sh && bash wasm/dsp/test/fx_build_wasm.sh
//   node wasm/dsp/test/amp_model_compare.mjs [file.nam ...]
// Networks of the four usual shapes are made here with random weights (right cost, no sound
// worth the name); model files given by path are test input and are not in the repository.
// The input is generated plucked strings. Nothing was listened to. Timing means something only
// on a quiet machine: the load average is printed with it.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, loadavg, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { instantiateFx } from '../../../src/studio-next/fx/fxModule.js';
import { checkModel, readModelText } from '../../../src/studio-next/guitar/modelFile.js';

const here = dirname(fileURLToPath(import.meta.url));
const native = join(here, '..', 'build', 'fx', 'model', 'amp_model_check');
// The module the studio ships, not a copy left in a build folder, which may be old.
const wasmFile = join(here, '..', '..', '..', 'src', 'studio-next', 'fx', 'sattari-fx-models.wasm');
const RATE = 48000;
const BLOCK = 128;
const MODEL = 22;
const PASS_DB = -100;

function random(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

// Plucked strings (noise in a delay line, averaged as it goes round), generated.
function guitar(seconds) {
  const out = new Float32Array(Math.round(seconds * RATE));
  const rand = random(11);
  const notes = [82.41, 110, 146.83, 196, 246.94, 329.63, 164.81, 220];
  for (let k = 0; k * 0.4 < seconds; k += 1) {
    const period = Math.round(RATE / notes[(k * 3) % 8]);
    const line = Float32Array.from({ length: period }, () => 0.5 * (rand() * 2 - 1));
    for (
      let i = Math.round(k * 0.4 * RATE), n = 0;
      i < out.length && n < RATE * 2;
      i += 1, n += 1
    ) {
      const at = n % period;
      const next = 0.498 * (line[at] + line[(at + 1) % period]);
      out[i] += 0.5 * line[at];
      line[at] = next;
    }
  }
  return out;
}

const ten = [1, 2, 4, 8, 16, 32, 64, 128, 256, 512];
const seven = [1, 2, 4, 8, 16, 32, 64];
const thirteen = [128, 256, 512, 1, 2, 4, 8, 16, 32, 64, 128, 256, 512];
// Standard is the shape of the code's own example. The others are as recalled, not checked.
const SHAPES = [
  { name: 'standard (16 and 8 channels)', channels: [16, 8], head: [8, 1], dilations: [ten, ten] },
  { name: 'lite (12 and 6)', channels: [12, 6], head: [6, 1], dilations: [seven, thirteen] },
  { name: 'feather (8 and 4)', channels: [8, 4], head: [4, 1], dilations: [seven, thirteen] },
  { name: 'nano (4 and 2)', channels: [4, 2], head: [2, 1], dilations: [seven, thirteen] },
];

function shapeParts(shape) {
  let count = 1;
  const layers = shape.channels.map((ch, a) => {
    const input = a === 0 ? 1 : shape.channels[0];
    count += input * ch + shape.dilations[a].length * (ch * ch * 3 + ch + ch + ch * ch + ch);
    count += ch * shape.head[a] + (a === 1 ? shape.head[a] : 0);
    return {
      input_size: input,
      condition_size: 1,
      head_size: shape.head[a],
      channels: ch,
      kernel_size: 3,
      dilations: shape.dilations[a],
      activation: 'Tanh',
      gated: false,
      head_bias: a === 1,
    };
  });
  const rand = random(7);
  const weights = Float32Array.from({ length: count }, () => 0.5 * rand() - 0.25);
  weights[count - 1] = 0.02;
  const head = JSON.stringify({
    version: '0.5.0',
    architecture: 'WaveNet',
    sample_rate: RATE,
    config: { layers, head: null, head_scale: 0.02 },
    weights: [],
  });
  return { head, weights };
}

const wasmBytes = readFileSync(wasmFile);
const module = new WebAssembly.Module(wasmBytes);

function inWasm(parts, input) {
  const x = instantiateFx(module);
  const put = (bytes) => {
    const at = x.malloc(bytes.length + 8);
    new Uint8Array(x.memory.buffer).set(bytes, at);
    return at;
  };
  const text = new TextEncoder().encode(parts.head);
  const headAt = put(text);
  const weightsAt = put(
    new Uint8Array(parts.weights.buffer, parts.weights.byteOffset, parts.weights.byteLength)
  );
  const messageAt = x.malloc(320);
  const build = (prewarm) =>
    x.sat_model_build(
      headAt,
      text.length,
      weightsAt,
      parts.weights.length,
      RATE,
      prewarm,
      messageAt,
      320
    );
  // What is left for the audio side: a build without warm-up. Fastest of 5.
  let buildMs = Infinity;
  for (let i = 0; i < 5; i += 1) {
    const t0 = performance.now();
    const cold = build(0);
    buildMs = Math.min(buildMs, performance.now() - t0);
    if (!cold) throw new Error('The WebAssembly build refused a model the check accepted.');
    x.sat_model_free(cold);
  }
  const t1 = performance.now();
  const model = build(1);
  const warmBuildMs = performance.now() - t1;
  const fx = x.sat_rack_create(MODEL);
  x.sat_rack_set_param(fx, 2, 0);
  x.sat_rack_prepare(fx, RATE, 4096);
  x.sat_rack_set_model(fx, model);
  const inAt = x.malloc(BLOCK * 4);
  const outL = x.malloc(BLOCK * 4);
  const outR = x.malloc(BLOCK * 4);
  const out = new Float32Array(input.length);
  const micros = [];
  for (let at = 0; at < input.length; at += BLOCK) {
    const n = Math.min(BLOCK, input.length - at);
    new Float32Array(x.memory.buffer, inAt, n).set(input.subarray(at, at + n));
    const t0 = performance.now();
    x.sat_rack_process(fx, inAt, inAt, outL, outR, n);
    micros.push((performance.now() - t0) * 1000);
    out.set(new Float32Array(x.memory.buffer, outL, n), at);
  }
  micros.sort((a, b) => a - b);
  const q = (p) => micros[Math.min(micros.length - 1, Math.floor(p * micros.length))];
  return { out, p50: q(0.5), p99: q(0.99), max: micros[micros.length - 1], buildMs, warmBuildMs };
}

const folder = mkdtempSync(join(tmpdir(), 'amp-model-'));
function inNative(parts, input) {
  const paths = ['head.json', 'weights.f32', 'in.f32', 'out.f32'].map((name) => join(folder, name));
  writeFileSync(paths[0], parts.head);
  writeFileSync(
    paths[1],
    Buffer.from(parts.weights.buffer, parts.weights.byteOffset, parts.weights.byteLength)
  );
  writeFileSync(paths[2], Buffer.from(input.buffer));
  execFileSync(native, ['render', ...paths, String(BLOCK)]);
  const raw = readFileSync(paths[3]);
  return new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
}

const cases = SHAPES.map((shape) => ({
  name: `random weights, ${shape.name}`,
  parts: shapeParts(shape),
}));
for (const path of process.argv.slice(2)) {
  const parts = readModelText(readFileSync(path, 'utf8'));
  cases.push({ name: `${basename(path)} (${parts.about.kind}, ${parts.about.size})`, parts });
}

const input = guitar(6);
const before = loadavg();
const f = (x) => x.toFixed(1);
const blockMicros = (1e6 * BLOCK) / RATE;
let failed = 0;
console.log(`sattari-fx-models.wasm: ${wasmBytes.length} bytes`);
console.log(
  '| Model | Weights | Needs behind it | wasm - native, dB | wasm block µs: p50 / p99 / max | Share of a block: p50 / p99 | Build without warm-up, ms | With warm-up, ms | |'
);
console.log('|---|---|---|---|---|---|---|---|---|');
try {
  for (const { name, parts } of cases) {
    let facts;
    try {
      facts = checkModel(instantiateFx(module), parts, RATE);
    } catch (error) {
      console.log(`| ${name} | ${parts.weights.length} | | | | | | | refused: ${error.message} |`);
      continue;
    }
    const wasm = inWasm(parts, input);
    const reference = inNative(parts, input);
    let difference = 0;
    let level = 0;
    for (let i = 0; i < reference.length; i += 1) {
      difference += (wasm.out[i] - reference[i]) ** 2;
      level += reference[i] ** 2;
    }
    const db = difference === 0 ? -Infinity : 10 * Math.log10(difference / Math.max(level, 1e-30));
    const ok = db <= PASS_DB && level > 0;
    if (!ok) failed += 1;
    console.log(
      `| ${name} | ${parts.weights.length} | ${facts.warmSamples} samples (${facts.warmMs} ms) | ${
        db === -Infinity ? 'identical' : f(db)
      } | ${f(wasm.p50)} / ${f(wasm.p99)} / ${f(wasm.max)} | ${f((100 * wasm.p50) / blockMicros)}% / ${f(
        (100 * wasm.p99) / blockMicros
      )}% | ${wasm.buildMs.toFixed(2)} | ${wasm.warmBuildMs.toFixed(1)} | ${ok ? 'ok' : 'FAIL'} |`
    );
  }
} finally {
  rmSync(folder, { recursive: true, force: true });
}
console.log(
  `Machine: ${cpus()[0].model}, ${cpus().length} cores. Load average (1, 5, 15 min) before: ${before.map(f).join(', ')}; after: ${loadavg()
    .map(f)
    .join(', ')}. A block of ${BLOCK} frames lasts ${f(blockMicros)} µs at ${RATE} Hz.`
);
console.log(
  failed
    ? `FAIL: ${failed} of ${cases.length}`
    : `PASS: ${cases.length} models at ${PASS_DB} dB or better`
);
process.exit(failed ? 1 : 0);
