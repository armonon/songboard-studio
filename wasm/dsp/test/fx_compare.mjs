// Native against WebAssembly for every effect: the same input, settings and changes through
// both builds in blocks of 128 (split where a change falls), the difference in dB, and the
// time per 128-frame block in each. Material is generated; none of it is real music.
//
//   wasm/dsp/test/fx_build_native.sh build && wasm/dsp/test/fx_build_wasm.sh
//   node wasm/dsp/test/fx_compare.mjs
//
// Pass mark: every case at or below PASS_DB (RMS of wasm - native against RMS of native).
// Block times: the fastest of 3 passes for each block, so they show the work, not the machine's
// interruptions. WebAssembly runs in Node (the same V8 as Chrome), not on an audio thread.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, loadavg, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const PASS_DB = -100;
const here = dirname(fileURLToPath(import.meta.url));
const render = join(here, '..', 'build', 'fx', 'fx_render');
// The module the studio ships, not a copy left in a build folder, which may be old.
const wasmPath = join(here, '..', '..', '..', 'src', 'studio-next', 'fx', 'sattari-fx.wasm');

const module = await WebAssembly.compile(readFileSync(wasmPath));
const imports = {};
for (const { module: from, name } of WebAssembly.Module.imports(module)) {
  imports[from] ??= {};
  imports[from][name] = () => 0;
}
const { exports: fx } = await WebAssembly.instantiate(module, imports);
fx._initialize?.();

const bytes = () => new Uint8Array(fx.memory.buffer);
let end = fx.sat_rack_catalog_json();
const start = end;
while (bytes()[end]) end += 1;
const catalog = JSON.parse(new TextDecoder().decode(bytes().slice(start, end)));

/** A sung-like tone, thumps, noise bursts; the two sides differ. */
function mixture(rate, seconds, soundFor = seconds) {
  const n = Math.round(rate * seconds);
  const l = new Float32Array(n);
  const r = new Float32Array(n);
  let seed = 7;
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 31 - 1;
  };
  let phase = 0;
  for (let i = 0; i < n && i < soundFor * rate; i += 1) {
    const t = i / rate;
    const note = t % 2 < 1.4 ? 220 * (t % 4 < 2 ? 1 : 1.5) : 0;
    phase += (2 * Math.PI * note * (1 + 0.004 * Math.sin(2 * Math.PI * 5.5 * t))) / rate;
    let voice = 0;
    if (note) for (let h = 1; h <= 8; h += 1) voice += Math.sin(phase * h) / h;
    const beat = t % 0.5;
    const kick = 0.5 * Math.exp(-beat * 18) * Math.sin(2 * Math.PI * 55 * beat);
    const hat = (t + 0.25) % 0.5 < 0.03 ? 0.2 : 0.002;
    l[i] = 0.16 * voice + kick + hat * rand();
    r[i] = 0.13 * voice + kick + hat * rand();
  }
  return { l, r };
}

const BUSY = {
  eq: 'hpf=90,lpf=12000,lowShelfGain=4,g1=-6,g2=5,d2=0.8,g3=-4,highShelfGain=3',
  compressor: 'threshold=-30,ratio=6,autoGain=1,keyHpf=120',
  gate: 'threshold=-25,range=40,keyHpf=100,keyLpf=6000',
  deesser: 'threshold=-40,range=14',
  echo: 'feedback=0.6,pingPong=1,diffusion=0.5,duck=0.5,mix=0.5',
  reverb: 'decay=2.5,mix=0.4,modulation=0.7',
  saturation: 'drive=18,bias=0.3,tone=0.4,mix=0.8',
  width: 'width=1.5,widthLow=0.5,lowMono=1,haas=0.4,spread=0.5',
  transient: 'attack=0.7,sustain=-0.4',
  limiter: 'gain=12',
  loudness: '',
  chorus: 'depth=4,mix=0.6',
  doubler: 'drift=0.8,detune=18',
  autopitch: 'key=9,scale=1,speed=20',
};

const pairs = (type, text) =>
  text
    ? text.split(',').map((one) => {
        const [id, value] = one.split('=');
        const index = type.params.findIndex((p) => p.id === id);
        if (index < 0) throw new Error(`${type.id}: no parameter ${id}`);
        return [index, Number(value)];
      })
    : [];

/** Every control moved once, plus two bypass switches, at fixed frames. */
function changes(type, settings, total) {
  const events = [[0, 't', 97]];
  for (const [id, value] of pairs(type, settings)) events.push([0, 'p', id, value]);
  let frame = 4001;
  for (let k = 0; frame < total; k += 1, frame += 3511) {
    if (type.params.length) {
      const i = k % type.params.length;
      const p = type.params[i];
      events.push([
        frame,
        'p',
        i,
        k % (2 * type.params.length) < type.params.length ? p.min + 0.8 * (p.max - p.min) : p.def,
      ]);
    }
    if (k % 7 === 3) events.push([frame, 'b', 1]);
    if (k % 7 === 4) events.push([frame, 'b', 0]);
  }
  return events;
}

const steady = (type, settings) => [
  [0, 't', 97],
  ...pairs(type, settings).map(([id, v]) => [0, 'p', id, v]),
];

const work = mkdtempSync(join(tmpdir(), 'fx-compare-'));
const ptr = [0, 1, 2, 3].map(() => fx.malloc(128 * 4));
const rows = [];

