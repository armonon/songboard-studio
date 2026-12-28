import { describe, expect, it } from 'vitest';
import { newDocument } from '../shell/document.js';
import * as edit from './model.js';
import { addTake, newTrack } from '../record/takes.js';
import { createLiveTake } from './liveTake.js';
import { toMix } from '../mix/shellProject.js';
import { fromShell, toShell } from './shellProject.js';

const doc = () => newDocument({ id: 'p', name: 'Project 1', now: 0, beat: true });
const sung = (beat = false) => {
  const take = { audio: 'a1', from: 3, to: 7, skip: 0, shift: 0.02, peaks: [0.2, 0.9, 0.4, 0.6] };
  const voice = addTake(newTrack('voice-1', 'voice', 'Voice'), take);
  return { ...doc(), record: { beat, tracks: [voice] } };
};
const track = (project, id) => project.tracks.find((t) => t.id === id);
const after = (before, change) => {
  const { project } = fromShell(before);
  return toShell(before, project, change(project));
};
const clip = {
  id: 'c1',
  kind: 'audio',
  assetId: 'a1',
  startBeat: 4,
  offset: 1.5,
  duration: 4,
  fadeIn: 0.5,
  fadeOut: 1,
  gain: 50,
  followsTempo: false,
  name: 'kept',
};
const withAudio = () => ({
  ...doc(),
  arrangement: {
    version: 2,
    tracks: [{ id: 't1', name: 'Vocal', stem: 'vox', clips: [clip], automation: { x: 1 } }],
    markers: [{ id: 's1', name: 'Intro', beat: 0 }],
    loop: null,
  },
});

describe('the shell project as a timeline', () => {
  it('shows each Make track, a pattern as one block that repeats', () => {
    const { project, sources, songBeats, edited } = fromShell(doc());
    expect(edited).toEqual({ make: [], takes: [] });
    expect(songBeats).toBeLessThan(project.lengthBeats);
    expect(project.tracks.map((t) => t.id)).toEqual(['make:beat', 'make:bass', 'make:keys']);
    const [beat] = track(project, 'make:beat').blocks;
    expect(beat).toMatchObject({ start: 0, length: songBeats, repeat: 8 });
    expect(sources['make:beat'].length).toBeGreaterThan(0);
    expect(track(project, 'make:bass').blocks).toEqual([]);
  });

  it('stores nothing for an edit that changes nothing', () => {
    const before = doc();
    expect(after(before, (p) => p)).toBe(before);
  });

  it('keeps a trimmed pattern, and follows Make again for the other tracks', () => {
    const next = after(doc(), (p) => edit.trimBlock(p, 'make:beat:0', 'end', 32, () => null));
    expect(fromShell(next).edited).toEqual({ make: ['beat'], takes: [] });
    expect(track(fromShell(next).project, 'make:beat').blocks[0]).toMatchObject({
      length: 32,
      repeat: 8,
    });
    expect(Object.keys(next.arrangement.songboard.tracks)).toEqual(['beat']);
  });

  it('will not move a pattern onto another instrument', () => {
    const { project } = fromShell(doc());
    const moved = edit.moveBlocks(project, new Set(['make:beat:0']), 0, 1);
    expect(track(moved, 'make:beat').blocks).toHaveLength(1);
  });

  it('keeps mute where Mix keeps it, without fixing the blocks', () => {
    const next = after(doc(), (p) => edit.setTrack(p, 'make:beat', { muted: true }));
    expect(fromShell(next).edited.make).toEqual([]);
    expect(next.mix.tracks.beat).toEqual({ mute: true, solo: false });
    expect(toMix(next).tracks[0]).toMatchObject({ id: 'beat', mute: true });
    expect(track(fromShell(next).project, 'make:beat').muted).toBe(true);
  });

  it('gives Mix the mute an earlier Arrange kept with the blocks', () => {
    const old = { ...doc(), arrangement: { songboard: { tracks: { beat: { muted: true } } } } };
    expect(toMix(old).tracks[0].mute).toBe(true);
    expect(toMix(doc()).tracks[0].mute).toBe(false);
  });

  it('reads audio clips in seconds and writes them back as they were', () => {
    const before = withAudio();
    const { project } = fromShell(before);
    const [b] = track(project, 't1').blocks;
    const beats = (seconds) => (seconds * before.tempoMap[0].bpm) / 60;
    expect(b.start).toBe(4);
    expect(b.length).toBeCloseTo(beats(4), 8);
    expect(b.fadeOut).toBeCloseTo(beats(1), 8);
    expect(b.offset).toBe(1.5);
    const next = toShell(before, project, edit.moveBlocks(project, new Set(['c1']), 4, 0));
    const [saved] = next.arrangement.tracks[0].clips;
    expect(saved).toMatchObject({ ...clip, startBeat: 8 });
    expect(next.arrangement.tracks[0].automation).toEqual({ x: 1 });
  });

  it('keeps sections and the loop', () => {
    const next = after(withAudio(), (p) => edit.setLoop(edit.addSection(p, 17, 'Verse'), 0, 16));
    expect(next.arrangement.markers.map((m) => [m.name, m.beat])).toEqual([
      ['Intro', 0],
      ['Verse', 16],
    ]);
    expect(next.arrangement.loop).toEqual({ start: 0, end: 16 });
  });
});

