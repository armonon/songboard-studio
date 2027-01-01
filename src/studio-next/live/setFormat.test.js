import { describe, expect, it } from 'vitest';
import {
  MOVE_SPACING_FRAMES,
  addEvent,
  addSong,
  blendGains,
  newSet,
  setProblems,
  skippedTypes,
  songSeconds,
} from './setFormat.js';

const song = (hash, extra = {}) => ({
  hash: `sha256:${hash}`,
  name: hash,
  seconds: 200,
  sourceRate: 44100,
  bpm: 120,
  key: 'A minor',
  beatsPerBar: 4,
  steady: true,
  map: [
    [0, 0.5],
    [4, 2.5],
    [8, 4.6],
  ],
  analysis: 'test',
  stems: { from: 'given' },
  ...extra,
});

function aSet() {
  const set = newSet({
    sampleRate: 48000,
    stretcher: { name: 'test' },
    made: '2026-12-26T00:00:00Z',
  });
  const a = addSong(set, song('a'));
  const b = addSong(set, song('b', { stems: { from: 'split', model: 'm', modelVersion: '1' } }));
  addEvent(set, 0, 0, 'tempo', { bpm: 120 });
  addEvent(set, 0, 0, 'load', { song: 0, ref: a });
  addEvent(set, 0, 0, 'load', { song: 1, ref: b });
  addEvent(set, 128, 0.005, 'play', { song: 0, songBeat: 0 });
  return set;
}

