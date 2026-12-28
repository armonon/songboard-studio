// The instruments, native against WebAssembly: the same scenes through both builds in blocks
// of 128, and the difference in dB (RMS of the difference against RMS of the native output).
// Also the cost of one block of a full kit plus 16 synth voices in Node's WebAssembly.
//
//   wasm/dsp/test/inst_build.sh build
//   source ~/emsdk/emsdk_env.sh && wasm/dsp/test/inst_build.sh wasm
//   node wasm/dsp/test/inst_compare.mjs
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, loadavg, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import {
  CMD,
  P,
  PAD,
  TYPE,
  command,
} from '../../../src/studio-next/instruments/instrumentProtocol.js';
import {
  createInstrument,
  instantiate,
  render,
  send,
  writeSource,
} from '../../../src/studio-next/instruments/instrumentRuntime.js';
import { scenes, testSample } from '../../../src/studio-next/instruments/instrumentScenes.js';

const PASS_DB = -100;
const here = dirname(fileURLToPath(import.meta.url));
const native = join(here, '..', 'build', 'native', 'inst_render');
const wasmPath = join(here, '..', 'build', 'wasm', 'sattari-inst.wasm');
for (const path of [native, wasmPath]) {
  if (!existsSync(path)) {
    console.error(`Missing ${path}. Build first: wasm/dsp/test/inst_build.sh build, then wasm`);
    process.exit(2);
  }
}
const module = await WebAssembly.compile(readFileSync(wasmPath));
const work = mkdtempSync(join(tmpdir(), 'sat-inst-compare-'));
const db = (v) => (v > 0 ? 20 * Math.log10(v) : -Infinity);
let failed = 0;
const load = loadavg();
console.log(
  `${cpus()[0].model}, Node ${process.version}, load average ${load.map((v) => v.toFixed(1))}`
);

try {
  for (const scene of scenes()) {
    const lines = [`type ${scene.type} rate 48000 frames ${scene.frames}`];
    for (const { slot, rate, data } of scene.sources) {
      const file = join(work, `source${slot}.f32`);
      writeFileSync(file, new Uint8Array(data.buffer));
      lines.push(`source ${slot} ${data.length} ${rate} ${file}`);
    }
    for (const c of scene.commands) lines.push(c.join(' '));
    writeFileSync(join(work, 'scene.txt'), `${lines.join('\n')}\n`);
    execFileSync(native, [join(work, 'scene.txt'), join(work, 'out.f32')]);
    const bytes = readFileSync(join(work, 'out.f32'));
    const wanted = new Float32Array(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length)
    );

    const x = instantiate(module);
    const inst = createInstrument(x, scene.type, 48000);
    for (const { slot, rate, data } of scene.sources) writeSource(x, inst, slot, [data], rate);
    const out = render(x, inst, scene.commands, scene.frames);

    let difference = 0;
    let signal = 0;
    let largest = 0;
    for (let i = 0; i < scene.frames; i += 1) {
      for (const [a, b] of [
        [out.left[i], wanted[i]],
        [out.right[i], wanted[scene.frames + i]],
      ]) {
        difference += (a - b) ** 2;
        signal += b ** 2;
        largest = Math.max(largest, Math.abs(a - b));
      }
    }
    const figure = db(Math.sqrt(difference / signal));
    const rms = db(Math.sqrt(signal / (2 * scene.frames)));
    const pass = figure <= PASS_DB && rms > -60;
    if (!pass) failed += 1;
    console.log(
      `${pass ? 'ok  ' : 'FAIL'} ${scene.name}: ${figure === -Infinity ? 'bit identical' : `${figure.toFixed(1)} dB`}` +
        ` (output ${rms.toFixed(1)} dBFS RMS, largest sample difference ${largest.toExponential(1)})`
    );
  }

  // Cost: 16 resampled pad sounds and 16 synth voices, both sounding all the way.
  const x = instantiate(module);
  const pads = createInstrument(x, TYPE.pads, 48000);
  const synth = createInstrument(x, TYPE.synth, 48000);
  writeSource(x, pads, 0, [testSample(48000, 30)], 48000);
  const on = [];
  for (let i = 0; i < 16; i += 1) {
    send(x, pads, [command(CMD.PAD_SAMPLE, i, 0), command(CMD.PAD_PARAM, i, PAD.PITCH, 0.37)]);
    send(x, pads, [command(CMD.NOTE_ON, 36 + i, 0, -1, 0, 0.5)]);
    on.push(command(CMD.NOTE_ON, 36 + i * 3, 0, -1, 0, 0.5));
  }
  send(x, synth, [command(CMD.PRESET, 5), command(CMD.PARAM, P.AMP_S, 0, 1), ...on]);
  const l = x.sat_inst_buffer_create(128);
  const r = x.sat_inst_buffer_create(128);
  // In runs of 16 blocks, so the clock's own cost does not count.
  const micros = [];
  let position = 0;
  for (let run = 0; run < 600; run += 1) {
    const before = performance.now();
    for (let b = 0; b < 16; b += 1, position += 128) {
      x.sat_inst_process(pads, l, r, 128, position, 1);
      x.sat_inst_process(synth, l, r, 128, position, 1);
    }
    micros.push(((performance.now() - before) * 1000) / 16);
  }
  micros.sort((a, b) => a - b);
  const at = (share) => micros[Math.floor(share * (micros.length - 1))].toFixed(1);
  console.log(
    `cost: 16 pad sounds + 16 synth voices, one block of 128 (2666.7 us): p50 ${at(0.5)} us, ` +
      `p95 ${at(0.95)} us, max ${at(1)} us (runs of 16; ${x.sat_inst_get(pads, 3) + x.sat_inst_get(synth, 3)} voices)`
  );
} finally {
  rmSync(work, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
