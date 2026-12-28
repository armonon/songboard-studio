// Make blocks in an arrangement, through the WebAssembly engine: every edit Arrange has, and
// each hit on its exact sample.
// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { emptyCells, newProject } from '../make/project.js';
import { beatToSeconds } from '../project/tempoMap.js';
import {
  block,
  duplicateBlocks,
  moveBlocks,
  splitBlocks,
  deleteBlocks,
  trimBlock,
} from '../timeline/model.js';
import { compileArrangement } from './compileArrangement.js';
import { createDirectEngine } from './directEngine.js';
import { CMD, LIMITS, command } from './engineProtocol.js';
import { EngineSession } from './engineSession.js';

const SR = 48000;
const bytes = readFileSync(new URL('./sattari-engine.wasm', import.meta.url));
// 48 samples of the instrument's limiter and 64 of the engine's.
const LATENCY = 112;
const START = 4096;

// One bar with a hit on its first and third beats, on a pad whose sound starts at once.
const part = () => {
  const track = newProject().tracks[0];
  const cells = emptyCells();
  cells[0][0] = { v: 1, off: 0 };
  cells[0][8] = { v: 1, off: 0 };
  return { ...track, chosen: 0, chain: null, variations: [{ bars: 1, cells }], slices: null };
};
const sources = { one: { id: 'one', kind: 'make', track: part(), swing: 50 } };
const project = () => ({
  beatsPerBar: 4,
  lengthBeats: 64,
  tempo: [
    { beat: 0, bpm: 137 },
    { beat: 6, bpm: 91 },
  ],
  tracks: [
    {
      id: 'beat',
      kind: 'beat',
      muted: false,
      solo: false,
      blocks: [block({ id: 'a', start: 0, length: 4, repeat: 4, sourceId: 'one' })],
    },
  ],
  sections: [],
  loop: null,
});

async function onsets(song, seconds) {
  const engine = await createDirectEngine(bytes, { sampleRate: SR, tracks: LIMITS.tracks });
  // The pad's sound is replaced by a click that starts on its first sample.
  const click = Float32Array.from({ length: 64 }, (_, i) => 0.5 * (1 - i / 64));
  engine.post({ type: 'padSource', instrument: 0, slot: 0, channels: [click], rate: SR });
  const session = new EngineSession({ post: engine.post, sampleRate: SR });
  song.instruments[0].setup.push([4, 0, 0, 0, 0, 0]); // PAD_SAMPLE: pad 0 plays source 0
  session.update(song, { sources: new Map(), reset: true });
  session.send([command(START, CMD.play)]);
  const [left] = engine.render(START + Math.round(seconds * SR));
  const found = [];
  let quietFor = 1000;
  for (let i = 0; i < left.length; i += 1) {
    if (Math.abs(left[i]) > 1e-4) {
      if (quietFor >= 1000) found.push(i - START - LATENCY);
      quietFor = 0;
    } else quietFor += 1;
  }
  return found;
}

const at = (data, beat) => Math.round(beatToSeconds(data.tempo, beat) * SR);
const heard = async (data) => onsets(compileArrangement(data, sources, { sampleRate: SR }), 12);

describe('an arrangement of Make blocks', () => {
  it('plays a block where it is, to the sample, across a tempo change', async () => {
    const data = project();
    expect(await heard(data)).toEqual([0, 2].map((b) => at(data, b)));
  });

  it('plays it where it was moved to', async () => {
    const data = moveBlocks(project(), new Set(['a']), 5);
    expect(await heard(data)).toEqual([5, 7].map((b) => at(data, b)));
  });

  it('plays a copy after the original, and a repeat', async () => {
    const data = duplicateBlocks(project(), new Set(['a'])).project;
    expect(await heard(data)).toEqual([0, 2, 4, 6].map((b) => at(data, b)));
  });

  it('plays only what a trim leaves, from the right place in the pattern', async () => {
    const data = trimBlock(project(), 'a', 'start', 1);
    expect(await heard(data)).toEqual([at(data, 2)]);
    const short = trimBlock(project(), 'a', 'end', 1.5);
    expect(await heard(short)).toEqual([0]);
  });

  it('plays both halves of a cut, and one half without the other', async () => {
    let data = duplicateBlocks(project(), new Set(['a'])).project;
    data = splitBlocks(data, new Set(), 5);
    expect(await heard(data)).toEqual([0, 2, 4, 6].map((b) => at(data, b)));
    const first = data.tracks[0].blocks[1].id;
    const rest = deleteBlocks(data, new Set([first]));
    expect(await heard(rest)).toEqual([0, 2, 6].map((b) => at(data, b)));
  });

  it('follows a block moved while it plays', async () => {
    const engine = await createDirectEngine(bytes, { sampleRate: SR, tracks: LIMITS.tracks });
    const click = Float32Array.from({ length: 64 }, (_, i) => 0.5 * (1 - i / 64));
    engine.post({ type: 'padSource', instrument: 0, slot: 0, channels: [click], rate: SR });
    const session = new EngineSession({ post: engine.post, sampleRate: SR });
    const compile = (data) => {
      const song = compileArrangement(data, sources, { sampleRate: SR });
      song.instruments[0].setup.push([4, 0, 0, 0, 0, 0]);
      return song;
    };
    let data = moveBlocks(project(), new Set(['a']), 8);
    session.update(compile(data), { sources: new Map(), reset: true });
    session.send([command(START, CMD.play)]);
    const [before] = engine.render(START + SR);
    // Still before the block: it moves four beats later.
    data = moveBlocks(data, new Set(['a']), 4);
    session.update(compile(data), { sources: new Map(), frame: engine.frame(), playing: true });
    const [after] = engine.render(12 * SR);
    const all = [...before, ...after];
    const hit = (beat) => START + LATENCY + at(data, beat);
    for (const beat of [12, 14]) expect(Math.abs(all[hit(beat)])).toBeGreaterThan(0.01);
    for (const beat of [8, 10])
      expect(Math.max(...all.slice(hit(beat), hit(beat) + 64).map(Math.abs))).toBeLessThan(1e-4);
  });

  it('silences a muted track and says what it cannot play', async () => {
    const data = project();
    data.tracks[0].muted = true;
    expect(await heard(data)).toEqual([]);
    data.tracks[0].blocks.push(block({ start: 8, sourceId: 'nothing' }));
    expect(compileArrangement(data, sources, { sampleRate: SR }).unsupported).toEqual([
      'a block without audio',
    ]);
  });
});
