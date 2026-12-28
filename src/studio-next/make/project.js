// What Make holds, and every change to it, as plain data. No sound and no screen here.
//
// A beat cell is { v: how hard 0..1, off: beats late (negative: early) } or null. A hit put in
// with a press has off 0 and follows the grid and the swing; a hit that was played keeps the
// time it was played at (off) until Tidy timing sets it to 0. `played` remembers it.
import { SCALES } from '../instruments/instrumentProtocol.js';
import { degreeNote, starterBass } from '../instruments/starterNotes.js';

export const PADS = 16;
export const MAX_STEPS = 64;
export const BAR_STEPS = 16;
export const STEP_BEATS = 0.25;
export const LETTERS = ['A', 'B', 'C', 'D'];
export const HARD = 0.9;
export const SOFT = 0.5;
export const isSoft = (v) => v < 0.7;
/** Pads as they sit on the screen, top row first; the step grid lists sounds in this order. */
export const PAD_ORDER = [12, 13, 14, 15, 8, 9, 10, 11, 4, 5, 6, 7, 0, 1, 2, 3];
/** Snap choices in beats; 0 is off. */
export const SNAPS = [0.25, 0.5, 0];

/** Presets that play one note at a time: a chord cannot sound on them. */
export const ONE_NOTE_SOUNDS = [0, 1, 2, 6];
export const chordable = (track) => !ONE_NOTE_SOUNDS.includes(track.sound);
/** The project as one track sees it: no chord help on a one-note sound. */
export const forTrack = (project, track) =>
  chordable(track) ? project : { ...project, chords: false };

export const scaleOf = (project) => (project.mode === 'major' ? 0 : 1);
export const emptyCells = () => Array.from({ length: PADS }, () => Array(MAX_STEPS).fill(null));
const emptyVariation = (bars = 2) => ({ bars, cells: emptyCells() });
// The starter kit's kick sits 3 dB back, as the approved picture shows it.
const defaultPads = () =>
  Array.from({ length: PADS }, (_, i) => ({ level: i === 0 ? -3 : 0, tune: 0, sound: null }));

// The starter beat of the approved picture: two bars, the second with one hit more.
const STARTER = {
  0: '2000002020000000',
  1: '0000200000002001',
  2: '1020102010201020',
  3: '0000000000000002',
  4: '0000200000002000',
  5: '0001000000100000',
  10: '0101010101010101',
  12: '0000000100000200',
};

export function starterCells() {
  const cells = emptyCells();
  for (const [pad, row] of Object.entries(STARTER))
    for (let step = 0; step < 2 * BAR_STEPS; step += 1) {
      const level = Number(row[step % BAR_STEPS]);
      if (level) cells[pad][step] = { v: level === 2 ? HARD : SOFT, off: 0 };
    }
  cells[0][BAR_STEPS + 10] = { v: SOFT, off: 0 };
  return cells;
}

// Chords over four bars as the picture draws them: [degree of the key, sixteenth, length].
const STARTER_KEYS = [
  [0, 0, 8],
  [2, 0, 8],
  [4, 0, 8],
  [7, 8, 4],
  [9, 12, 4],
  [3, 16, 8],
  [5, 16, 8],
  [7, 16, 8],
  [10, 24, 3],
  [9, 28, 4],
  [1, 32, 8],
  [3, 32, 8],
  [5, 32, 8],
  [8, 40, 6],
  [4, 48, 12],
  [6, 48, 12],
  [7, 48, 12],
];

export function starterKeys(key, scale) {
  return STARTER_KEYS.map(([degree, at, length]) => ({
    note: degreeNote(key, scale, degree, 36),
    beat: at / 4,
    length: length / 4,
    velocity: 0.6,
  }));
}

/** The part a bass or keys track can be started from. */
export const starterNotes = (project, id) =>
  (id === 'bass' ? starterBass : starterKeys)(project.key, scaleOf(project));

export function newProject({ key = 9, mode = 'minor', tempo = 92, name = '' } = {}) {
  return {
    name,
    tempo,
    key,
    mode,
    swing: 56,
    snap: 0.25,
    click: false,
    loop: true,
    countIn: 1,
    countAlways: false,
    scaleLock: true,
    chords: false,
    tracks: [
      {
        id: 'beat',
        kind: 'beat',
        kit: 0,
        pads: defaultPads(),
        chain: null, // null: the chosen variation loops; else the letters that play in turn
        variations: [
          { bars: 2, cells: starterCells() },
          emptyVariation(),
          emptyVariation(),
          emptyVariation(),
        ],
        chosen: 0,
      },
      // Bass and keys start silent: a new project plays the starter beat and nothing else.
      { id: 'bass', kind: 'notes', sound: 0, bars: 4, notes: [] },
      { id: 'keys', kind: 'notes', sound: 3, bars: 4, notes: [] },
    ],
  };
}

