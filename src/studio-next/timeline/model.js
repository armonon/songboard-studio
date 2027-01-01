// The timeline's data and every edit to it. Plain objects in, plain objects out:
// an edit never changes what it was given, so undo is keeping the old one.
//
// project: {
//   beatsPerBar, lengthBeats,
//   tempo: [{ beat, bpm }],
//   tracks: [{ id, name, kind, stem, muted, solo, blocks: [block], takes?: takes }],
//   sections: [{ id, name, start }],
//   loop: { start, end } | null,
// }
// block: { id, start, length (beats), sourceId, offset (seconds into the source),
//          gain (dB), fadeIn, fadeOut (beats), repeat (beats in one pass, 0 = none) }
// takes: { list: [{ id, n, sourceId, start, length (beats), offset (seconds) }],
//          pick: [{ start, end (beats), takeId }] }   sorted, never overlapping

import { tempoMap, clamp } from './grid.js';

export const MIN_BEATS = 1 / 16;
export const GAIN_MIN = -60;
export const GAIN_MAX = 12;
export const CROSSFADE_SECONDS = 0.012;

let counter = 0;
export const newId = (stem) => `${stem}-${Date.now().toString(36)}-${(counter += 1)}`;

export const block = (fields) => ({
  id: newId('b'),
  start: 0,
  length: 4,
  sourceId: null,
  offset: 0,
  gain: 0,
  fadeIn: 0,
  fadeOut: 0,
  repeat: 0,
  phase: 0, // beats into its pass where a pattern block begins
  ...fields,
});

export const findBlock = (project, id) => {
  for (const [trackIndex, track] of project.tracks.entries()) {
    const found = track.blocks.find((b) => b.id === id);
    if (found) return { block: found, track, trackIndex };
  }
  return null;
};

const byStart = (a, b) => a.start - b.start;

// The song grows, in whole bars, to hold what an edit put past its end.
const grow = (project, end) => {
  if (!(end > project.lengthBeats + 1e-9)) return project;
  const bpb = project.beatsPerBar;
  return { ...project, lengthBeats: Math.ceil(end / bpb - 1e-9) * bpb };
};

// Rebuilds only the tracks the edit touches, so an unchanged track keeps its
// identity and is not drawn or listed again.
const mapTracks = (project, change) => {
  let changed = false;
  const tracks = project.tracks.map((track, index) => {
    const next = change(track, index);
    if (next !== track) changed = true;
    return next;
  });
  return changed ? { ...project, tracks } : project;
};

const mapBlocks = (project, ids, change) =>
  mapTracks(project, (track) => {
    if (!track.blocks.some((b) => ids.has(b.id))) return track;
    return { ...track, blocks: track.blocks.flatMap((b) => (ids.has(b.id) ? change(b) : b)) };
  });

export const moveBlocks = (project, ids, beats, rows = 0) => {
  const chosen = [];
  project.tracks.forEach((track, index) => {
    for (const b of track.blocks) if (ids.has(b.id)) chosen.push({ b, index });
  });
  if (!chosen.length) return project;
  // The group moves as one: the earliest block and the outermost rows set the limit.
  const dBeat = Math.max(beats, -Math.min(...chosen.map((c) => c.b.start)));
  let dRow = clamp(
    rows,
    -Math.min(...chosen.map((c) => c.index)),
    project.tracks.length - 1 - Math.max(...chosen.map((c) => c.index))
  );
  // A block stays among tracks of its own lane: a beat pattern cannot go on the bass.
  const lane = (index) => project.tracks[index].lane;
  if (chosen.some((c) => lane(c.index + dRow) !== lane(c.index))) dRow = 0;
  if (!dBeat && !dRow) return project;
  const moved = new Map();
  for (const { b, index } of chosen) {
    const to = index + dRow;
    moved.set(to, [...(moved.get(to) ?? []), { ...b, start: b.start + dBeat }]);
  }
  const next = mapTracks(project, (track, index) => {
    const keeps = track.blocks.filter((b) => !ids.has(b.id));
    const gains = moved.get(index) ?? [];
    if (keeps.length === track.blocks.length && !gains.length) return track;
    return { ...track, blocks: [...keeps, ...gains].sort(byStart) };
  });
  return grow(next, Math.max(...chosen.map(({ b }) => b.start + dBeat + b.length)));
};

