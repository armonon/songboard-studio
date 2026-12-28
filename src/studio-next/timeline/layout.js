// Rows down the timeline and what is under a point. Rows are virtual: only the
// ones in the window are drawn, however many tracks there are.
import { sectionSpan } from './model.js';
import { beatOf, xOf } from './grid.js';

export const ROW_GAP = 4;
export const PART_BARS = 2; // a tap on a take uses one Part

// metrics: { row, sections, gap, ruler }. y is measured from the first row.
export const layoutRows = (project, open, metrics) => {
  const rows = [];
  let y = 0;
  const add = (row, h) => {
    rows.push({ ...row, y, h });
    y += h + ROW_GAP;
  };
  project.tracks.forEach((track, index) => {
    add({ type: 'track', key: track.id, track, index }, metrics.row);
    if (!track.takes || !open.has(track.id)) return;
    const h = Math.max(30, Math.round(metrics.row * 0.8));
    for (const take of track.takes.list)
      add({ type: 'take', key: `${track.id}/${take.id}`, track, index, take }, h);
    add({ type: 'pick', key: `${track.id}/pick`, track, index }, metrics.row);
  });
  return { rows, height: Math.max(0, y - ROW_GAP) };
};

export const headerHeight = (metrics) => metrics.sections + metrics.gap + metrics.ruler;

export const visibleRows = (layout, scrollY, height) => {
  const { rows } = layout;
  let low = 0;
  let high = rows.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (rows[mid].y + rows[mid].h < scrollY) low = mid + 1;
    else high = mid;
  }
  let end = low;
  while (end < rows.length && rows[end].y < scrollY + height) end += 1;
  return rows.slice(low, end);
};

// Pattern blocks with nothing right after them wear the round repeat handle.
export const repeatEnds = (track) => {
  if (!track.blocks.some((b) => b.repeat > 0)) return [];
  const at = (beat) => Math.round(beat * 1e6);
  const starts = new Set(track.blocks.map((b) => at(b.start)));
  return track.blocks.filter((b) => b.repeat > 0 && !starts.has(at(b.start + b.length)));
};

const topBlock = (blocks, beat) => {
  // Later in the list is drawn on top.
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    const b = blocks[i];
    if (beat >= b.start && beat < b.start + b.length) return b;
  }
  return null;
};

export const hitTest = ({ project, layout, metrics, view, x, y, slack = 8 }) => {
  const beat = beatOf(view, x);
  if (y < metrics.sections) {
    const index = project.sections.findIndex((_, i) => {
      const [from, to] = sectionSpan(project, i);
      return beat >= from && beat < to;
    });
    // A section's left edge is where it starts: that is what moves.
    const edge = project.sections.findIndex((s) => Math.abs(xOf(view, s.start) - x) <= slack);
    if (edge >= 0) return { zone: 'section-edge', index: edge, beat };
    return index < 0 ? { zone: 'ruler', beat } : { zone: 'section', index, beat };
  }
  if (y < headerHeight(metrics)) return { zone: 'ruler', beat };
  const down = y - headerHeight(metrics) + view.scrollY;
  const row = layout.rows.find((r) => down >= r.y && down < r.y + r.h);
  if (!row) return { zone: 'empty', beat };
  if (row.type === 'take') return { zone: 'take', beat, row, take: row.take, track: row.track };
  if (row.type === 'pick') {
    const pick = row.track.takes.pick;
    for (let i = 1; i < pick.length; i += 1) {
      if (
        Math.abs(pick[i - 1].end - pick[i].start) < 1e-9 &&
        Math.abs(xOf(view, pick[i].start) - x) <= slack
      ) {
        return { zone: 'join', beat, row, track: row.track, index: i };
      }
    }
    return { zone: 'pick', beat, row, track: row.track };
  }
  const handle = repeatEnds(row.track).find(
    (b) => Math.abs(xOf(view, b.start + b.length) - x) <= Math.max(slack, 12)
  );
  if (handle && Math.abs(down - (row.y + row.h / 2)) <= Math.max(slack, 12)) {
    return { zone: 'repeat', beat, row, track: row.track, block: handle };
  }
  const found = topBlock(row.track.blocks, beat);
  if (found) return { zone: 'block', beat, row, track: row.track, block: found };
  return { zone: 'lane', beat, row, track: row.track };
};

// Blocks a dragged box touches.
export const blocksInBox = (layout, view, metrics, box) => {
  const from = beatOf(view, Math.min(box.x0, box.x1));
  const to = beatOf(view, Math.max(box.x0, box.x1));
  const top = Math.min(box.y0, box.y1) - headerHeight(metrics) + view.scrollY;
  const bottom = Math.max(box.y0, box.y1) - headerHeight(metrics) + view.scrollY;
  const ids = new Set();
  for (const row of layout.rows) {
    if (row.type !== 'track' || row.y + row.h < top || row.y > bottom) continue;
    for (const b of row.track.blocks) {
      if (b.start < to && b.start + b.length > from) ids.add(b.id);
    }
  }
  return ids;
};