export const trackOf = (project, id) => project.tracks.find((t) => t.id === id);
export const withTrack = (project, id, change) => ({
  ...project,
  tracks: project.tracks.map((t) => (t.id === id ? { ...t, ...change(t) } : t)),
});

/** The variations that play, in order. */
export const chainOf = (track) => (track.chain?.length ? track.chain : [track.chosen]);
export const variationBeats = (v) => v.bars * 4;
export const beatLoopBeats = (track) =>
  chainOf(track).reduce((sum, i) => sum + variationBeats(track.variations[i]), 0);

const gcd = (a, b) => (b ? gcd(b, a % b) : a);
/** The transport's loop: long enough that every track comes round whole. */
export const loopBeats = (project) =>
  project.tracks.reduce((all, t) => {
    const own = t.kind === 'beat' ? beatLoopBeats(t) : t.bars * 4;
    return (all / gcd(all, own)) * own;
  }, 4);

const editCell = (track, variation, pad, step, cell) => ({
  variations: track.variations.map((v, i) =>
    i !== variation
      ? v
      : {
          ...v,
          cells: v.cells.map((row, p) =>
            p === pad ? row.map((old, s) => (s === step ? cell : old)) : row
          ),
        }
  ),
});

export const setCell = (project, id, variation, pad, step, cell) =>
  withTrack(project, id, (t) => editCell(t, variation, pad, step, cell));

export const toggleStep = (project, id, variation, pad, step) => {
  const old = trackOf(project, id).variations[variation].cells[pad][step];
  return setCell(project, id, variation, pad, step, old ? null : { v: HARD, off: 0 });
};

export const setHardness = (project, id, variation, pad, step, v) => {
  const old = trackOf(project, id).variations[variation].cells[pad][step];
  const value = Math.round(Math.min(1, Math.max(0.05, v)) * 100) / 100;
  return setCell(project, id, variation, pad, step, { ...(old || { off: 0 }), v: value });
};

/** Which variation sounds at `beat` of the beat track's loop, and how far into it. */
export function placeInChain(track, beat) {
  const length = beatLoopBeats(track);
  let at = ((beat % length) + length) % length;
  for (const i of chainOf(track)) {
    const own = variationBeats(track.variations[i]);
    if (at < own) return { variation: i, beat: at };
    at -= own;
  }
  return { variation: chainOf(track)[0], beat: 0 };
}

/** A pad played while recording: it goes to the nearest step and keeps its own time. */
export function recordHit(project, id, pad, beat, velocity) {
  const track = trackOf(project, id);
  const place = placeInChain(track, beat);
  const variation = track.variations[place.variation];
  const steps = variation.bars * BAR_STEPS;
  const nearest = Math.round(place.beat / STEP_BEATS);
  const off = Math.round((place.beat - nearest * STEP_BEATS) * 10000) / 10000;
  const cell = { v: velocity, off, played: off };
  return setCell(project, id, place.variation, pad, nearest % steps, cell);
}

export const clearVariation = (project, id) =>
  withTrack(project, id, (t) => ({
    variations: t.variations.map((v, i) => (i === t.chosen ? { ...v, cells: emptyCells() } : v)),
  }));

export const isEmptyVariation = (v) =>
  v.cells.every((row) => row.slice(0, v.bars * BAR_STEPS).every((cell) => !cell));

export const setBars = (project, id, bars) =>
  withTrack(project, id, (t) =>
    t.kind === 'beat'
      ? {
          variations: t.variations.map((v, i) => {
            if (i !== t.chosen) return v;
            // A longer pattern starts as the shorter one repeated.
            const cells = v.cells.map((row) =>
              row.map((cell, s) => (s < v.bars * BAR_STEPS ? cell : row[s % (v.bars * BAR_STEPS)]))
            );
            return { bars, cells: bars > v.bars ? cells : v.cells };
          }),
        }
      : { bars }
  );

export const copyBar = (project, id, from, to) =>
  withTrack(project, id, (t) => ({
    variations: t.variations.map((v, i) =>
      i !== t.chosen
        ? v
        : {
            ...v,
            cells: v.cells.map((row) =>
              row.map((cell, s) =>
                s >= to * BAR_STEPS && s < (to + 1) * BAR_STEPS
                  ? row[from * BAR_STEPS + (s % BAR_STEPS)]
                  : cell
              )
            ),
          }
    ),
  }));

/** Puts a variation in, or takes it out of, the letters that play in turn. */
export const toggleInChain = (project, id, index) =>
  withTrack(project, id, (t) => {
    const now = new Set(chainOf(t));
    if (now.has(index) && now.size > 1) now.delete(index);
    else now.add(index);
    const chain = [...now].sort();
    return chain.length > 1 ? { chain } : { chain: null, chosen: chain[0] };
  });