// How far into its source a block is after `beats` of it have gone by.
const offsetAfter = (tempo, b, beats) => {
  if (b.repeat > 0) return b.offset;
  return b.offset + tempo.secondsAt(b.start + beats) - tempo.secondsAt(b.start);
};

const clampFades = (b) => {
  const fadeIn = clamp(b.fadeIn, 0, b.length);
  return { ...b, fadeIn, fadeOut: clamp(b.fadeOut, 0, b.length - fadeIn) };
};

// Moves one end of a block to `beat`. It cannot reach before the start of its
// source, past its end (`sourceSeconds`), or past its own other end.
export const trimBlock = (project, id, edge, beat, sourceSeconds = () => Infinity) => {
  const found = findBlock(project, id);
  if (!found) return project;
  const b = found.block;
  const tempo = tempoMap(project.tempo);
  const end = b.start + b.length;
  let next;
  if (edge === 'start') {
    let start = clamp(beat, 0, end - MIN_BEATS);
    if (b.repeat <= 0) {
      const earliest = tempo.beatAt(Math.max(0, tempo.secondsAt(b.start) - b.offset));
      start = Math.max(start, earliest);
    }
    const offset =
      b.repeat > 0
        ? b.offset
        : Math.max(0, b.offset + tempo.secondsAt(start) - tempo.secondsAt(b.start));
    const phase =
      b.repeat > 0 ? (((b.phase + start - b.start) % b.repeat) + b.repeat) % b.repeat : 0;
    next = { ...b, start, length: end - start, offset, phase };
  } else {
    let stop = Math.max(beat, b.start + MIN_BEATS);
    if (b.repeat <= 0) {
      const room = sourceSeconds(b.sourceId) - b.offset;
      if (Number.isFinite(room))
        stop = Math.min(stop, tempo.beatAt(tempo.secondsAt(b.start) + room));
    }
    next = { ...b, length: stop - b.start };
  }
  if (next.start === b.start && next.length === b.length) return project;
  const trimmed = mapBlocks(project, new Set([id]), () => clampFades(next));
  return grow(trimmed, next.start + next.length);
};

// Cuts every chosen block that `beat` falls inside (or every block under it when
// none is chosen). The left part keeps the id and the fade in.
export const splitBlocks = (project, ids, beat) => {
  const tempo = tempoMap(project.tempo);
  const inside = (b) => beat > b.start + MIN_BEATS && beat < b.start + b.length - MIN_BEATS;
  const all = !ids.size;
  return mapTracks(project, (track) => {
    if (!track.blocks.some((b) => (all || ids.has(b.id)) && inside(b))) return track;
    const blocks = track.blocks.flatMap((b) => {
      if (!(all || ids.has(b.id)) || !inside(b)) return b;
      const first = beat - b.start;
      return [
        clampFades({ ...b, length: first, fadeOut: 0 }),
        clampFades({
          ...b,
          id: newId('b'),
          start: beat,
          length: b.length - first,
          offset: offsetAfter(tempo, b, first),
          // A pattern cut part way through picks up where it was.
          phase: b.repeat > 0 ? (b.phase + first) % b.repeat : 0,
          fadeIn: 0,
        }),
      ];
    });
    return { ...track, blocks: blocks.sort(byStart) };
  });
};

export const setFade = (project, id, side, beats) => {
  const found = findBlock(project, id);
  if (!found) return project;
  const b = found.block;
  const other = side === 'fadeIn' ? b.fadeOut : b.fadeIn;
  const value = clamp(beats, 0, b.length - other);
  if (value === b[side]) return project;
  return mapBlocks(project, new Set([id]), () => ({ ...b, [side]: value }));
};

export const addGain = (project, ids, db) =>
  mapBlocks(project, ids, (b) => ({ ...b, gain: clamp(b.gain + db, GAIN_MIN, GAIN_MAX) }));

export const deleteBlocks = (project, ids) => mapBlocks(project, ids, () => []);