function runWasm(type, rate, events, input) {
  const total = input.l.length;
  const out = new Float32Array(total * 2);
  const micros = [];
  for (let pass = 0; pass < 3; pass += 1) {
    const handle = fx.sat_rack_create(type.type);
    let next = 0;
    const apply = (at) => {
      for (; next < events.length && events[next][0] <= at; next += 1) {
        const [frame, kind, a, b] = events[next];
        if (kind === 'p') fx.sat_rack_set_param(handle, a, b);
        else if (kind === 'b') fx.sat_rack_set_bypass(handle, a);
        else fx.sat_rack_set_transport(handle, a, (frame * a) / (60 * rate), 1);
      }
    };
    apply(0);
    fx.sat_rack_prepare(handle, rate, 128);
    let block = 0;
    for (let at = 0; at < total; ) {
      apply(at);
      let len = Math.min(128, total - at);
      if (next < events.length) len = Math.min(len, events[next][0] - at);
      const heap = new Float32Array(fx.memory.buffer);
      heap.set(input.l.subarray(at, at + len), ptr[0] >> 2);
      heap.set(input.r.subarray(at, at + len), ptr[1] >> 2);
      const before = performance.now();
      fx.sat_rack_process(handle, ptr[0], ptr[1], ptr[2], ptr[3], len);
      const took = (performance.now() - before) * 1000;
      out.set(heap.subarray(ptr[2] >> 2, (ptr[2] >> 2) + len), at);
      out.set(heap.subarray(ptr[3] >> 2, (ptr[3] >> 2) + len), total + at);
      if (len === 128) {
        micros[block] = pass === 0 ? took : Math.min(micros[block], took);
        block += 1;
      }
      at += len;
    }
    fx.sat_rack_destroy(handle);
  }
  micros.sort((a, b) => a - b);
  const q = (p) => micros[Math.min(micros.length - 1, Math.floor(p * micros.length))];
  return { out, p50: q(0.5), p99: q(0.99), max: micros[micros.length - 1] };
}

function compare(type, name, rate, events, input) {
  const eventsPath = join(work, 'events.txt');
  const inPath = join(work, 'in.f32');
  const outPath = join(work, 'out.f32');
  writeFileSync(eventsPath, events.map((e) => e.join(' ')).join('\n') + '\n');
  const raw = new Float32Array(input.l.length * 2);
  raw.set(input.l);
  raw.set(input.r, input.l.length);
  writeFileSync(inPath, Buffer.from(raw.buffer));
  const native = JSON.parse(
    execFileSync(render, [String(type.type), String(rate), eventsPath, inPath, outPath], {
      encoding: 'utf8',
    })
  );
  const file = readFileSync(outPath);
  const nativeOut = new Float32Array(file.buffer, file.byteOffset, file.byteLength / 4);
  const wasm = runWasm(type, rate, events, input);
  let diff = 0;
  let ref = 0;
  let peak = 0;
  for (let i = 0; i < nativeOut.length; i += 1) {
    const d = wasm.out[i] - nativeOut[i];
    diff += d * d;
    ref += nativeOut[i] * nativeOut[i];
    peak = Math.max(peak, Math.abs(d));
  }
  const db = diff === 0 ? -Infinity : 10 * Math.log10(diff / Math.max(ref, 1e-30));
  rows.push({
    type: type.name,
    name,
    rate,
    db,
    peak,
    silent: ref === 0,
    native,
    wasm,
    budget: (1e6 * 128) / rate,
  });
}

const loadBefore = loadavg();
try {
  for (const rate of [48000, 44100]) {
    const music = mixture(rate, 8);
    const tail = mixture(rate, 10, 1);
    for (const type of catalog) {
      const busy = BUSY[type.id];
      compare(type, 'defaults', rate, steady(type, ''), music);
      compare(type, 'working settings', rate, steady(type, busy), music);
      compare(
        type,
        'every control and bypass moved',
        rate,
        changes(type, busy, music.l.length),
        music
      );
      compare(type, '1 s of sound, 9 s of silence', rate, steady(type, busy), tail);
    }
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

const f = (n) => n.toFixed(2);
console.log(
  `Machine: ${cpus()[0].model}, ${cpus().length} cores. Load average before ${loadBefore.map(f).join(' ')}, after ${loadavg().map(f).join(' ')}. Node ${process.version}.`
);
console.log(
  `Pass mark ${PASS_DB} dB. Block times in µs per 128 frames, fastest of 3 passes; a block lasts 2667 µs at 48 kHz.\n`
);
console.log(
  '| Effect | Case | Rate | wasm - native, dB | Largest sample difference | Native p50 / p99 | wasm p50 / p99 |'
);
console.log('|---|---|---|---|---|---|---|');
let failed = 0;
for (const r of rows) {
  const ok = r.db <= PASS_DB && !r.silent;
  if (!ok) failed += 1;
  console.log(
    `| ${r.type} | ${r.name} | ${r.rate} | ${r.db === -Infinity ? 'identical' : r.db.toFixed(1)}${ok ? '' : ' FAIL'} | ${r.peak.toExponential(1)} ` +
      `| ${f(r.native.p50)} / ${f(r.native.p99)} | ${f(r.wasm.p50)} / ${f(r.wasm.p99)} |`
  );
}
console.log(failed ? `\nFAIL: ${failed} of ${rows.length} cases` : `\nPASS: ${rows.length} cases`);
process.exit(failed ? 1 : 0);
