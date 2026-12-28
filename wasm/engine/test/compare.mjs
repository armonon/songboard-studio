// The engine, native against WebAssembly: the same scenes (src/studio-next/engine/benchScene.js)
// through both builds in blocks of 128, and the difference in dB. Also times every
// WebAssembly block in Node (the same V8 family as Chrome, but not on an audio thread).
//
//   node wasm/engine/test/compare.mjs
//
// Pass mark: every scene at or below PASS_DB, where the figure is the RMS of (wasm - native)
// against the RMS of the native output, both sides together.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { loadavg, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { buildScene, makeSource } from '../../../src/studio-next/engine/benchScene.js';
import {
  blockTimes,
  createEngine,
  instantiate,
  render,
  writeSource,
} from '../../../src/studio-next/engine/engineRuntime.js';
import { CMD, FX, M, TRACK } from '../../../src/studio-next/engine/engineProtocol.js';

const PASS_DB = -100;
const here = dirname(fileURLToPath(import.meta.url));
const native = join(here, '..', 'build', 'native', 'engine_render');
// The module the studio ships, not a copy left in a build folder, which may be old.
const wasmPath = join(
  here,
  '..',
  '..',
  '..',
  'src',
  'studio-next',
  'engine',
  'sattari-engine.wasm'
);
for (const [path, how] of [
  [native, 'npm run test:engine'],
  [wasmPath, 'npm run build:engine:wasm'],
]) {
  if (!existsSync(path)) {
    console.error(`Missing ${path}. Build first: ${how}`);
    process.exit(2);
  }
}

const scenes = [
  {
    name: '4 tracks, 1 effect, no drums, no tempo change',
    seconds: 20,
    tracks: 4,
    effects: 1,
    drums: false,
    tempoChange: false,
    loop: false,
  },
  {
    name: '6 tracks, 3 effects, 2 tuners, drums, tempo changes, loop',
    seconds: 40,
    tracks: 6,
    effects: 3,
    tuners: 2,
  },
  { name: '16 tracks, 2 effects, drums, tempo changes, loop', seconds: 60, tracks: 16, effects: 2 },
  {
    name: '32 tracks, 4 effects, 8 tuners, drums, tempo changes, loop',
    seconds: 40,
    tracks: 32,
    effects: 4,
    tuners: 8,
  },
  {
    name: '13 rack effects on 8 tracks, a return and the master, changed while playing',
    seconds: 30,
    tracks: 8,
    effects: 0,
    drums: false,
    rack: true,
  },
  {
    name: '16 tracks, 2 effects at 44.1 kHz',
    seconds: 20,
    tracks: 16,
    effects: 2,
    sampleRate: 44100,
  },
];

const work = mkdtempSync(join(tmpdir(), 'sat-engine-compare-'));
const module = await WebAssembly.compile(readFileSync(wasmPath));
const sourceCache = new Map();
const rows = [];
let failed = 0;
const loadBefore = loadavg();

// The rack's effects (fx_api.h types 1..13) spread over the chains, then taken out, swapped
// and bypassed while playing.
function addRack(scene) {
  const rate = scene.config.sampleRate;
  const types = [1, 2, 3, 4, 5, 6, 7, 8, 9, 12, 13, 11, 10];
  const places = [];
  for (let i = 0; i < 10; i += 1) places.push([i % 8, i < 8 ? 0 : 1]);
  places.push([32, 0], [34, 0], [34, 1]); // a return, then the master chain
  const racks = types.map((type, handle) => ({ handle, type }));
  racks.push({ handle: 13, type: 2 }, { handle: 14, type: 6 });
  const at = (seconds, type, a, b, c, x = 0) => [
    Math.round(seconds * rate),
    type,
    a,
    b,
    c,
    x,
    0,
    0,
  ];
  const start = [];
  // Loudness last but one on the master, the limiter after it.
  places.forEach(([chain, slot], handle) =>
    start.push(at(0, CMD.insertSet, chain, slot, FX.rack, handle))
  );
  for (let track = 0; track < 8; track += 1)
    start.push(at(0, CMD.trackParam, track, TRACK.send1, 0, 0.2));
  const later = [
    at(4, CMD.insertSet, 1, 0, FX.none),
    at(7, CMD.insertSet, 1, 0, FX.rack, 13),
    at(9, CMD.insertSet, 5, 0, FX.rack, 14),
    at(12, CMD.insertParam, 0, 0, 9, 6),
    at(14, CMD.insertParam, 2, 0, 6, 8), // the gate's look-ahead: its latency changes
    at(16, CMD.insertParam, 6, 0, -1, 1),
    at(19, CMD.insertParam, 6, 0, -1, 0),
  ];
  scene.commands = [...start, ...scene.commands, ...later].sort((a, b) => a[0] - b[0]);
  return racks;
}

