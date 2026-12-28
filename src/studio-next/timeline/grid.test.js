import { describe, expect, it } from 'vitest';
import * as grid from './grid.js';

const size = {
  width: 1000,
  height: 500,
  contentHeight: 900,
  lengthBeats: 7200,
  bpm: 120,
  sampleRate: 48000,
};

describe('tempo map', () => {
  const map = grid.tempoMap([
    { beat: 0, bpm: 120 },
    { beat: 8, bpm: 60 },
  ]);
  it('goes from beats to seconds and back across a change', () => {
    expect(map.secondsAt(8)).toBe(4);
    expect(map.secondsAt(10)).toBe(6);
    expect(map.beatAt(6)).toBe(10);
    expect(map.bpmAt(7.9)).toBe(120);
    expect(map.bpmAt(8)).toBe(60);
  });
});

describe('the view', () => {
  it('zooms from the whole song to single samples, holding the beat under the pointer', () => {
    const out = grid.fitView({ pxPerBeat: 0, scrollBeat: 50, scrollY: -4 }, size);
    expect(out).toEqual({ pxPerBeat: 1000 / 7200, scrollBeat: 0, scrollY: 0 });
    const start = { pxPerBeat: 10, scrollBeat: 100, scrollY: 0 };
    const zoomed = grid.zoomAt(start, 250, 4, size);
    expect(grid.beatOf(zoomed, 250)).toBeCloseTo(125, 9);
    const deepest = grid.zoomAt(start, 0, 1e12, size);
    // Eight pixels to a sample.
    expect(deepest.pxPerBeat / (48000 / 2)).toBeCloseTo(8, 9);
  });

  it('snaps, and counts bars as people do', () => {
    expect(grid.snapTo(5.4, grid.snapBeats('bar', 4))).toBe(4);
    expect(grid.snapTo(5.4, grid.snapBeats('beat', 4))).toBe(5);
    expect(grid.snapTo(5.4, grid.snapBeats('off', 4))).toBe(5.4);
    expect(grid.barRange(32, 16, 4)).toEqual([9, 12]);
  });

  it('never crowds the bar numbers', () => {
    for (const pxPerBeat of [0.14, 1, 10, 100]) {
      const marks = grid.rulerMarks({ pxPerBeat, scrollBeat: 0, scrollY: 0 }, 1000, 4);
      const labelled = marks.filter((m) => m.label);
      for (let i = 1; i < labelled.length; i += 1) {
        expect(labelled[i].x - labelled[i - 1].x).toBeGreaterThanOrEqual(28);
      }
      expect(marks.length).toBeLessThan(100);
    }
  });

  it('follows the playhead a screen at a time', () => {
    const view = { pxPerBeat: 10, scrollBeat: 0, scrollY: 0 };
    expect(grid.followView(view, 50, size)).toBe(view);
    expect(grid.followView(view, 95, size).scrollBeat).toBe(85);
  });
});
