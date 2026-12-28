// A project as instrument commands. The worklet, the export and the tests all use this, so
// what is heard, exported and checked is the same thing.
import {
  CMD,
  P,
  PAD,
  command,
  noteCommand,
  stepCommand,
} from '../instruments/instrumentProtocol.js';
import { BAR_STEPS, PADS, STEP_BEATS, beatLoopBeats, chainOf, variationBeats } from './project.js';

export const swingAmount = (percent) => Math.min(1, Math.max(0, (percent - 50) / 25));
const param = (id, value) => command(CMD.PARAM, id, 0, value);
const padParam = (pad, id, value) => command(CMD.PAD_PARAM, pad, id, value);

/** Kit, swapped sounds or slices, levels, tuning and swing. */
export function padSetup(project, track) {
  const list = [param(P.SWING, swingAmount(project.swing))];
  if (track.slices) {
    for (let pad = 0; pad < PADS; pad += 1) {
      const slice = track.slices[pad];
      // A pad with no piece gets an empty one, so it is silent.
      list.push(command(CMD.PAD_SAMPLE, pad, 0, slice?.start ?? 0, slice ? slice.end : 0.5));
    }
  } else list.push(command(CMD.KIT, track.kit));
  track.pads.forEach((pad, i) => {
    if (pad.sound !== null && !track.slices) list.push(command(CMD.PAD_SOUND, i, pad.sound));
    list.push(padParam(i, PAD.LEVEL_DB, pad.level), padParam(i, PAD.PITCH, pad.tune));
  });
  return list;
}

/** The steps, and the played hits as notes (they are not on the grid). */
export function beatContent(track) {
  const list = [command(CMD.PATTERN_CLEAR, -1)];
  const chain = chainOf(track);
  chain.forEach((v, i) => list.push(command(CMD.CHAIN, i, v, chain.length)));
  const notes = [];
  const total = beatLoopBeats(track);
  track.variations.forEach((variation, index) => {
    if (!chain.includes(index)) return;
    const steps = variation.bars * BAR_STEPS;
    list.push(command(CMD.PATTERN_STEPS, index, 0, steps));
    let start = 0;
    const starts = chain.flatMap((v) => {
      const at = start;
      start += variationBeats(track.variations[v]);
      return v === index ? [at] : [];
    });
    variation.cells.forEach((row, pad) => {
      for (let step = 0; step < steps; step += 1) {
        const cell = row[step];
        if (!cell) continue;
        if (!cell.off) list.push(stepCommand(index, step, pad, cell.v));
        else
          for (const at of starts)
            notes.push([pad, (at + step * STEP_BEATS + cell.off + total) % total, cell.v]);
      }
    });
  });
  list.push(command(CMD.NOTES_CLEAR), command(CMD.NOTES_LOOP, 0, 0, total));
  for (const [pad, beat, v] of notes) list.push(noteCommand(36 + pad, beat, 0.1, v));
  return list;
}

export function noteContent(track) {
  const loop = track.bars * 4;
  return [
    command(CMD.NOTES_CLEAR),
    command(CMD.NOTES_LOOP, 0, 0, loop),
    ...track.notes
      .filter((n) => n.beat < loop)
      .map((n) => noteCommand(n.note, n.beat, n.length, n.velocity)),
  ];
}

export const soundSetup = (track) => [command(CMD.PRESET, track.sound)];

/** A short high blip, higher on the first beat of the bar. */
export const clickSetup = () => [
  command(CMD.PRESET, 3),
  param(P.WAVE1, 0),
  param(P.MIX, 0),
  param(P.CUTOFF_HZ, 20000),
  param(P.ENV_AMOUNT, 0),
  param(P.KEYTRACK, 0),
  param(P.AMP_A, 0.001),
  param(P.AMP_D, 0.04),
  param(P.AMP_S, 0),
  param(P.AMP_R, 0.02),
  param(P.LEVEL_DB, -6),
  command(CMD.NOTES_CLEAR),
  command(CMD.NOTES_LOOP, 0, 0, 4),
  ...[96, 84, 84, 84].map((note, beat) => noteCommand(note, beat, 0.1, 0.8)),
];

/** The instrument a track plays on. A chopped sample is the second beat. */
export const instrumentOf = (track) => (track.slices ? 'chop' : track.id);

/** Everything an instrument needs, in two parts: a fader drag does not resend the notes. */
export function sections(project) {
  const out = {};
  for (const track of project.tracks) {
    const to = instrumentOf(track);
    if (track.kind === 'beat') {
      out[`${to}/setup`] = { to, list: padSetup(project, track) };
      out[`${to}/content`] = { to, list: beatContent(track) };
    } else {
      out[`${to}/setup`] = { to, list: soundSetup(track) };
      out[`${to}/content`] = { to, list: noteContent(track) };
    }
  }
  return out;
}
