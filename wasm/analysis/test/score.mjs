// The analysis on the labelled songs the Record chat uses (their note has the choice and the
// words): 50 GiantSteps previews for tempo, 30 FMAK songs for key. The corpora are read where
// they are and are not part of this repository; decoded audio is deleted at once.
//   VALIDATION=<StemDeck-iPhone>/validation node wasm/analysis/test/score.mjs [rate]
// Beside the port's key it puts the screens' current guess, on the same song: what
// shell/audioFiles.js guess() does for the key, analyzeAutoKey on 48 kHz mono.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { loadavg } from 'node:os';
import path from 'node:path';
import { analyzeAutoKey } from '../../../src/loop/autoKey.js';
import { createAnalyzer } from '../../../src/studio-next/analysis/analysisCore.js';

const V = process.env.VALIDATION;
const rate = Number(process.argv[2] || 44100);
const analyze = await createAnalyzer(
  readFileSync(new URL('../../../src/studio-next/analysis/sattari-analysis.wasm', import.meta.url))
);
const decode = (file, count = 2, hz = rate) => {
  const b = execFileSync(
    'ffmpeg',
    ['-v', 'error', '-i', file, '-ac', String(count), '-ar', String(hz), '-f', 'f32le', '-'],
    { maxBuffer: 1 << 30 }
  );
  const all = new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
  return Array.from({ length: count }, (_, c) =>
    Float32Array.from({ length: all.length / count }, (_, i) => all[count * i + c])
  );
};
const tracks = (name) => JSON.parse(readFileSync(`${V}/${name}/corpus/corpus.json`)).tracks;
const run = (name, t) => {
  const channels = decode(path.resolve(V, name, 'corpus', t.file));
  const before = performance.now();
  const found = analyze(channels, rate);
  return { ...found, ms: performance.now() - before };
};
const near = (a, b) => a !== null && Math.abs(a - b) <= 0.04 * b;
const kindOf = (bpm, e) =>
  bpm === null
    ? 'none'
    : near(bpm, e)
      ? 'right'
      : [2, 0.5].some((m) => near(bpm, e * m))
        ? 'octave'
        : [1.5, 2 / 3, 4 / 3, 0.75].some((m) => near(bpm, e * m))
          ? 'third'
          : 'wrong';

const all = tracks('giantsteps-full');
const picked = Array.from({ length: 50 }, (_, i) => all[Math.floor((i * all.length) / 50)]);
const tempo = { right: 0, octave: 0, third: 0, wrong: 0, none: 0 };
const times = [];
let second = 0;
for (const t of picked) {
  const found = run('giantsteps-full', t);
  const e = t.expectedBpm;
  const kind = kindOf(found.bpm, e);
  tempo[kind] += 1;
  times.push(found.ms / found.seconds);
  if (kind !== 'right' && near(found.secondBpm, e)) second += 1;
  console.log(
    'tempo',
    t.label,
    e,
    found.bpm?.toFixed(1),
    found.secondBpm?.toFixed(1) ?? '-',
    kind,
    `${found.ms.toFixed(0)} ms`
  );
}
console.log('TEMPO', JSON.stringify(tempo), `second reading right for ${second} of the rest`);
const median = (list) => [...list].sort((a, b) => a - b)[list.length >> 1];

const NOTES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const empty = () => ({
  right: 0,
  relative: 0,
  parallel: 0,
  fifth: 0,
  semitone: 0,
  wrong: 0,
  none: 0,
});
const keys = { port: empty(), current: empty() };
let onlyPort = 0;
let onlyCurrent = 0;
const keyTimes = { port: 0, current: 0 };
const kindOfKey = (root, minor, t) => {
  if (root === null) return 'none';
  const em = t.expectedKeyMinor;
  const up = (root - t.expectedKeyPitchClass + 12) % 12;
  if (minor === em && up === 0) return 'right';
  if (minor !== em && up === (em ? 3 : 9)) return 'relative';
  if (minor !== em && up === 0) return 'parallel';
  if (minor === em && (up === 7 || up === 5)) return 'fifth';
  return up === 1 || up === 11 ? 'semitone' : 'wrong';
};
const said = (root, minor) => (root === null ? '-' : `${NOTES[root]} ${minor ? 'minor' : 'major'}`);
for (const t of tracks('fmak')) {
  const found = run('fmak', t);
  const [note, mode] = found.key?.split(' ') ?? [];
  const port = { root: note ? NOTES.indexOf(note) : null, minor: mode === 'minor' };
  const mono = decode(path.resolve(V, 'fmak', 'corpus', t.file), 1, 48000)[0];
  const before = performance.now();
  const auto = analyzeAutoKey(mono, 48000);
  keyTimes.current += performance.now() - before;
  keyTimes.port += found.ms;
  const sure = auto.valid && auto.evidence !== 'insufficient';
  const current = { root: sure ? auto.root : null, minor: !!auto.minor };
  const a = kindOfKey(port.root, port.minor, t);
  const b = kindOfKey(current.root, current.minor, t);
  keys.port[a] += 1;
  keys.current[b] += 1;
  onlyPort += a === 'right' && b !== 'right';
  onlyCurrent += b === 'right' && a !== 'right';
  times.push(found.ms / found.seconds);
  console.log(
    [
      'key',
      t.label,
      `is ${said(t.expectedKeyPitchClass, t.expectedKeyMinor)}`,
      `port ${said(port.root, port.minor)} ${a}`,
      `current ${said(current.root, current.minor)} ${b}`,
    ].join(' | ')
  );
}
console.log('KEY port', JSON.stringify(keys.port));
console.log('KEY current', JSON.stringify(keys.current));
console.log(`right by the port only: ${onlyPort}; by the current guess only: ${onlyCurrent}`);
console.log(
  `time for the 30: port ${(keyTimes.port / 1000).toFixed(1)} s (tempo and beats included), ` +
    `current key guess ${(keyTimes.current / 1000).toFixed(1)} s`
);
console.log(
  `at ${rate} Hz; time, median: ${median(times).toFixed(1)} ms for each second of audio; ` +
    `load average ${loadavg()
      .map((v) => v.toFixed(1))
      .join(' ')}`
);
