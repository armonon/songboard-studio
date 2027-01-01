// Internal test only. No downloads. Run bash wasm/dsp/test/deck_build.sh build first,
// then node wasm/dsp/test/deck_songs.mjs /absolute/path/to/musdb18hq-test.
// Reports 60-second aligned drum-attack windows and full-mix spectral flux. The
// 512-frame hop is 11.61 ms, so borderline pairs need a finer follow-up.
import { createAnalyzer } from '../../../src/studio-next/analysis/analysisCore.js';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cpus, loadavg } from 'node:os';
const root = process.argv[2];
if (!root) throw Error('Specify your local MUSDB18-HQ test folder.');
const dir = fileURLToPath(new URL('../', import.meta.url));
const files = readdirSync(root, { withFileTypes: true })
  .filter((x) => x.isDirectory() && !x.name.startsWith('.'))
  .map((x) => resolve(root, x.name))
  .sort();
if (files.length < 10) throw Error('Need ten local songs for five independent pairs.');
const exe = join(dir, 'build/native/deck_songs');
execFileSync(
  'clang++',
  [
    '-O2',
    '-std=c++17',
    '-ffp-contract=off',
    'test/deck_songs.cpp',
    'build/native/deck_player.o',
    'build/native/deck_rubberband.o',
    '-o',
    exe,
  ],
  { cwd: dir }
);
const analyze = await createAnalyzer(
  readFileSync(new URL('../../../src/studio-next/analysis/sattari-analysis.wasm', import.meta.url))
);
function tempo(folder) {
  const wav = readFileSync(join(folder, 'mixture.wav'));
  let i = 12;
  while (i + 8 <= wav.length && wav.toString('ascii', i, i + 4) !== 'data') {
    const n = wav.readUInt32LE(i + 4);
    i += 8 + n + (n % 2);
  }
  if (
    i + 8 > wav.length ||
    wav.readUInt16LE(20) !== 1 ||
    wav.readUInt16LE(22) !== 2 ||
    wav.readUInt32LE(24) !== 44100 ||
    wav.readUInt16LE(34) !== 16
  )
    throw Error('Expected stereo 44.1 kHz PCM16');
  const length = wav.readUInt32LE(i + 4) / 4;
  const data = new Float32Array(length);
  for (let j = 0; j < length; j++)
    data[j] = (wav.readInt16LE(i + 8 + j * 4) + wav.readInt16LE(i + 10 + j * 4)) / 65536;
  const result = analyze([data], 44100);
  if (!result?.bpm) throw Error('Tempo unknown: ' + folder);
  return [folder, String(result.bpm), String(result.downbeat)];
}
let failed = 0;
for (let j = 0; j < 10; j += 2) {
  const pair = files.slice(j, j + 2);
  console.log(cpus()[0].model, loadavg(), pair);
  try {
    const result = execFileSync(exe, pair.flatMap(tempo), { encoding: 'utf8' });
    console.log(result);
    const match = result.match(/R3-short-each median drum gap \(ms\) ([\d.]+)/);
    if (!match || Number(match[1]) > 15) {
      console.error('Timing miss', pair);
      failed++;
    }
  } catch (e) {
    console.error('Unmeasured', pair, e.message);
    failed++;
  }
}
if (failed) process.exitCode = 1;
