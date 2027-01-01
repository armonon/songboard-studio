import { expect, test } from 'vitest';
import { makeSetDocument, liveSources } from './project.js';
import { newDocument } from '../shell/document.js';
import { fromShell, toShell } from '../timeline/shellProject.js';
import { arrangedSong } from '../timeline/arranged.js';
import { splitBlocks, addGain, setLiveBlock } from '../timeline/model.js';
import { addSong, addEvent, newSet } from './setFormat.js';
import { blocksOf, paint } from './arrange.js';
import { rate } from './sources.js';

async function fixture() {
  const set = newSet({ sampleRate: rate });
  addSong(set, {
    hash: 'sha256:local',
    name: 'Test',
    bpm: 120,
    key: 'C major',
    stems: { from: 'given' },
    map: [
      [0, 0],
      [1, 0.5],
    ],
  });
  addEvent(set, 0, 0, 'tempo', { bpm: 120 });
  for (const song of [0, 1]) {
    addEvent(set, 0, 0, 'load', { song, ref: 0 });
    addEvent(set, 0, 0, 'play', {
      song,
      songBeat: 0,
      changes: [
        {
          treatment: { attack: true, grid: 0.125 },
          pos: 0,
          index: 4 * song,
          playing: true,
          gain: 0.8,
          bpm: 120,
          glide: 0,
        },
      ],
    });
  }
  addEvent(set, 11500, 11500 / 24000, 'blend', {
    x: 0.75,
    changes: [{ index: 0, gain: 0.35, glide: 960, bpm: 120 }],
  });
  addEvent(set, 24000, 1, 'end');
  const parts = Array.from({ length: 4 }, () => [
    Float32Array.from({ length: rate }, (_, i) => Math.sin(i * 0.04)),
  ]);
  const buffers = new Map();
  const doc = await makeSetDocument(
    newDocument({ id: 'test', name: 'Set' }),
    { set, blocks: blocksOf(set), tempo: 120 },
    {
      source: () => parts,
      store: (data) => {
        const id = 'sample-' + buffers.size;
        buffers.set(id, data);
        return id;
      },
    }
  );
  return { doc, buffers, set, parts };
}
test('same song on both sides, cut during blend, stored document and render agree', async () => {
  const { doc, buffers, set, parts } = await fixture();
  const { project } = fromShell(doc);
  expect(project.tracks).toHaveLength(8);
  const after = splitBlocks(project, new Set(), 0.5);
  const saved = JSON.parse(JSON.stringify(toShell(doc, project, after)));
  expect(saved.liveSet.events).toEqual(set.events);
  expect(fromShell(saved).project.tracks[0].blocks[0].live.treatment).toEqual({
    attack: true,
    grid: 0.125,
  });
  const strips = await liveSources(
    saved.record,
    arrangedSong(saved),
    buffers,
    120,
    new Map(),
    async (channels) => channels
  );
  expect(Object.keys(strips)).toHaveLength(8);
  const expected = new Float32Array(24000);
  paint(blocksOf(set)[0], parts[0], expected, new Float32Array(24000));
  expect(strips['live-0-0-0'].l.every((x, i) => x === expected[i])).toBe(true);
  expect(strips['live-1-0-0'].l[16000]).not.toBe(expected[16000]);
  expect(strips['live-0-0-1'].l.every((v) => !v)).toBe(true);
});
test('pitch and tempo are resolved from the original audio across edits', async () => {
  const { doc, buffers } = await fixture();
  const { project } = fromShell(doc),
    id = project.tracks[0].blocks[0].id;
  const edit = setLiveBlock(addGain(project, new Set([id]), -6), id, { pitch: -2 });
  const saved = toShell(doc, project, edit);
  saved.tempoMap = [{ beat: 0, bpm: 60 }];
  const settings = [];
  const strips = await liveSources(
    saved.record,
    arrangedSong(saved),
    buffers,
    60,
    new Map(),
    (data, bpm, target, pitch, treatment) => {
      expect(treatment).toEqual({ attack: true, grid: 0.125 });
      settings.push([bpm, target, pitch]);
      return data;
    }
  );
  expect(settings[0]).toEqual([120, 60, -2]);
  expect(strips['live-0-0-0'].loop).toBe(48000);
  expect(strips['live-0-0-0'].l[300]).toBeCloseTo(Math.sin(12) * 0.8 * 10 ** (-6 / 20));
});
