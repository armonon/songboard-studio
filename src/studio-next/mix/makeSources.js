// The sound of each of Make's tracks: its loop through Make's own instruments, rendered off
// the audio thread, with what rings out after the last bar.
import { padSetup, soundSetup } from '../make/commands.js';
import { renderProject } from '../make/exportMake.js';
import { emptyCells } from '../make/project.js';
import {
  CMD,
  TYPE,
  command,
  noteCommand,
  tempoCommands,
} from '../instruments/instrumentProtocol.js';
import { createInstrument, render, send, writeSource } from '../instruments/instrumentRuntime.js';
import { blockNotes } from '../project/arrangement.js';

const silent = (track) =>
  track.kind === 'notes'
    ? { ...track, notes: [] }
    : { ...track, variations: track.variations.map((v) => ({ ...v, cells: emptyCells() })) };

const NOTES = 2000; // for one instrument: it holds 2,048

/** A block's level and fades as (sample, gain) points; between blocks the last one holds. */
function levels(blocks, sample) {
  if (!blocks.some((b) => b.gain || b.fadeIn || b.fadeOut)) return null;
  const out = [];
  let held = null;
  for (const block of [...blocks].sort((a, b) => a.start - b.start)) {
    const gain = 10 ** ((block.gain || 0) / 20);
    const start = sample(block.start);
    const end = sample(block.start + block.length);
    const first = block.fadeIn ? 0 : gain;
    const last = block.fadeOut ? 0 : gain;
    out.push([start, held ?? first], [start, first]);
    out.push([sample(block.start + (block.fadeIn || 0)), gain]);
    out.push([sample(block.start + block.length - (block.fadeOut || 0)), gain], [end, last]);
    held = last;
  }
  return out;
}

function shape(data, points) {
  let p = 0;
  for (let i = 0; i < data.length; i += 1) {
    while (p < points.length && points[p][0] <= i) p += 1;
    const [a, from] = points[Math.max(0, p - 1)];
    const [b, to] = points[Math.min(p, points.length - 1)];
    data[i] *= b > a && i >= a ? from + ((to - from) * (i - a)) / (b - a) : from;
  }
}

/** One Make track where Arrange has its blocks: the notes they hold, through its instrument. */
export function renderBlocks(x, project, track, blocks, beats, sampleRate) {
  const bpm = project.tempo;
  const body = Math.round((beats * 60 * sampleRate) / bpm);
  const frames = body + sampleRate; // a second for what rings out, as Make's loop has
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  const source = `make:${track.id}`;
  const notes = blockNotes(
    { tempo: [{ beat: 0, bpm }] },
    { blocks: blocks.map((b) => ({ ...b, sourceId: source })) },
    { [source]: { kind: 'make', track, swing: project.swing ?? 50 } }
  );
  const beat = track.kind === 'beat';
  for (let from = 0; from < notes.length; from += NOTES) {
    const inst = createInstrument(x, beat ? TYPE.pads : TYPE.synth, sampleRate);
    send(x, inst, tempoCommands([{ beat: 0, bpm }]));
    if (track.slices && track.sample)
      writeSource(x, inst, 0, track.sample.channels, track.sample.rate);
    send(x, inst, beat ? padSetup(project, track) : soundSetup(track));
    send(x, inst, [
      ...(beat ? [command(CMD.PATTERN_CLEAR, -1)] : []),
      command(CMD.NOTES_CLEAR),
      command(CMD.NOTES_LOOP, 0, 0, 0),
      ...notes
        .slice(from, from + NOTES)
        .map((n) => noteCommand(n.note, n.beat, n.length, n.velocity)),
    ]);
    const latency = x.sat_inst_latency(inst);
    const played = render(x, inst, [], frames + latency);
    for (let i = 0; i < frames; i += 1) {
      left[i] += played.left[i + latency];
      right[i] += played.right[i + latency];
    }
    x.sat_inst_destroy(inst);
  }
  const points = levels(blocks, (at) => Math.round((at * 60 * sampleRate) / bpm));
  if (points) {
    shape(left, points);
    shape(right, points);
  }
  return { l: left, r: right, loop: body };
}

/** `x`: the instruments' module. `arranged`: arranged.js's description; a track it
 * holds blocks for is played where they are. Returns { [trackId]: { l, r, loop } }. */
export function renderSources(x, project, sampleRate, arranged) {
  return Object.fromEntries(
    project.tracks.map((track) => {
      const blocks = arranged?.make[track.id];
      if (blocks)
        return [track.id, renderBlocks(x, project, track, blocks, arranged.beats, sampleRate)];
      // The others stay in, without their notes, so that the loop is as long as in Make.
      const alone = {
        ...project,
        tracks: project.tracks.map((t) => (t.id === track.id ? t : silent(t))),
      };
      const out = renderProject(x, alone, { sampleRate });
      const loop = Math.round((out.beats * 60 * sampleRate) / project.tempo);
      return [track.id, { l: out.left, r: out.right, loop }];
    })
  );
}
