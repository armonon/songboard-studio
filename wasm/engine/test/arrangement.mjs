// An arrangement of Make blocks, moved, cut, copied and trimmed, through the native engine and
// through WebAssembly: every hit must start on its own sample in both, and the two must agree.
//
// The app's modules import each other the bundler's way, so it is bundled first:
//   npx esbuild wasm/engine/test/arrangement.mjs --bundle --platform=node --format=esm --outfile=wasm/engine/build/arrangement.mjs && node wasm/engine/build/arrangement.mjs
// (after npm run test:engine and build:engine:wasm)
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileArrangement } from '../../../src/studio-next/engine/compileArrangement.js';
import { createDirectEngine } from '../../../src/studio-next/engine/directEngine.js';
import {
  CMD,
  INST_SOURCE_VALID,
  LIMITS,
  command,
  instrumentCommand,
} from '../../../src/studio-next/engine/engineProtocol.js';
import { EngineSession } from '../../../src/studio-next/engine/engineSession.js';
import { emptyCells, newProject } from '../../../src/studio-next/make/project.js';
import { beatToSeconds } from '../../../src/studio-next/project/tempoMap.js';
import * as timeline from '../../../src/studio-next/timeline/model.js';

const SR = 48000;
const START = 4096;
const LATENCY = 112; // the instrument's limiter and the engine's
const SECONDS = 20;
const here = dirname(fileURLToPath(import.meta.url));
const native = join(here, '..', 'build', 'native', 'engine_render');
// The module the studio ships, not a copy left in a build folder, which may be old.
const bytes = readFileSync(
  join(here, '..', '..', '..', 'src', 'studio-next', 'engine', 'sattari-engine.wasm')
);

const track = newProject().tracks[0];
const cells = emptyCells();
for (const step of [0, 8]) cells[0][step] = { v: 1, off: 0 };
const part = { ...track, chosen: 0, chain: null, variations: [{ bars: 1, cells }], slices: null };
const sources = { one: { id: 'one', kind: 'make', track: part, swing: 50 } };
const block = (id, start) => timeline.block({ id, start, length: 4, repeat: 4, sourceId: 'one' });
let project = {
  beatsPerBar: 4,
  lengthBeats: 128,
  tempo: [
    { beat: 0, bpm: 137 },
    { beat: 6, bpm: 91 },
    { beat: 21, bpm: 173 },
  ],
  tracks: [{ id: 'beat', kind: 'beat', blocks: [block('a', 0), block('b', 4), block('c', 8)] }],
  sections: [],
  loop: null,
};
project = timeline.moveBlocks(project, new Set(['c']), 5); // c: 13..17
project = timeline.duplicateBlocks(project, new Set(['c'])).project; // a copy at 17..21
project = timeline.splitBlocks(project, new Set(['b']), 5); // b cut at beat 5
project = timeline.deleteBlocks(project, new Set(['b'])); // its first beat goes
project = timeline.trimBlock(project, 'a', 'end', 1.5); // a loses its second hit
const beats = [0, 6, 13, 15, 17, 19];

const click = Float32Array.from({ length: 64 }, (_, i) => 0.5 * (1 - i / 64));
const song = compileArrangement(project, sources, { sampleRate: SR });
song.instruments[0].setup.push([4, 0, 0, 0, 0, 0]); // pad 0 plays the click
const sent = [];
const session = new EngineSession({
  post: (message) => message.type === 'commands' && sent.push(message.list),
  sampleRate: SR,
});
session.update(song, { sources: new Map(), reset: true });
session.send([command(START, CMD.play)]);
const frames = START + SECONDS * SR;

const engine = await createDirectEngine(bytes, { sampleRate: SR, tracks: LIMITS.tracks });
engine.post({ type: 'padSource', instrument: 0, slot: 0, channels: [click], rate: SR });
for (const list of sent) engine.post({ type: 'commands', list: list.slice() });
const [wasm] = engine.render(frames);

const work = mkdtempSync(join(tmpdir(), 'sat-arrangement-'));
const clickPath = join(work, 'click.f32');
writeFileSync(clickPath, Buffer.from(click.buffer));
const lines = [
  `engine ${SR} 128 ${LIMITS.tracks} 0 0`,
  `pad 0 0 ${click.length} ${SR} ${clickPath}`,
];
lines.push(`cmd ${instrumentCommand(0, 0, INST_SOURCE_VALID, 0, 0, click.length).join(' ')}`);
for (const list of sent)
  for (let i = 0; i < list.length; i += 8) lines.push(`cmd ${list.subarray(i, i + 8).join(' ')}`);
const outPath = join(work, 'out.f32');
lines.push(`render ${frames} 128 ${outPath}`);
writeFileSync(join(work, 'scene.txt'), lines.join('\n'));
execFileSync(native, [join(work, 'scene.txt')]);
const raw = readFileSync(outPath);
const nativeOut = new Float32Array(raw.buffer, raw.byteOffset, frames);
rmSync(work, { recursive: true, force: true });

const onsets = (x) => {
  const found = [];
  let quiet = 1000;
  for (let i = 0; i < x.length; i += 1) {
    if (Math.abs(x[i]) > 1e-4) {
      if (quiet >= 1000) found.push(i - START - LATENCY);
      quiet = 0;
    } else quiet += 1;
  }
  return found;
};
const expected = beats.map((beat) => Math.round(beatToSeconds(project.tempo, beat) * SR));
let diff = 0;
let level = 0;
for (let i = 0; i < frames; i += 1) {
  diff += (wasm[i] - nativeOut[i]) ** 2;
  level += nativeOut[i] ** 2;
}
const db = diff === 0 ? -Infinity : 10 * Math.log10(diff / level);
console.log('hits expected at samples', expected.join(' '));
console.log('native                  ', onsets(nativeOut).join(' '));
console.log('WebAssembly             ', onsets(wasm).join(' '));
console.log('WebAssembly - native    ', db === -Infinity ? 'identical' : `${db.toFixed(1)} dB`);
const same = (a) => JSON.stringify(a) === JSON.stringify(expected);
const ok = same(onsets(nativeOut)) && same(onsets(wasm)) && db <= -100;
console.log(ok ? 'PASS' : 'FAIL');
process.exit(ok ? 0 : 1);
