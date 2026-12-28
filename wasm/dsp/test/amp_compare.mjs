// Native against WebAssembly for the guitar amp and cabinet: the same input, settings and
// changes through both builds in blocks of 128, the difference in dB, and the time per block
// of the WebAssembly build. Material is generated (plucked-string notes and chords); none of
// it is a recording of a guitar.
//
//   wasm/dsp/test/amp_build_native.sh build
//   source ~/emsdk/emsdk_env.sh && wasm/dsp/test/amp_build_wasm.sh
//   node wasm/dsp/test/amp_compare.mjs
//
// Pass mark: every case at or below PASS_DB (RMS of wasm - native against RMS of native).
// Block times: the fastest of 3 passes for each block. WebAssembly runs in Node (the same V8
// as Chrome), not on an audio thread.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { loadavg, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const PASS_DB = -100;
const BLOCK = 128;
const here = dirname(fileURLToPath(import.meta.url));
const render = join(here, '..', 'build', 'amp', 'amp_render');
const wasmPath = join(here, '..', 'build', 'amp', 'sattari-amp.wasm');

const module = await WebAssembly.compile(readFileSync(wasmPath));
const imports = {};
for (const { module: from, name } of WebAssembly.Module.imports(module)) {
  imports[from] ??= {};
  imports[from][name] = () => 0;
}
const { exports: amp } = await WebAssembly.instantiate(module, imports);
amp._initialize?.();

const text = (at) => {
  const bytes = new Uint8Array(amp.memory.buffer);
  let end = at;
  while (bytes[end]) end += 1;
  return new TextDecoder().decode(bytes.slice(at, end));
};
const catalog = JSON.parse(text(amp.sat_amp_catalog_json()));
const AMP = 1;
const CAB = 2;
const param = (type, id) => {
  const found = catalog[type - 1].params.findIndex((p) => p.id === id);
  if (found < 0) throw new Error(`No parameter ${id}`);
  return found;
};

/** Plucked strings: noise in a delay line fed back through a two-point average. */
function guitar(rate, seconds, soundFor = seconds, level = 0.25) {
  const out = new Float32Array(Math.round(rate * seconds));
  let seed = 7;
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 31 - 1;
  };
  const notes = [82.41, 110, 146.83, 196, 246.94, 329.63, 440, 659.26];
  const until = Math.round(soundFor * rate);
  for (let at = Math.round(0.05 * rate), k = 0; at < until; k += 1) {
    const voices = 1 + (Math.floor(k / 4) % 3);
    for (let v = 0; v < voices; v += 1) {
      const period = Math.round(rate / notes[(k * 3 + v * 2) % 8]);
      const line = new Float32Array(period);
      let low = 0;
      for (let i = 0; i < period; i += 1) {
        low += 0.45 * (rand() - low);
        line[i] = 2 * low;
      }
      let previous = 0;
      for (let n = at + v * Math.round(0.004 * rate), i = 0; n < until; n += 1) {
        const x = line[i];
        out[n] += (0.5 / voices) * x;
        line[i] = 0.996 * 0.5 * (x + previous);
        previous = x;
        i = i + 1 >= period ? 0 : i + 1;
      }
    }
    at += Math.round((0.22 + 0.2 * (0.5 + 0.5 * rand())) * rate);
  }
  let peak = 1e-9;
  for (const x of out) peak = Math.max(peak, Math.abs(x));
  for (let i = 0; i < out.length; i += 1) out[i] *= level / peak;
  return out;
}

const set = (unit, type, id, value, frame = 0) => ({ kind: 'S', unit, type, id, value, frame });
const sound = (voice, gain, cab) => [
  set(0, AMP, 'voice', voice),
  set(0, AMP, 'gain', gain),
  set(1, CAB, 'type', cab),
];