/** Tidy timing: what was played moves onto the snap grid. What was played is remembered. */
export function tidy(project, id) {
  const grid = project.snap;
  if (!grid) return project;
  const every = Math.round(grid / STEP_BEATS);
  return withTrack(project, id, (t) => {
    if (t.kind === 'notes')
      return {
        notes: t.notes.map((n) => ({
          ...n,
          beat: (Math.round(n.beat / grid) * grid) % (t.bars * 4),
          length: Math.max(grid, Math.round(n.length / grid) * grid),
          played: n.played ?? { beat: n.beat, length: n.length },
        })),
      };
    return {
      variations: t.variations.map((v, i) => {
        if (i !== t.chosen) return v;
        const cells = emptyCells();
        const steps = v.bars * BAR_STEPS;
        v.cells.forEach((row, pad) =>
          row.forEach((cell, s) => {
            if (!cell) return;
            if (!cell.off && cell.played === undefined) {
              cells[pad][s] = cell; // put in with a press: it is where it was put
              return;
            }
            const to =
              s < steps ? (Math.round((s + cell.off / STEP_BEATS) / every) * every) % steps : s;
            const at = (to + steps) % steps;
            cells[pad][at] = { ...cell, off: 0, played: cell.played ?? cell.off };
          })
        );
        return { ...v, cells };
      }),
    };
  });
}

/** True when Tidy timing would move something. */
export function isLoose(project, id) {
  const grid = project.snap;
  if (!grid) return false;
  const t = trackOf(project, id);
  const off = (x) => Math.abs(x / grid - Math.round(x / grid)) > 1e-6;
  if (t.kind === 'notes') return t.notes.some((n) => off(n.beat) || off(n.length));
  const v = t.variations[t.chosen];
  return v.cells.some((row) =>
    row.some((cell, s) => cell && cell.played !== undefined && off(s * STEP_BEATS + cell.off))
  );
}

// ------------------------------------------------------------------------------ notes

export const inKey = (note, key, scale) => SCALES[scale].steps.includes((note - key + 120) % 12);

/** The nearest note of the key, the lower one when two are as near. */
export function lockNote(note, key, scale) {
  for (let d = 0; d < 7; d += 1)
    for (const candidate of [note - d, note + d])
      if (inKey(candidate, key, scale)) return candidate;
  return note;
}

/** The triad on a note of the key (chord help). */
export function triad(note, key, scale) {
  const { steps } = SCALES[scale];
  const root = lockNote(note, key, scale);
  const rel = root - key;
  const octave = Math.floor(rel / 12);
  const degree = steps.indexOf(rel - octave * 12);
  return [0, 2, 4].map((up) => degreeNote(key, scale, octave * steps.length + degree + up, 0));
}

/** The notes one press becomes. */
export function spell(project, note) {
  const scale = scaleOf(project);
  if (project.chords) return triad(note, project.key, scale);
  return [project.scaleLock ? lockNote(note, project.key, scale) : note];
}

/** The rows of the note view, highest first. Two octaves, more if a note lies outside. */
export function noteRows(project, track) {
  const scale = scaleOf(project);
  const low = (track.id === 'bass' ? 24 : 36) + project.key;
  let bottom = low;
  let top = low + 24;
  for (const n of track.notes) {
    while (n.note < bottom) bottom -= 12;
    while (n.note > top) top += 12;
  }
  const rows = [];
  for (let note = top; note >= bottom; note -= 1)
    if (
      !project.scaleLock ||
      inKey(note, project.key, scale) ||
      track.notes.some((n) => n.note === note)
    )
      rows.push(note);
  return rows;
}

const byTime = (a, b) => a.beat - b.beat || a.note - b.note;
export const addNotes = (project, id, notes) =>
  withTrack(project, id, (t) => ({
    notes: [
      ...t.notes.filter((o) => !notes.some((n) => n.note === o.note && n.beat === o.beat)),
      ...notes,
    ].sort(byTime),
  }));
export const changeNote = (project, id, index, change) =>
  withTrack(project, id, (t) => ({
    notes: t.notes.map((n, i) => (i === index ? { ...n, ...change } : n)),
  }));
export const removeNote = (project, id, index) =>
  withTrack(project, id, (t) => ({ notes: t.notes.filter((_, i) => i !== index) }));
export const clearNotes = (project, id) => withTrack(project, id, () => ({ notes: [] }));

/** A new project key: every note keeps its place in the key. */
export function setKey(project, key, mode) {
  const from = SCALES[scaleOf(project)].steps;
  const to = SCALES[mode === 'major' ? 0 : 1].steps;
  let shift = (key - project.key + 12) % 12;
  if (shift > 6) shift -= 12;
  const move = (note) => {
    const rel = note - project.key;
    const octave = Math.floor(rel / 12);
    const pc = rel - octave * 12;
    const degree = from.indexOf(pc);
    return project.key + shift + 12 * octave + (degree < 0 ? pc : to[degree]);
  };
  return {
    ...project,
    key,
    mode,
    tracks: project.tracks.map((t) =>
      t.kind === 'notes' ? { ...t, notes: t.notes.map((n) => ({ ...n, note: move(n.note) })) } : t
    ),
  };
}

export { change, redo, startHistory, undo } from '../shell/history.js';
