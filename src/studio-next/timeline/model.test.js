import { describe, expect, it } from 'vitest';
import * as edit from './model.js';

const b = (id, start, length, more) => edit.block({ id, start, length, sourceId: 's', ...more });
const song = () => ({
  beatsPerBar: 4,
  lengthBeats: 64,
  tempo: [{ beat: 0, bpm: 120 }],
  sections: [],
  loop: null,
  tracks: [
    { id: 'one', blocks: [b('a', 0, 8, { offset: 1 }), b('b', 16, 8)] },
    { id: 'two', blocks: [b('c', 8, 8, { repeat: 4 })] },
  ],
});
const get = (project, id) => edit.findBlock(project, id)?.block;
const ids = (...list) => new Set(list);

describe('block edits', () => {
  it('moves a group as one and stops at the song start and the last track', () => {
    const moved = edit.moveBlocks(song(), ids('a', 'b'), -5, 9);
    expect([get(moved, 'a').start, get(moved, 'b').start]).toEqual([0, 16]);
    expect(edit.findBlock(moved, 'a').trackIndex).toBe(1);
  });

  it('gives back the same project when nothing changes', () => {
    const project = song();
    expect(edit.moveBlocks(project, ids('a'), 0, 0)).toBe(project);
    expect(edit.setFade(project, 'a', 'fadeIn', 0)).toBe(project);
    expect(edit.deleteBlocks(project, ids('nothing'))).toBe(project);
  });

  it('leaves the tracks it did not touch as they were', () => {
    const project = song();
    expect(edit.moveBlocks(project, ids('a'), 4).tracks[1]).toBe(project.tracks[1]);
  });

  it('trims the start into the source, and not before its first sample', () => {
    const later = edit.trimBlock(song(), 'a', 'start', 4);
    expect(get(later, 'a')).toMatchObject({ start: 4, length: 4, offset: 3 });
    // One second of source lies before the block: two beats at 120.
    const back = edit.trimBlock(edit.moveBlocks(song(), ids('a'), 8), 'a', 'start', 0);
    expect(get(back, 'a')).toMatchObject({ start: 6, offset: 0, length: 10 });
  });

  it('trims the end no further than the source goes', () => {
    const long = edit.trimBlock(song(), 'a', 'end', 40, () => 6);
    expect(get(long, 'a').length).toBe(10); // five seconds left after the offset
    expect(get(edit.trimBlock(song(), 'a', 'end', -3), 'a').length).toBe(edit.MIN_BEATS);
  });

  it('splits into two halves that play what the one played', () => {
    const cut = edit.splitBlocks(song(), ids('a'), 2);
    const [left, right] = cut.tracks[0].blocks;
    expect(left).toMatchObject({ id: 'a', start: 0, length: 2, offset: 1 });
    expect(right).toMatchObject({ start: 2, length: 6, offset: 2 });
    expect(right.id).not.toBe('a');
  });

  it('splits every block under the playhead when none is chosen', () => {
    const cut = edit.splitBlocks(song(), ids(), 10);
    expect(cut.tracks[1].blocks.map((x) => [x.start, x.length, x.phase])).toEqual([
      [8, 2, 0],
      [10, 6, 2],
    ]);
    expect(cut.tracks[0].blocks).toHaveLength(2);
  });

  it('keeps fades inside the block', () => {
    const faded = edit.setFade(edit.setFade(song(), 'a', 'fadeIn', 6), 'a', 'fadeOut', 6);
    expect(get(faded, 'a')).toMatchObject({ fadeIn: 6, fadeOut: 2 });
    expect(get(edit.trimBlock(faded, 'a', 'end', 4), 'a')).toMatchObject({ fadeIn: 4, fadeOut: 0 });
  });

  it('keeps gain in range', () => {
    expect(get(edit.addGain(song(), ids('a'), 99), 'a').gain).toBe(edit.GAIN_MAX);
    expect(get(edit.addGain(song(), ids('a'), -999), 'a').gain).toBe(edit.GAIN_MIN);
  });

  it('duplicates after the selection and lengthens the song if needed', () => {
    const made = edit.duplicateBlocks(song(), ids('a', 'b'));
    const starts = made.project.tracks[0].blocks.map((x) => x.start);
    expect(starts).toEqual([0, 16, 24, 40]);
    expect(made.ids.size).toBe(2);
    expect(edit.duplicateBlocks(made.project, ids(...made.ids)).project.lengthBeats).toBe(72);
  });

  it('repeats a block, making a pattern of it', () => {
    const twice = edit.repeatBlock(song(), 'a', 3);
    expect(get(twice, 'a')).toMatchObject({ repeat: 8, length: 24 });
    expect(edit.timesRepeated(get(twice, 'a'))).toBe(3);
  });

  it('sets a loop either way round, and none when it is empty', () => {
    expect(edit.setLoop(song(), 16, 8).loop).toEqual({ start: 8, end: 16 });
    expect(edit.setLoop(song(), 8, 8).loop).toBeNull();
  });
});

