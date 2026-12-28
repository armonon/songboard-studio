// What the bench holds, and how it becomes commands. The instruments are told everything
// again when they start, so this is also what a project would save.
import { CMD, LIMITS, P, command, noteCommand, stepCommand } from './instrumentProtocol.js';
import { degreeNote } from './starterNotes.js';

export const STEPS_PER_BAR = 16;
export const emptyGrid = () => Array.from({ length: LIMITS.pads }, () => Array(64).fill(null));

/** The starting patterns of the suite's bank, as grid cells (the engine's SAT_I_STYLE). */
const STYLE_MASKS = [
  [0x1111, 0x1010, 0x4444, 0x0000],
  [0x0441, 0x1010, 0x5555, 0x0000],
  [0x0441, 0x0100, 0x5555, 0x0000],
  [0x0101, 0x1010, 0x5555, 0x0000],
  [0x0401, 0x1010, 0x5555, 0x2200],
  [0x0001, 0x0100, 0x5555, 0x0000],
];

export function styleGrid(style, bars) {
  const grid = emptyGrid();
  for (let pad = 0; pad < 4; pad += 1)
    for (let step = 0; step < bars * STEPS_PER_BAR; step += 1) {
      const at = step % STEPS_PER_BAR;
      if (!((STYLE_MASKS[style][pad] >> at) & 1)) continue;
      const hard = [0.95, 0.85, at % 4 === 0 ? 0.75 : 0.55, 0.7][pad];
      grid[pad][step] = { velocity: hard, chance: 1 };
    }
  return grid;
}

export function beatCommands(grid, bars, pattern = 0) {
  const list = [
    command(CMD.PATTERN_CLEAR, pattern),
    command(CMD.PATTERN_STEPS, pattern, 0, bars * STEPS_PER_BAR),
  ];
  grid.forEach((row, pad) =>
    row.forEach((cell, step) => {
      if (cell) list.push(stepCommand(pattern, step, pad, cell.velocity, cell.chance));
    })
  );
  return list;
}

/** The patterns A to D that play, in order. */
export const chainCommands = (chain) => chain.map((p, i) => command(CMD.CHAIN, i, p, chain.length));

export const notesCommands = (notes, loopBeats) => [
  command(CMD.NOTES_CLEAR),
  command(CMD.NOTES_LOOP, 0, 0, loopBeats),
  ...notes.map((n) => noteCommand(n.note, n.beat, n.length, n.velocity)),
];

export const keyCommands = (key, scale) => [
  command(CMD.PARAM, P.KEY, 0, key),
  command(CMD.PARAM, P.SCALE, 0, scale),
];

/** Rows of the note grid, highest first: one octave of the key and its top note. */
export const noteRows = (key, scale, base, scales) =>
  Array.from({ length: scales[scale].steps.length + 1 }, (_, degree) =>
    degreeNote(key, scale, degree, base)
  ).reverse();