for (const { name, seconds, rack, ...options } of scenes) {
  const scene = buildScene(options);
  const racks = rack ? addRack(scene) : [];
  const { config } = scene;
  const frames = Math.round(seconds * config.sampleRate);
  const lines = [
    `engine ${config.sampleRate} ${config.maxBlock} ${config.tracks} ${config.tunerPool} ${config.echoPool}`,
  ];
  const sources = scene.sources.map(({ slot, kind }) => {
    const key = `${kind}@${config.sampleRate}`;
    if (!sourceCache.has(key)) sourceCache.set(key, makeSource(kind, config.sampleRate));
    const { channels } = sourceCache.get(key);
    const path = join(work, `source-${slot}.f32`);
    writeFileSync(
      path,
      Buffer.concat(channels.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength)))
    );
    lines.push(`source ${slot} ${channels.length} ${channels[0].length} ${path}`);
    return { slot, channels };
  });
  for (const { handle, type } of racks) lines.push(`rack ${handle} ${type}`);
  for (const c of scene.commands) lines.push(`cmd ${c.join(' ')}`);
  const outPath = join(work, 'out.f32');
  lines.push(`render ${frames} 128 ${outPath}`);
  const scenePath = join(work, 'scene.txt');
  writeFileSync(scenePath, lines.join('\n'));
  const nativeInfo = JSON.parse(execFileSync(native, [scenePath], { encoding: 'utf8' }));
  const raw = readFileSync(outPath);
  const nativeOut = new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);

  // WebAssembly: a fresh instance for each pass; keep each block's fastest time of three.
  let result = null;
  let micros = null;
  for (let pass = 0; pass < 3; pass += 1) {
    const x = instantiate(module);
    if (x.sat_engine_mirror_size() !== M.size)
      throw new Error('engineProtocol.js is out of step with the header');
    const engine = createEngine(x, config);
    for (const { slot, channels } of sources) writeSource(x, engine, slot, channels);
    for (const { handle, type } of racks) {
      if (
        !x.sat_engine_rack_create(engine, handle, type) ||
        !x.sat_engine_rack_prepare(engine, handle)
      )
        throw new Error(`Could not make effect ${type}.`);
    }
    result = render(x, engine, scene.commands, frames, { time: () => performance.now() });
    result.memoryBytes = x.sat_engine_memory_bytes(engine);
    if (!micros) micros = result.micros;
    else
      for (let i = 0; i < micros.length; i += 1) micros[i] = Math.min(micros[i], result.micros[i]);
  }

  let diff = 0;
  let ref = 0;
  let peak = 0;
  let largest = 0;
  for (let i = 0; i < frames; i += 1) {
    const dl = result.left[i] - nativeOut[i];
    const dr = result.right[i] - nativeOut[frames + i];
    diff += dl * dl + dr * dr;
    ref += nativeOut[i] ** 2 + nativeOut[frames + i] ** 2;
    largest = Math.max(largest, Math.abs(dl), Math.abs(dr));
    peak = Math.max(peak, Math.abs(nativeOut[i]), Math.abs(nativeOut[frames + i]));
  }
  const db = diff === 0 ? -Infinity : 10 * Math.log10(diff / Math.max(ref, 1e-30));
  const times = blockTimes(micros);
  const budget = (128 / config.sampleRate) * 1e6;
  const ok =
    db <= PASS_DB &&
    ref > 0 &&
    result.mirror[M.droppedFrames] === 0 &&
    result.mirror[M.fxRefused] === 0 &&
    nativeInfo.fxRefused === 0 &&
    result.mirror[M.drumHits] === nativeInfo.hits;
  if (!ok) failed += 1;
  rows.push(
    `| ${name} | ${seconds} s | ${db === -Infinity ? 'identical' : db.toFixed(1)} | ${largest.toExponential(1)} | ${peak.toFixed(3)} | ${times.p50.toFixed(0)} / ${times.p95.toFixed(0)} / ${times.p99.toFixed(0)} / ${times.max.toFixed(0)} | ${((100 * times.p50) / budget).toFixed(1)}% / ${((100 * times.p95) / budget).toFixed(1)}% / ${((100 * times.max) / budget).toFixed(1)}% | ${(seconds / nativeInfo.seconds).toFixed(0)}x | ${(result.memoryBytes / 1048576).toFixed(1)} | ${ok ? 'ok' : 'FAIL'} |`
  );
}
rmSync(work, { recursive: true, force: true });

console.log(
  '| Scene | Length | wasm - native, dB | Largest difference | Peak | wasm block µs: p50 / p95 / p99 / max | Share of the block budget: p50 / p95 / max | Native speed against real time | Engine memory, MB | |'
);
console.log('|---|---|---|---|---|---|---|---|---|---|');
for (const row of rows) console.log(row);
console.log('');
console.log(`Block times are each block's fastest of 3 passes, in Node ${process.version}.`);
console.log(
  `Machine load average (1, 5, 15 min) before: ${loadBefore.map((n) => n.toFixed(1)).join(', ')}; after: ${loadavg()
    .map((n) => n.toFixed(1))
    .join(', ')}`
);
console.log(failed ? `FAIL: ${failed} of ${rows.length} scenes` : `PASS: ${rows.length} scenes`);
process.exit(failed ? 1 : 0);
