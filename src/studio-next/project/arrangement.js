// An arrangement of Make blocks as notes in transport beats. Arrange's blocks (the timeline's
// model.js) name a source; a source of kind 'make' is a snapshot of one Make track:
//   { id, kind: 'make', track, swing }      swing as Make holds it (50 = none)
// The result is what the instruments hold, so a block that was moved, trimmed, cut, copied or
// repeated plays exactly where it is drawn. No sound here.
import { swingAmount } from '../make/commands.js';
import { BAR_STEPS, STEP_BEATS, beatLoopBeats, chainOf, variationBeats } from '../make/project.js';
import { tempoMap } from '../timeline/grid.js';

const PAD_NOTE = 36; // inst_api.h
const HIT_BEATS = 0.1; // a pad hit plays to its end whatever its note's length
const EPSILON = 1e-9;

/** One pass of a Make track: its length and its notes, in beats from the start of the pass. */
export function passOf(track, swing = 50) {
  if (track.kind !== 'beat') {
    const length = track.bars * 4;
    return {
      length,
      notes: track.notes
        .filter((n) => n.beat < length)
        .map((n) => ({ note: n.note, beat: n.beat, length: n.length, velocity: n.velocity })),
    };
  }
  const length = beatLoopBeats(track);
  const late = swingAmount(swing) * STEP_BEATS * 0.5; // every second sixteenth
  const notes = [];
  let at = 0;
  for (const index of chainOf(track)) {
    const variation = track.variations[index];
    variation.cells.forEach((row, pad) => {
      for (let step = 0; step < variation.bars * BAR_STEPS; step += 1) {
        const cell = row[step];
        if (!cell) continue;
        // A hit that was played keeps its own time; one put in by a press follows the swing.
        const beat = cell.off
          ? (at + step * STEP_BEATS + cell.off + length) % length
          : at + step * STEP_BEATS + (step % 2 ? late : 0);
        notes.push({ note: PAD_NOTE + pad, beat, length: HIT_BEATS, velocity: cell.v });
      }
    });
    at += variationBeats(variation);
  }
  return { length, notes };
}

/** How far into its source a block starts, in beats. */
function beatsIn(tempo, block) {
  if (block.repeat > 0) return block.phase || 0;
  if (!block.offset) return 0;
  return Math.max(0, block.start - tempo.beatAt(tempo.secondsAt(block.start) - block.offset));
}

/** The notes of one track's blocks, sorted, in transport beats. */
export function blockNotes(project, track, sources) {
  const tempo = tempoMap(project.tempo);
  const notes = [];
  const passes = new Map();
  for (const block of track.blocks) {
    const source = sources[block.sourceId];
    if (source?.kind !== 'make') continue;
    let pass = passes.get(source);
    if (!pass) passes.set(source, (pass = passOf(source.track, source.swing)));
    const from = beatsIn(tempo, block);
    const every = block.repeat > 0 ? block.repeat : Infinity;
    for (const n of pass.notes) {
      if (n.beat >= every - EPSILON) continue;
      const first = every === Infinity ? 0 : Math.floor(from / every);
      for (let k = first; ; k += 1) {
        const local = (k ? k * every : 0) + n.beat - from;
        if (local >= block.length - EPSILON) break;
        if (local >= -EPSILON) {
          const beat = block.start + Math.max(0, local);
          notes.push({
            note: n.note,
            beat,
            length: Math.min(n.length, block.length - local),
            velocity: n.velocity,
          });
        }
        if (every === Infinity) break;
      }
    }
  }
  return notes.sort((a, b) => a.beat - b.beat || a.note - b.note);
}
