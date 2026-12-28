import { describe, expect, it } from 'vitest';
import { blocksInBox, headerHeight, hitTest, layoutRows, visibleRows } from './layout.js';
import { longProject, takesProject } from './generate.js';

const metrics = { row: 56, sections: 26, gap: 2, ruler: 22 };
const view = { pxPerBeat: 10, scrollBeat: 0, scrollY: 0 };
const { project } = takesProject();
const at = (beat, rowIndex, layout) => ({
  x: beat * 10,
  y: headerHeight(metrics) + layout.rows[rowIndex].y + layout.rows[rowIndex].h / 2,
});
const hit = (layout, point) => hitTest({ project, layout, metrics, view, ...point });

describe('rows', () => {
  it('draws only the rows in the window, however many tracks there are', () => {
    const long = longProject({ tracks: 200, minutes: 1 }).project;
    const layout = layoutRows(long, new Set(), metrics);
    const shown = visibleRows(layout, 3000, 600);
    expect(shown.length).toBeLessThanOrEqual(12);
    expect(shown[0].y + shown[0].h).toBeGreaterThanOrEqual(3000);
  });

  it('adds the take rows of an opened track', () => {
    const open = layoutRows(project, new Set(['vocal']), metrics);
    expect(open.rows.slice(0, 7).map((r) => r.type)).toEqual([
      'track',
      'take',
      'take',
      'take',
      'take',
      'pick',
      'track',
    ]);
  });
});

describe('what is under a point', () => {
  const layout = layoutRows(project, new Set(['vocal']), metrics);
  it('knows sections, ruler, blocks, lanes, takes and joins', () => {
    expect(hit(layout, { x: 200, y: 10 })).toMatchObject({ zone: 'section', index: 1 });
    expect(hit(layout, { x: 200, y: 40 })).toMatchObject({ zone: 'ruler', beat: 20 });
    expect(hit(layout, at(20, 0, layout))).toMatchObject({
      zone: 'block',
      block: { id: 'vocal-5' },
    });
    expect(hit(layout, at(4, 0, layout))).toMatchObject({ zone: 'lane' });
    expect(hit(layout, at(20, 1, layout))).toMatchObject({ zone: 'take', take: { id: 'take-1' } });
    expect(hit(layout, at(24, 5, layout))).toMatchObject({ zone: 'join', index: 1 });
  });

  it('finds the round handle at the end of a pattern', () => {
    const beat = project.tracks.findIndex((t) => t.id === 'beat');
    const closed = layoutRows(project, new Set(), metrics);
    expect(hit(closed, at(64, beat, closed))).toMatchObject({ zone: 'repeat' });
  });

  it('boxes blocks across tracks', () => {
    const closed = layoutRows(project, new Set(), metrics);
    const found = blocksInBox(closed, view, metrics, { x0: 170, y0: 60, x1: 190, y1: 130 });
    expect([...found].sort()).toEqual(['guitar-1', 'vocal-5']);
  });
});