// Copies the chosen blocks to just after the last of them, keeping their spacing.
// Returns the copies' ids so they can be chosen.
export const duplicateBlocks = (project, ids) => {
  const chosen = project.tracks.flatMap((t) => t.blocks.filter((b) => ids.has(b.id)));
  if (!chosen.length) return { project, ids };
  const from = Math.min(...chosen.map((b) => b.start));
  const to = Math.max(...chosen.map((b) => b.start + b.length));
  const copies = new Set();
  const next = mapTracks(project, (track) => {
    const own = track.blocks.filter((b) => ids.has(b.id));
    if (!own.length) return track;
    const made = own.map((b) => {
      const copy = { ...b, id: newId('b'), start: b.start + (to - from) };
      copies.add(copy.id);
      return copy;
    });
    return { ...track, blocks: [...track.blocks, ...made].sort(byStart) };
  });
  const end = to + (to - from);
  return {
    project: end > next.lengthBeats ? { ...next, lengthBeats: end } : next,
    ids: copies,
  };
};

// Plays a block `times` over. A block that was not a pattern becomes one.
export const repeatBlock = (project, id, times) => {
  const found = findBlock(project, id);
  if (!found) return project;
  const b = found.block;
  const pass = b.repeat > 0 ? b.repeat : b.length;
  const length = pass * clamp(Math.round(times), 1, 999);
  if (length === b.length) return project;
  const next = mapBlocks(project, new Set([id]), () => clampFades({ ...b, repeat: pass, length }));
  const end = b.start + length;
  return end > next.lengthBeats ? { ...next, lengthBeats: end } : next;
};

export const timesRepeated = (b) => (b.repeat > 0 ? b.length / b.repeat : 1);

export const setTrack = (project, trackId, fields) =>
  mapTracks(project, (t) => (t.id === trackId ? { ...t, ...fields } : t));

export const setLoop = (project, start, end) => {
  if (start === null) return { ...project, loop: null };
  const low = Math.max(0, Math.min(start, end));
  const high = Math.min(project.lengthBeats, Math.max(start, end));
  if (high - low < MIN_BEATS) return project.loop ? { ...project, loop: null } : project;
  if (project.loop?.start === low && project.loop?.end === high) return project;
  return { ...project, loop: { start: low, end: high } };
};

export const sectionSpan = (project, index) => {
  const section = project.sections[index];
  const next = project.sections[index + 1];
  return [section.start, next ? next.start : project.lengthBeats];
};

// ── Sections ─────────────────────────────────────────────────────────────────
// A section runs from its start to the next one's, so moving or adding one is
// moving a boundary. They start on bars.

const onBar = (project, beat) =>
  clamp(Math.round(beat / project.beatsPerBar), 0, project.lengthBeats / project.beatsPerBar - 1) *
  project.beatsPerBar;

export const addSection = (project, beat, name) => {
  const bpb = project.beatsPerBar;
  const start = onBar(project, Math.floor(beat / bpb) * bpb);
  if (project.sections.some((s) => s.start === start)) return project;
  const sections = [...project.sections, { id: newId('s'), name, start }].sort(byStart);
  return { ...project, sections };
};

export const renameSection = (project, id, name) => {
  const clean = name.trim();
  const old = project.sections.find((s) => s.id === id);
  if (!clean || !old || old.name === clean) return project;
  return {
    ...project,
    sections: project.sections.map((s) => (s === old ? { ...s, name: clean } : s)),
  };
};

export const moveSection = (project, id, beat) => {
  const index = project.sections.findIndex((s) => s.id === id);
  const section = project.sections[index];
  if (!section) return project;
  const bpb = project.beatsPerBar;
  const before = project.sections[index - 1];
  const after = project.sections[index + 1];
  const start = clamp(
    onBar(project, beat),
    before ? before.start + bpb : 0,
    after ? after.start - bpb : project.lengthBeats - bpb
  );
  if (start === section.start) return project;
  return {
    ...project,
    sections: project.sections.map((s) => (s === section ? { ...s, start } : s)),
  };
};

export const deleteSection = (project, id) =>
  project.sections.some((s) => s.id === id)
    ? { ...project, sections: project.sections.filter((s) => s.id !== id) }
    : project;

// ── Takes ────────────────────────────────────────────────────────────────────

// Uses `takeId` between two beats: what was picked there before gives way.
export const pickTake = (project, trackId, takeId, start, end) =>
  mapTracks(project, (track) => {
    if (track.id !== trackId || !track.takes) return track;
    const take = track.takes.list.find((t) => t.id === takeId);
    if (!take) return track;
    const from = Math.max(Math.min(start, end), take.start);
    const to = Math.min(Math.max(start, end), take.start + take.length);
    if (to - from < MIN_BEATS) return track;
    const kept = track.takes.pick.flatMap((p) => {
      const parts = [];
      if (p.start < from) parts.push({ ...p, end: Math.min(p.end, from) });
      if (p.end > to) parts.push({ ...p, start: Math.max(p.start, to) });
      return parts;
    });
    const pick = joinSame([...kept, { start: from, end: to, takeId }].sort(byStart));
    return { ...track, takes: { ...track.takes, pick } };
  });