describe('takes', () => {
  const withTakes = () => {
    const project = song();
    project.tracks[0].takes = {
      list: [1, 2].map((n) => ({ id: `t${n}`, n, sourceId: 's', start: 0, length: 16, offset: 0 })),
      pick: [{ start: 0, end: 16, takeId: 't1' }],
    };
    return project;
  };
  const picks = (p) => p.tracks[0].takes.pick.map((x) => [x.start, x.end, x.takeId]);

  it('paints a take over part of the pick, and joins same neighbours', () => {
    const painted = edit.pickTake(withTakes(), 'one', 't2', 4, 8);
    expect(picks(painted)).toEqual([
      [0, 4, 't1'],
      [4, 8, 't2'],
      [8, 16, 't1'],
    ]);
    expect(picks(edit.pickTake(painted, 'one', 't1', 4, 8))).toEqual([[0, 16, 't1']]);
  });

  it('moves a join, never past either neighbour', () => {
    const painted = edit.pickTake(withTakes(), 'one', 't2', 8, 16);
    expect(picks(edit.moveJoin(painted, 'one', 1, 6))).toEqual([
      [0, 6, 't1'],
      [6, 16, 't2'],
    ]);
    expect(picks(edit.moveJoin(painted, 'one', 1, 99))[1][0]).toBe(16 - edit.MIN_BEATS);
  });

  it('plays the pick with a crossfade across each join', () => {
    const painted = edit.pickTake(withTakes(), 'one', 't2', 8, 16);
    const [left, right] = edit.pickToBlocks(painted, painted.tracks[0], 0.01);
    const overlap = left.start + left.length - right.start;
    expect(overlap).toBeCloseTo(0.02, 9); // 10 ms at 120 bpm
    expect(left.fadeOut).toBeCloseTo(overlap, 9);
    expect(right.fadeIn).toBeCloseTo(overlap, 9);
    expect(right.offset).toBeCloseTo(right.start / 2, 9);
    expect([left.fadeIn, right.fadeOut]).toEqual([0, 0]);
  });

  it('drops a deleted take from the pick', () => {
    const gone = edit.deleteTake(edit.pickTake(withTakes(), 'one', 't2', 8, 16), 'one', 't2');
    expect(picks(gone)).toEqual([[0, 8, 't1']]);
    expect(gone.tracks[0].takes.list).toHaveLength(1);
  });
});

describe('undo', () => {
  it('walks back and forward, and forgets the future on a new edit', () => {
    let h = edit.history(1);
    h = edit.commit(edit.commit(h, 2), 3);
    h = edit.undo(h);
    expect(h.now).toBe(2);
    expect(edit.redo(h).now).toBe(3);
    h = edit.commit(h, 4);
    expect(edit.redo(h).now).toBe(4);
  });

  it('is bounded', () => {
    let h = edit.history(0);
    for (let i = 1; i <= edit.UNDO_STEPS + 50; i += 1) h = edit.commit(h, i);
    expect(h.past).toHaveLength(edit.UNDO_STEPS);
  });
});