describe('recorded takes in Arrange', () => {
  it('shows each run as a block, and no Make rows in a song with no beat', () => {
    const { project, sources } = fromShell(sung());
    expect(project.tracks.map((t) => t.id)).toEqual(['record:voice-1']);
    const [b] = project.tracks[0].blocks;
    expect(b).toMatchObject({ start: 8, length: 16, offset: 0 });
    expect(sources[b.sourceId].length).toBeGreaterThan(0);
    expect(fromShell(sung(true)).project.tracks).toHaveLength(4);
  });

  it('writes mute and solo to the recorded track', () => {
    const next = after(sung(true), (p) => edit.setTrack(p, 'record:voice-1', { solo: true }));
    expect(next.record.tracks[0].solo).toBe(true);
    expect(next.arrangement.songboard.takes).toEqual({});
  });

  it('keeps a moved block until Record chooses something else', () => {
    const before = sung();
    const moved = after(before, (p) => edit.moveBlocks(p, new Set(['record:voice-1:0']), 4, 0));
    expect(fromShell(moved).project.tracks[0].blocks[0].start).toBe(12);
    const again = addTake(moved.record.tracks[0], { ...moved.record.tracks[0].takes[0], n: 2 });
    const retaken = { ...moved, record: { ...moved.record, tracks: [again] } };
    expect(fromShell(retaken).project.tracks[0].blocks[0].start).toBe(8);
  });
});

describe('sections', () => {
  const song = () => fromShell(doc()).project;
  const starts = (p) => p.sections.map((s) => s.start);
  const three = () => [0, 16, 32].reduce((p, at, i) => edit.addSection(p, at, `S${i}`), song());

  it('starts on the bar pressed, one to a bar', () => {
    const p = edit.addSection(song(), 18.5, 'A');
    expect(starts(p)).toEqual([16]);
    expect(edit.addSection(p, 17, 'B')).toBe(p);
  });

  it('moves no further than its neighbours', () => {
    const p = three();
    expect(starts(edit.moveSection(p, p.sections[1].id, 99))).toEqual([0, 28, 32]);
    expect(starts(edit.moveSection(p, p.sections[1].id, -5))).toEqual([0, 4, 32]);
  });

  it('is not renamed to nothing', () => {
    const p = three();
    expect(edit.renameSection(p, p.sections[0].id, '  ')).toBe(p);
    expect(edit.renameSection(p, p.sections[0].id, ' Coda ').sections[0].name).toBe('Coda');
    expect(edit.deleteSection(p, p.sections[0].id).sections).toHaveLength(2);
  });
});

describe('a take being recorded', () => {
  it('keeps the loudest sample of each stretch as pieces arrive', () => {
    const take = createLiveTake(1000);
    take.push(new Float32Array([0.1, -0.8, 0.2]));
    for (let i = 0; i < 3000; i += 1) take.push(new Float32Array(100));
    take.push(new Float32Array([0.5]));
    expect(take.length).toBe(300004);
    expect(take.seconds).toBeCloseTo(300.004);
    expect(take.peak(0, 256)).toBeCloseTo(0.8);
    expect(take.peak(299000, take.length)).toBeCloseTo(0.5);
    expect(take.peak(1e9, 2e9)).toBe(0);
  });
});
