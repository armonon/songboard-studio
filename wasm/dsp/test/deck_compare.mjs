// The song player: native against WebAssembly, and what a block costs in WebAssembly.
//   node wasm/dsp/test/deck_compare.mjs <folder written by build/native/deck_render>
// Passes when every way of running differs from native by less than -100 dB of full scale.
import { readFileSync } from 'node:fs';
import { loadavg } from 'node:os';
import { fileURLToPath } from 'node:url';

const dir = process.argv[2];
if (!dir) {
  console.error('usage: node deck_compare.mjs <folder>');
  process.exit(2);
}
const PASS_DB = -100;
const f32 = (name) => {
  const b = readFileSync(`${dir}/${name}`);
  return new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4);
};
const wasmPath = fileURLToPath(new URL('../build/wasm/sattari-deck.wasm', import.meta.url));
const module = await WebAssembly.compile(readFileSync(wasmPath));
const wasi = {
  proc_exit: () => {},
  fd_write: () => 0,
  fd_close: () => 0,
  fd_seek: () => 0,
  fd_read: () => 0,
  environ_get: () => 0,
  environ_sizes_get: () => 0,
  clock_time_get: () => 0,
};
const imports = {};
for (const i of WebAssembly.Module.imports(module)) {
  imports[i.module] ??= {};
  imports[i.module][i.name] = wasi[i.name] ?? (() => 0);
}

const SRC = 44100;
const OUT = 48000;
const stems = [0, 1, 2, 3].map((s) => f32(`stem${s}.f32`));
const whole = f32('whole.f32');
const frames = whole.length / 2;
const total = 12 * OUT;
const names = { 0: 'summed, one stretcher', 1: 'one stretcher each' };
const engines = { 0: 'R3 (finer)', 1: 'R2 (faster)', 2: 'R3, short window' };
let failed = 0;
console.log(
  `Song player, native against WebAssembly (Node ${process.version}), generated song, 12 s, load average ${loadavg()[0].toFixed(1)}`
);
console.log(
  '| Stems | Engine | Largest difference | p50 ms | p99 ms | max ms | p99 share of a 128 block |'
);
console.log('|---|---|---|---|---|---|---|');
for (const mode of [0, 1])
  for (const engine of [0, 1, 2]) {
    let best = null;
    let out;
    for (let pass = 0; pass < 3; pass += 1) {
      const { exports: x } = await WebAssembly.instantiate(module, imports);
      x._initialize?.();
      const heap = () => new Float32Array(x.memory.buffer);
      const d = x.sat_deck_create();
      if (!x.sat_deck_prepare(d, OUT, 128, mode, engine)) throw new Error('prepare failed');
      stems.forEach((data, s) =>
        heap().set(data, x.sat_deck_source_alloc(d, s, 2, frames, SRC) >> 2)
      );
      heap().set(whole, x.sat_deck_source_alloc(d, 4, 2, frames, SRC) >> 2);
      const map = x.sat_deck_buffer_create(8);
      new Float64Array(x.memory.buffer, map, 4).set([0, 32, 0.5, 16.5]);
      x.sat_deck_map_set(d, map, map + 16, 2, 120);
      const L = x.sat_deck_buffer_create(128);
      const R = x.sat_deck_buffer_create(128);
      out = new Float32Array(total * 2);
      const ms = [];
      for (let at = 0, block = 0; at < total; at += 128, block += 1) {
        if (block === 0) x.sat_deck_command(d, 1, 0, 0);
        if (block === 375) x.sat_deck_command(d, 7, 0, 0);
        if (block === 750) x.sat_deck_command(d, 5, 2, 0);
        if (block === 1125) x.sat_deck_command(d, 6, 1, 0);
        if (block === 1500) x.sat_deck_command(d, 3, 20, 0);
        if (block === 1875) x.sat_deck_command(d, 6, 1, 1);
        if (block === 2250) x.sat_deck_command(d, 8, 0.5, 0);
        const n = Math.min(128, total - at);
        const t0 = performance.now();
        x.sat_deck_process(d, L, R, n, block < 3000 ? 126 : 118);
        ms.push(performance.now() - t0);
        const h = heap();
        out.set(h.subarray(L >> 2, (L >> 2) + n), at);
        out.set(h.subarray(R >> 2, (R >> 2) + n), total + at);
      }
      if (x.sat_deck_get(d, 7) > 0 && pass === 0) {
        const before = x.sat_deck_get(d, 7);
        // Memory taken at prepare is counted too; what matters is that it does not grow.
        for (let i = 0; i < 200; i += 1) x.sat_deck_process(d, L, R, 128, 126);
        if (x.sat_deck_get(d, 7) !== before) {
          console.log(
            `FAIL  ${names[mode]}, ${engines[engine]}: memory was taken from the system while playing`
          );
          failed += 1;
        }
      }
      best = best ? best.map((v, i) => Math.min(v, ms[i])) : ms;
    }
    const native = f32(`out_${mode}_${engine}.f32`);
    let worst = 0;
    for (let i = 0; i < native.length; i += 1)
      worst = Math.max(worst, Math.abs(native[i] - out[i]));
    const db = worst === 0 ? -Infinity : 20 * Math.log10(worst);
    if (!(db < PASS_DB)) failed += 1;
    const sorted = [...best].sort((a, b) => a - b);
    const q = (p) => sorted[Math.floor((sorted.length - 1) * p)];
    console.log(
      `| ${names[mode]} | ${engines[engine]} | ${worst === 0 ? 'identical' : `${db.toFixed(1)} dB`} | ${q(0.5).toFixed(3)} | ${q(0.99).toFixed(3)} | ${q(1).toFixed(3)} | ${((100 * q(0.99)) / (128000 / OUT)).toFixed(1)}% |`
    );
  }
console.log(failed ? `FAIL: ${failed}` : 'PASS');
process.exit(failed ? 1 : 0);
