// Native against WebAssembly (and against the desktop's own code, when build/native/desktop_cli
// is there) on generated material: clicks with chords, which is not real music.
//   node wasm/analysis/test/compare.mjs          after build-native.sh and build-wasm.sh
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAnalyzer } from '../../../src/studio-next/analysis/analysisCore.js';

const here = new URL('.', import.meta.url).pathname;
const analyze = await createAnalyzer(
  readFileSync(new URL('../../../src/studio-next/analysis/sattari-analysis.wasm', import.meta.url))
);
const natives = ['analysis_cli', 'desktop_cli'].filter((name) =>
  existsSync(join(here, '../build/native', name))
);
const file = join(tmpdir(), `sat-analysis-${process.pid}.f32`);

/** 30 s of bare clicks, as analysis_check.cpp makes them. */
function clicks(bpm, rate) {
  const x = new Float32Array(30 * rate);
  for (let beat = 0; ; beat += 1) {
    const at = Math.round((0.5 + (beat * 60) / bpm) * rate);
    if (at >= x.length) return x;
    for (let i = 0; i < Math.floor(0.03 * rate) && at + i < x.length; i += 1)
      x[at + i] = 0.8 * Math.exp(-i / (0.005 * rate)) * Math.sin((2 * Math.PI * 1800 * i) / rate);
  }
}

/** 30 s: a click on every beat, a louder low one on each bar, a chord under them. */
function material(bpm, rate, root) {
  const x = new Float32Array(30 * rate);
  for (let beat = 0; ; beat += 1) {
    const at = Math.round((0.37 + (beat * 60) / bpm) * rate);
    if (at >= x.length) break;
    const [hz, level] = beat % 4 ? [1800, 0.4] : [90, 0.8];
    for (let i = 0; i < 0.05 * rate && at + i < x.length; i += 1)
      x[at + i] += level * Math.exp(-i / (0.008 * rate)) * Math.sin((2 * Math.PI * hz * i) / rate);
  }
  for (const semitones of [0, 4, 7]) {
    const hz = 220 * 2 ** ((root + semitones) / 12);
    for (let i = 0; i < x.length; i += 1) x[i] += 0.05 * Math.sin((2 * Math.PI * hz * i) / rate);
  }
  return x;
}

const worst = Object.fromEntries(natives.map((n) => [n, { bpm: 0, beat: 0, key: 0, count: 0 }]));
let songs = 0;
const list = [];
for (const rate of [44100, 48000]) {
  for (let bpm = 90; bpm <= 174; bpm += 1) list.push([clicks, bpm, rate]);
  for (let bpm = 90; bpm <= 174; bpm += 7) list.push([material, bpm, rate]);
}
for (const [make, bpm, rate] of list) {
  const audio = make(bpm, rate, bpm % 12);
  const mine = analyze([audio], rate);
  writeFileSync(file, Buffer.from(audio.buffer));
  songs += 1;
  for (const name of natives) {
    const v = JSON.parse(
      execFileSync(join(here, '../build/native', name), [file, '1', String(rate)])
    );
    const w = worst[name];
    w.bpm = Math.max(w.bpm, Math.abs((mine.bpm ?? 0) - v[0]));
    if (v[9] !== mine.beats.length) w.count += 1;
    else mine.beats.forEach((t, i) => (w.beat = Math.max(w.beat, Math.abs(t - v[11 + i]))));
    const key = v[5] < 0 ? null : v[5] * 2 + v[6];
    const names = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
    const theirs = key === null ? null : `${names[v[5]]} ${v[6] ? 'minor' : 'major'}`;
    if (theirs !== mine.key) w.key += 1;
  }
}
rmSync(file, { force: true });
let failed = 0;
for (const [name, w] of Object.entries(worst)) {
  console.log(
    `WebAssembly against ${name}, ${songs} songs: tempo apart by ${w.bpm.toExponential(1)} BPM at most, ` +
      `beats by ${(w.beat * 1000).toFixed(3)} ms, ${w.count} with another number of beats, ${w.key} with another key`
  );
  if (w.bpm > 0.01 || w.beat > 0.001 || w.count || w.key) failed += 1;
}
console.log(failed || !natives.length ? 'FAIL' : 'PASS');
process.exit(failed || !natives.length ? 1 : 0);