const joinSame = (pick) =>
  pick.reduce((out, p) => {
    const last = out.at(-1);
    if (last && last.takeId === p.takeId && p.start - last.end < 1e-9) {
      out[out.length - 1] = { ...last, end: p.end };
    } else out.push(p);
    return out;
  }, []);

// Moves the join before pick `index`. Each side keeps at least a little, and
// neither take is stretched past what it holds.
export const moveJoin = (project, trackId, index, beat) =>
  mapTracks(project, (track) => {
    if (track.id !== trackId || !track.takes) return track;
    const pick = track.takes.pick;
    const left = pick[index - 1];
    const right = pick[index];
    if (!left || !right) return track;
    const takeOf = (p) => track.takes.list.find((t) => t.id === p.takeId);
    const leftTake = takeOf(left);
    const rightTake = takeOf(right);
    const at = clamp(
      beat,
      Math.max(left.start + MIN_BEATS, rightTake.start),
      Math.min(right.end - MIN_BEATS, leftTake.start + leftTake.length)
    );
    if (at === right.start && at === left.end) return track;
    const next = [...pick];
    next[index - 1] = { ...left, end: at };
    next[index] = { ...right, start: at };
    return { ...track, takes: { ...track.takes, pick: next } };
  });

export const deleteTake = (project, trackId, takeId) =>
  mapTracks(project, (track) => {
    if (track.id !== trackId || !track.takes) return track;
    const list = track.takes.list.filter((t) => t.id !== takeId);
    if (list.length === track.takes.list.length) return track;
    const pick = track.takes.pick.filter((p) => p.takeId !== takeId);
    return { ...track, takes: { list, pick } };
  });

// The pick as blocks to play: where two parts meet, each runs half a crossfade
// past the join, one fading out as the other fades in.
export const pickToBlocks = (project, track, seconds = CROSSFADE_SECONDS) => {
  if (!track.takes) return [];
  const tempo = tempoMap(project.tempo);
  const { list, pick } = track.takes;
  const half = (beat) =>
    (tempo.beatAt(tempo.secondsAt(beat) + seconds / 2) -
      tempo.beatAt(tempo.secondsAt(beat) - seconds / 2)) /
    2;
  return pick.map((p, i) => {
    const take = list.find((t) => t.id === p.takeId);
    const joinedLeft = i > 0 && Math.abs(pick[i - 1].end - p.start) < 1e-9;
    const joinedRight = i < pick.length - 1 && Math.abs(pick[i + 1].start - p.end) < 1e-9;
    const start = Math.max(take.start, joinedLeft ? p.start - half(p.start) : p.start);
    const end = Math.min(take.start + take.length, joinedRight ? p.end + half(p.end) : p.end);
    return {
      id: `${track.id}-pick-${i}`,
      start,
      length: end - start,
      sourceId: take.sourceId,
      offset: take.offset + tempo.secondsAt(start) - tempo.secondsAt(take.start),
      gain: 0,
      fadeIn: joinedLeft ? half(p.start) * 2 : 0,
      fadeOut: joinedRight ? half(p.end) * 2 : 0,
      repeat: 0,
    };
  });
};

// ── Undo ─────────────────────────────────────────────────────────────────────

export const UNDO_STEPS = 200;

export const history = (project) => ({ past: [], now: project, future: [] });

export const commit = (h, project) =>
  project === h.now
    ? h
    : { past: [...h.past.slice(1 - UNDO_STEPS), h.now], now: project, future: [] };

export const undo = (h) =>
  h.past.length
    ? { past: h.past.slice(0, -1), now: h.past.at(-1), future: [h.now, ...h.future] }
    : h;

export const redo = (h) =>
  h.future.length ? { past: [...h.past, h.now], now: h.future[0], future: h.future.slice(1) } : h;

// Live clip settings stay on the block, so all edits pass through shell history.
export const setLiveBlock = (project, id, fields) =>
  mapBlocks(project, new Set([id]), (b) => {
    if (!b.live) return b;
    return { ...b, live: { ...b.live, ...fields } };
  });