describe('the set format', () => {
  it('makes a set this build can play', () => {
    const set = aSet();
    addEvent(set, 48000, 2, 'stem', { song: 0, stem: 'drums', in: false });
    addEvent(set, 96000, 4, 'end');
    expect(setProblems(set)).toEqual([]);
    expect(setProblems(JSON.parse(JSON.stringify(set)))).toEqual([]);
    expect(set.events.map((event) => event.seq)).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('reuses a song with the same content', () => {
    const set = aSet();
    expect(addSong(set, song('a'))).toBe(0);
    expect(set.songs).toHaveLength(2);
  });

  it('refuses an event that goes back in time, a bad field, and anything after the end', () => {
    const set = aSet();
    expect(() => addEvent(set, 64, 0, 'stop', { song: 0 })).toThrow(/before the last/);
    expect(() => addEvent(set, 500, 0, 'stem', { song: 0, stem: 'guitar', in: true })).toThrow(
      /stem/
    );
    expect(() => addEvent(set, 500, 0, 'blend', { x: 1.2 })).toThrow(/"x"/);
    expect(() => addEvent(set, 500.5, 0, 'stop', { song: 0 })).toThrow(/whole frame/);
    addEvent(set, 600, 0.1, 'end');
    expect(() => addEvent(set, 700, 0.2, 'stop', { song: 0 })).toThrow(/ended/);
  });

  it('thins a drag but always keeps its begin and its end', () => {
    const set = aSet();
    expect(addEvent(set, 1000, 0.1, 'blend', { x: 0, g: 'begin' })).toBeTruthy();
    expect(addEvent(set, 1010, 0.1, 'blend', { x: 0.1, g: 'move' })).toBeNull();
    expect(
      addEvent(set, 1000 + MOVE_SPACING_FRAMES, 0.1, 'blend', { x: 0.2, g: 'move' })
    ).toBeTruthy();
    expect(
      addEvent(set, 1000 + MOVE_SPACING_FRAMES + 5, 0.1, 'blend', { x: 0.3, g: 'end' })
    ).toBeTruthy();
    expect(set.events.filter((event) => event.type === 'blend').map((event) => event.x)).toEqual([
      0, 0.2, 0.3,
    ]);
  });

  it('does not let a stem move before a split song has its stems', () => {
    const set = aSet();
    addEvent(set, 2000, 0.1, 'stem', { song: 1, stem: 'vocals', in: false });
    addEvent(set, 3000, 0.2, 'end');
    expect(setProblems(set)).toEqual(['event 4: a stem move before the stems were ready']);
  });

  it('will not play a set from a version it does not know', () => {
    const set = aSet();
    addEvent(set, 3000, 0.2, 'end');
    expect(setProblems({ ...set, version: 2 })).toEqual(['version 2 is not known to this build']);
    expect(setProblems({})).toEqual(['not a set']);
  });

  it('keeps and skips an event of a type it does not know, and says which', () => {
    const set = aSet();
    addEvent(set, 3000, 0.2, 'end');
    const later = JSON.parse(JSON.stringify(set));
    later.events.splice(4, 0, { at: 2000, seq: 4, beat: 0.1, type: 'scratch', song: 0, depth: 3 });
    later.events[5].seq = 5;
    expect(setProblems(later)).toEqual([]);
    expect(skippedTypes(later)).toEqual({ scratch: 1 });
    expect(skippedTypes(set)).toEqual({});
    expect(JSON.parse(JSON.stringify(later)).events[4].depth).toBe(3);
    // It still has to be an event: a time, a place in the order, a beat.
    later.events[4].at = 'soon';
    expect(setProblems(later).length).toBeGreaterThan(0);
    // This build writes only what it knows.
    expect(() => addEvent(aSet(), 3000, 0.2, 'scratch', {})).toThrow(/does not write/);
  });

  it('takes a third song on a side', () => {
    const set = aSet();
    const c = addSong(set, song('c'));
    addEvent(set, 5000, 0.4, 'load', { song: 0, ref: c });
    addEvent(set, 5128, 0.41, 'play', { song: 0, songBeat: 16 });
    addEvent(set, 9000, 0.8, 'end');
    expect(set.songs.length).toBe(3);
    expect(setProblems(set)).toEqual([]);
  });

  it('keeps a loop, a place to start from, tone and filter', () => {
    const set = aSet();
    addEvent(set, 2000, 0.1, 'start', { song: 0, songBeat: 32 });
    addEvent(set, 2100, 0.11, 'jump', { song: 0, songBeat: 32, cause: 'start' });
    addEvent(set, 3000, 0.2, 'loop', { song: 0, on: true, fromBeat: 32, beats: 16 });
    addEvent(set, 4000, 0.3, 'tone', { song: 0, band: 'low', db: -60, g: 'begin' });
    addEvent(set, 4010, 0.3, 'tone', { song: 0, band: 'high', db: -3, g: 'begin' });
    addEvent(set, 5000, 0.4, 'filter', { song: 0, x: -0.5 });
    addEvent(set, 6000, 0.5, 'loop', { song: 0, on: false, fromBeat: 32, beats: 16 });
    addEvent(set, 9000, 0.8, 'end');
    expect(setProblems(set)).toEqual([]);
    expect(() => addEvent(aSet(), 4000, 0.3, 'tone', { song: 0, band: 'sub', db: 0 })).toThrow();
    expect(() => addEvent(aSet(), 4000, 0.3, 'filter', { song: 0, x: 2 })).toThrow();
    expect(() =>
      addEvent(aSet(), 4000, 0.3, 'loop', { song: 0, on: true, fromBeat: 0, beats: 0 })
    ).toThrow();
  });

  it('keeps fields it does not know', () => {
    const set = aSet();
    addEvent(set, 3000, 0.2, 'jump', { song: 0, songBeat: 8, cause: 'lineUp', later: 1 });
    expect(set.events[4]).toMatchObject({ cause: 'lineUp', later: 1 });
  });

  it('finds the place in the file for a song beat, between and beyond the map points', () => {
    const one = song('a');
    expect(songSeconds(one, 0)).toBeCloseTo(0.5, 12);
    expect(songSeconds(one, 2)).toBeCloseTo(1.5, 12);
    expect(songSeconds(one, 6)).toBeCloseTo(3.55, 12);
    expect(songSeconds(one, 10)).toBeCloseTo(5.6, 12);
    expect(songSeconds(one, -1)).toBeCloseTo(0, 12);
  });

  it('blends at equal power', () => {
    for (const x of [0, 0.25, 0.5, 1]) {
      const [a, b] = blendGains(x);
      expect(a * a + b * b).toBeCloseTo(1, 12);
    }
    expect(blendGains(0)[0]).toBe(1);
  });
});
