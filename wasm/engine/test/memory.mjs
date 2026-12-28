// The engine's whole memory with the instruments and a 5-minute recorded take, and what
// happens when something does not fit. The engine file as the app ships it, run in Node.
//   node wasm/engine/test/memory.mjs
// The module's memory is one fixed block, so what is used is found from the outside: the
// largest piece of audio that can still be had is asked for, and what is left is the rest.
import { readFileSync } from 'node:fs';
import { createEngine, instantiate } from '../../../src/studio-next/engine/engineRuntime.js';

const MB = 1024 * 1024;
const RATE = 48000;
const bytes = readFileSync(
  new URL('../../../src/studio-next/engine/sattari-engine.wasm', import.meta.url)
);
const module = new WebAssembly.Module(bytes);
const fresh = () => instantiate(module);
const mb = (n) => (n / MB).toFixed(1);
let failed = 0;
const check = (ok, what) => {
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${what}`);
};

/** Bytes of the largest mono source the engine can still take. */
function largest(x, engine, slot = 127) {
  let low = 0;
  let high = x.memory.buffer.byteLength / 4;
  while (high - low > 4096) {
    const mid = (low + high) >> 1;
    if (x.sat_engine_source_alloc(engine, slot, 1, mid)) {
      low = mid;
      x.sat_engine_source_free(engine, slot);
    } else high = mid;
  }
  return low * 4;
}

/** The engine as a screen makes it, with `tracks` tracks, two effects on each, and a take. */
function built(tracks) {
  const x = fresh();
  const total = x.memory.buffer.byteLength;
  const used = [];
  const mark = (what, engine) => used.push([what, total - largest(x, engine)]);
  const engine = createEngine(x, { sampleRate: RATE, tracks, tunerPool: 0, echoPool: 0 });
  mark(`the engine, ${tracks} tracks, its four instruments made`, engine);
  x.sat_engine_record_prepare(engine, 2);
  x.sat_buffer_create(128);
  mark('ready to record (a 2 s ring: the take itself is kept by the page)', engine);
  for (let t = 0; t < tracks; t += 1)
    for (const [i, type] of [1, 2].entries()) {
      const handle = 2 * t + i;
      x.sat_engine_rack_create(engine, handle, type);
      x.sat_engine_rack_prepare(engine, handle);
    }
  mark(`an EQ and a compressor on each of the ${tracks} tracks`, engine);
  let handle = 2 * tracks;
  for (const [name, type] of [
    ['reverb', 6],
    ['echo', 5],
    ['limiter', 10],
    ['loudness meter', 11],
    ['Auto Pitch', 14],
  ]) {
    x.sat_engine_rack_create(engine, handle, type);
    x.sat_engine_rack_prepare(engine, handle);
    mark(`one ${name}`, engine);
    handle += 1;
  }
  return { x, engine, total, used, handle };
}

for (const tracks of [8, 32]) {
  const { x, engine, total, used } = built(tracks);
  console.log(`\n${tracks} tracks, ${mb(total)} MB reserved for the module`);
  let before = 0;
  for (const [what, now] of used) {
    console.log(`  ${mb(now).padStart(6)} MB  (+${mb(now - before)})  ${what}`);
    before = now;
  }
  const five = 5 * 60 * RATE;
  for (const [channels, name] of [
    [1, 'mono, as the Record screen loads it'],
    [2, 'two sides, as Mix and Arrange load it'],
  ]) {
    const ok = x.sat_engine_source_alloc(engine, 0, channels, five) !== 0;
    check(
      ok,
      `a 5-minute take, ${name}: ${mb(five * 4 * channels)} MB; ${mb(largest(x, engine))} MB then free`
    );
    x.sat_engine_source_free(engine, 0);
  }
}

console.log('\nat the budget');
{
  const { x, engine, handle: first } = built(32);
  let takes = 0;
  let trapped = null;
  try {
    while (takes < 100 && x.sat_engine_source_alloc(engine, takes, 2, 60 * RATE)) takes += 1;
  } catch (error) {
    trapped = String(error.message || error);
  }
  check(
    !trapped && takes < 100,
    trapped
      ? `asking for more than there is stopped the engine: ${trapped}`
      : `one-minute two-sided takes: ${takes} fit (${mb(takes * 60 * RATE * 8)} MB), the next is refused`
  );
  if (!trapped) {
    const left = new Float32Array(x.memory.buffer, x.sat_buffer_create(128), 128);
    const right = x.sat_buffer_create(128);
    x.sat_engine_push(engine, 0, 1, 0, 0, 0, 0, 0, 0);
    for (let i = 0; i < 100; i += 1) x.sat_engine_process(engine, left.byteOffset, right, 128);
    check(true, 'after the refusal the engine still plays');
    let handle = first;
    let racks = 0;
    try {
      while (handle < 256 && x.sat_engine_rack_create(engine, handle, 14)) {
        if (!x.sat_engine_rack_prepare(engine, handle)) break;
        handle += 1;
        racks += 1;
      }
      check(
        true,
        `with the audio memory full, ${racks} more Auto Pitch were made before one was refused`
      );
    } catch (error) {
      check(false, `an effect that did not fit stopped the engine: ${error.message || error}`);
    }
  }
}

console.log(failed ? `${failed} failed` : 'PASS');
process.exitCode = failed ? 1 : 0;