function moving(rate) {
  const steps = [...sound(0, 4, 0)];
  const every = Math.round(rate * 0.37);
  for (let k = 1; k < 16; k += 1) {
    const frame = k * every + 13 * k;
    steps.push(set(0, AMP, 'gain', (k * 3) % 11, frame));
    steps.push(
      set(0, AMP, ['bass', 'middle', 'treble', 'bright'][k % 4], (k * 7) % 11, frame + 40)
    );
    if (k % 3 === 0) steps.push(set(0, AMP, 'voice', (k / 3) % 4, frame + 90));
    if (k % 4 === 0) steps.push(set(1, CAB, 'type', (k / 4) % 4, frame + 200));
    steps.push(set(1, CAB, 'mic', ((k * 5) % 11) / 10, frame + 300));
    if (k === 6 || k === 7) steps.push({ kind: 'B', unit: 0, value: k === 6 ? 1 : 0, frame });
    if (k === 10 || k === 11) steps.push({ kind: 'B', unit: 1, value: k === 10 ? 1 : 0, frame });
  }
  steps.push(set(1, CAB, 'lowCut', 120, 2 * every));
  steps.push(set(1, CAB, 'highCut', 5000, 3 * every));
  steps.push(set(0, AMP, 'output', -6, 4 * every));
  return steps;
}

const cases = [
  {
    name: 'Clean into Small open',
    rate: 48000,
    seconds: 6,
    units: [AMP, CAB],
    steps: sound(0, 4, 0),
  },
  {
    name: 'Crunch into Two speakers',
    rate: 48000,
    seconds: 6,
    units: [AMP, CAB],
    steps: sound(1, 5, 1),
  },
  {
    name: 'Lead into Big closed',
    rate: 48000,
    seconds: 6,
    units: [AMP, CAB],
    steps: sound(2, 6, 2),
  },
  { name: 'Bass into Bass', rate: 48000, seconds: 6, units: [AMP, CAB], steps: sound(3, 4, 3) },
  {
    name: 'Lead, Gain 10, amp alone',
    rate: 48000,
    seconds: 6,
    units: [AMP],
    steps: sound(2, 10, 0).slice(0, 2),
  },
  {
    name: 'Lead, Gain 10, into Big closed',
    rate: 44100,
    seconds: 6,
    units: [AMP, CAB],
    steps: sound(2, 10, 2),
  },
  {
    name: 'Crunch into Two speakers',
    rate: 44100,
    seconds: 6,
    units: [AMP, CAB],
    steps: sound(1, 5, 1),
  },
  {
    name: 'Every control, amp, cabinet and bypass moved while playing',
    rate: 48000,
    seconds: 6,
    units: [AMP, CAB],
    steps: moving(48000),
  },
  {
    name: 'Every control moved while playing',
    rate: 44100,
    seconds: 6,
    units: [AMP, CAB],
    steps: moving(44100),
  },
  {
    name: 'Lead: 1 s of sound, then 7 s of silence',
    rate: 48000,
    seconds: 8,
    soundFor: 1,
    units: [AMP, CAB],
    steps: sound(2, 8, 2),
  },
  {
    name: 'Cabinet alone, Small open',
    rate: 48000,
    seconds: 4,
    units: [CAB],
    steps: [set(0, CAB, 'type', 0)],
  },
  {
    name: 'Cabinet alone, Bass',
    rate: 44100,
    seconds: 4,
    units: [CAB],
    steps: [set(0, CAB, 'type', 3)],
  },
];
for (const c of cases) {
  c.frames = Math.round(c.rate * c.seconds);
  c.input = guitar(c.rate, c.seconds, c.soundFor ?? c.seconds);
  for (const s of c.steps) if (s.kind === 'S') s.param = param(s.type, s.id);
}

// ---------------------------------------------------------------- native
const folder = mkdtempSync(join(tmpdir(), 'sat-amp-'));
let native;
try {
  const lines = cases.map((c) =>
    [
      c.rate,
      c.frames,
      BLOCK,
      ...c.units.map((u) => `T${u}`),
      ...c.steps.map((s) =>
        s.kind === 'S'
          ? `S${s.unit}:${s.param}:${s.value}@${s.frame}`
          : `B${s.unit}:${s.value}@${s.frame}`
      ),
    ].join(' ')
  );
  writeFileSync(join(folder, 'cases.txt'), `${lines.join('\n')}\n`);
  const all = new Float32Array(cases.reduce((sum, c) => sum + c.frames, 0));
  let at = 0;
  for (const c of cases) {
    all.set(c.input, at);
    at += c.frames;
  }
  writeFileSync(join(folder, 'in.f32'), Buffer.from(all.buffer));
  execFileSync(render, [
    join(folder, 'cases.txt'),
    join(folder, 'in.f32'),
    join(folder, 'out.f32'),
  ]);
  const raw = readFileSync(join(folder, 'out.f32'));
  native = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
} finally {
  rmSync(folder, { recursive: true, force: true });
}

