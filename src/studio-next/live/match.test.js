import { describe, expect, it } from 'vitest';
import {
  keyMove,
  keysMatch,
  lineUpBeat,
  lineUpReading,
  quieter,
  readKey,
  tempoTimes,
} from './match.js';

describe('readKey', () => {
  it('reads the analysis words', () => {
    expect(readKey('A minor')).toEqual({ pitch: 9, minor: true });
    expect(readKey('F# major')).toEqual({ pitch: 6, minor: false });
    expect(readKey('Bb minor')).toEqual({ pitch: 10, minor: true });
    expect(readKey('C')).toEqual({ pitch: 0, minor: false });
    expect(readKey(null)).toBe(null);
    expect(readKey('H minor')).toBe(null);
  });
});

describe('keyMove', () => {
  it('needs no move for a minor key and the major key that goes with it', () => {
    expect(keyMove('A minor', 'C major')).toEqual({ semitones: 0, exact: 0 });
  });
  it('moves G minor up 2 to go with A minor, and the other way round', () => {
    // G minor's home is Bb (10), A minor's is C (0): the same key is 2 up.
    expect(keyMove('G minor', 'A minor')).toEqual({ semitones: 2, exact: 2 });
    expect(keyMove('A minor', 'G minor')).toEqual({ semitones: -2, exact: -2 });
  });
  it('takes a fifth away when that is nearer', () => {
    // D to A is 5 down or 7 up; a fifth away already goes with it, so nothing moves.
    expect(keyMove('D major', 'A major')).toEqual({ semitones: 0, exact: -5 });
    expect(keyMove('C major', 'E major').semitones).toBe(-1);
    expect(keyMove('C major', 'F# major').semitones).toBe(1);
  });
  it('never moves more than 2 semitones, for every pair of keys', () => {
    const names = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
    for (const a of names)
      for (const b of names)
        for (const ma of ['major', 'minor'])
          for (const mb of ['major', 'minor']) {
            const move = keyMove(`${a} ${ma}`, `${b} ${mb}`);
            expect(Math.abs(move.semitones)).toBeLessThanOrEqual(2);
            // After the move the keys go together.
            expect(
              keysMatch(
                { key: `${a} ${ma}`, semitones: move.semitones },
                { key: `${b} ${mb}`, semitones: 0 }
              )
            ).toBe(true);
          }
  });
  it('says nothing when a key is unknown', () => {
    expect(keyMove(null, 'A minor')).toBe(null);
  });
});

describe('keysMatch', () => {
  it('is true for the same key, its relative, and a fifth either way', () => {
    expect(keysMatch({ key: 'A minor' }, { key: 'C major' })).toBe(true);
    expect(keysMatch({ key: 'C major' }, { key: 'G major' })).toBe(true);
    expect(keysMatch({ key: 'C major' }, { key: 'F major' })).toBe(true);
  });
  it('is false otherwise, and when a key is unknown', () => {
    expect(keysMatch({ key: 'C major' }, { key: 'D major' })).toBe(false);
    expect(keysMatch({ key: 'C major' }, { key: 'F# major' })).toBe(false);
    expect(keysMatch({ key: 'C major' }, { key: null })).toBe(false);
  });
  it('counts the semitones each song is already moved by', () => {
    expect(keysMatch({ key: 'G minor', semitones: 2 }, { key: 'A minor', semitones: 0 })).toBe(
      true
    );
  });
});

describe('lineUpBeat', () => {
  const song = (songBeat, beatsPerBar = 4, steady = true) => ({ songBeat, beatsPerBar, steady });
  it('moves by the least that puts bar on bar', () => {
    expect(lineUpBeat(song(10.3), song(33))).toEqual({
      songBeat: expect.closeTo(9, 9),
      by: expect.closeTo(-1.3, 9),
    });
    expect(lineUpBeat(song(8), song(17.5)).by).toBeCloseTo(1.5, 9);
  });
  it('never moves more than half a bar', () => {
    for (let a = 0; a < 16; a += 0.37)
      for (let b = 0; b < 16; b += 0.41) {
        const r = lineUpBeat(song(a), song(b));
        expect(Math.abs(r.by)).toBeLessThanOrEqual(2 + 1e-9);
        const bars = (b - r.songBeat) / 4;
        expect(Math.abs(bars - Math.round(bars))).toBeCloseTo(0, 9);
      }
  });
  it('lines up beats only when the songs count differently', () => {
    expect(lineUpBeat(song(10.3, 3), song(33, 4)).by).toBeCloseTo(-0.3, 9);
  });
  it('refuses a song whose beat is not steady', () => {
    expect(lineUpBeat(song(1, 4, false), song(2))).toBe(null);
    expect(lineUpBeat(song(1), song(2, 4, false))).toBe(null);
  });
});

describe('lineUpReading', () => {
  const s = (bpm, songBeat, beatsPerBar = 4) => ({ bpm, songBeat, beatsPerBar });
  it('names the faster song first', () => {
    expect(lineUpReading(s(92, 0), s(104, 0))).toEqual({ linedUp: false, faster: 1, bpm: 12 });
  });
  it('then how far apart the bars are', () => {
    expect(lineUpReading(s(92, 8), s(92, 14))).toEqual({ linedUp: false, beatsApart: 2 });
  });
  it('is lined up within 20 ms on the same beat of the bar', () => {
    expect(lineUpReading(s(120, 8), s(120.05, 16.03))).toEqual({ linedUp: true });
    expect(lineUpReading(s(120, 8), s(120, 16.05)).linedUp).toBe(false);
  });
});

describe('quieter', () => {
  it('moves the song the room hears less of; a tie moves song 2', () => {
    expect(quieter(0.2, 0.9)).toBe(0);
    expect(quieter(0.9, 0.2)).toBe(1);
    expect(quieter(0.5, 0.5)).toBe(1);
  });
});

describe('tempoTimes', () => {
  it('counts double or half time only when that is nearer', () => {
    expect(tempoTimes(120, 120)).toBe(1);
    expect(tempoTimes(100, 128)).toBe(1);
    expect(tempoTimes(170, 86)).toBe(2);
    expect(tempoTimes(62, 124)).toBe(0.5);
    // Exactly between the two: the plain reading wins.
    expect(tempoTimes(100, 100 * Math.SQRT2)).toBe(1);
  });
});