// ---------------------------------------------------------------- WebAssembly
const inAt = amp.malloc(4 * 4096);
const leftAt = amp.malloc(4 * 4096);
const rightAt = amp.malloc(4 * 4096);
const view = () => new Float32Array(amp.memory.buffer);

function run(c, times) {
  const chain = c.units.map((u) => {
    const h = amp.sat_amp_create(u);
    amp.sat_amp_prepare(h, c.rate, 4096);
    return h;
  });
  const out = new Float32Array(c.frames);
  for (let at = 0, b = 0; at < c.frames; at += BLOCK, b += 1) {
    for (const s of c.steps)
      if (s.frame >= at && s.frame < at + BLOCK) {
        if (s.kind === 'S') amp.sat_amp_set_param(chain[s.unit], s.param, s.value);
        else amp.sat_amp_set_bypass(chain[s.unit], s.value);
      }
    const n = Math.min(BLOCK, c.frames - at);
    view().set(c.input.subarray(at, at + n), inAt / 4);
    const t0 = performance.now();
    let from = inAt;
    for (const h of chain) {
      amp.sat_amp_process(h, from, from, leftAt, rightAt, n);
      from = leftAt;
    }
    const took = (performance.now() - t0) * 1000;
    if (times && n === BLOCK) times[b] = Math.min(times[b] ?? Infinity, took);
    out.set(view().subarray(leftAt / 4, leftAt / 4 + n), at);
  }
  for (const h of chain) amp.sat_amp_destroy(h);
  return out;
}

const before = loadavg();
const rows = [];
let failed = 0;
let offset = 0;
for (const c of cases) {
  const times = [];
  let out;
  for (let pass = 0; pass < 3; pass += 1) out = run(c, times);
  const want = native.subarray(offset, offset + c.frames);
  offset += c.frames;
  let diff = 0;
  let power = 0;
  let largest = 0;
  let peak = 0;
  for (let i = 0; i < c.frames; i += 1) {
    const d = out[i] - want[i];
    diff += d * d;
    power += want[i] * want[i];
    largest = Math.max(largest, Math.abs(d));
    peak = Math.max(peak, Math.abs(want[i]));
  }
  const identical = diff === 0;
  const db = identical ? -Infinity : 10 * Math.log10(diff / power);
  const ok = power > 0 && Number.isFinite(peak) && (identical || db <= PASS_DB);
  if (!ok) failed += 1;
  const sorted = times.filter(Number.isFinite).sort((a, b) => a - b);
  const pick = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
  const budget = (BLOCK * 1e6) / c.rate;
  rows.push(
    `| ${c.name} | ${c.rate} | ${identical ? 'identical' : db.toFixed(1)} | ${largest.toExponential(1)} | ${peak.toFixed(3)} | ${pick(0.5).toFixed(1)} / ${pick(0.99).toFixed(1)} / ${sorted.at(-1).toFixed(1)} | ${((100 * pick(0.5)) / budget).toFixed(1)}% / ${((100 * pick(0.99)) / budget).toFixed(1)}% | ${ok ? 'ok' : 'FAIL'} |`
  );
}
const after = loadavg();

console.log('Guitar amp and cabinet: native against WebAssembly');
console.log(`Pass mark: ${PASS_DB} dB or lower. Blocks of ${BLOCK}. Node ${process.version}.`);
console.log(
  '| Case | Rate | wasm - native, dB | Largest sample difference | Peak | wasm block µs: p50 / p99 / max | Share of a block: p50 / p99 | |'
);
console.log('|---|---|---|---|---|---|---|---|');
for (const row of rows) console.log(row);
const avg = (l) => l.map((x) => x.toFixed(1)).join(', ');
console.log(`Machine load average (1, 5, 15 min) before: ${avg(before)}; after: ${avg(after)}`);
console.log(failed ? `FAIL: ${failed} of ${cases.length} cases` : `PASS: ${cases.length} cases`);
process.exit(failed ? 1 : 0);
