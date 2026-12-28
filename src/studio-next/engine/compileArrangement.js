// Arrange's project (the timeline's model.js) as what the engine holds: the same song shape
// compileSong gives, so one session plays and exports both. Pure.
// Make blocks become notes; blocks of audio, and what is picked from a track's takes, become
// clips. A clip names its `sourceId`: `clipSources` gives the session where each one's audio is.
import { CMD as INST, P, command, noteCommand } from '../instruments/instrumentProtocol.js';
import { padSetup, soundSetup } from '../make/commands.js';
import { blockNotes } from '../project/arrangement.js';
import { beatToSeconds, normalizeTempoMap, secondsToBeat } from '../project/tempoMap.js';
import { pickToBlocks } from '../timeline/model.js';
import { LIMITS } from './engineProtocol.js';

const NOTES = 2048; // inst_api.h SAT_INST_NOTES

// A block's level and fades, on its track: (sample, gain) points. Between blocks the last
// value holds, so a tail rings on as loud as its block was.
function levels(track, sampleOfBeat) {
  if (!track.blocks.some((b) => b.gain || b.fadeIn || b.fadeOut)) return null;
  const out = [];
  let held = null;
  for (const block of [...track.blocks].sort((a, b) => a.start - b.start)) {
    const gain = 10 ** ((block.gain || 0) / 20);
    const start = sampleOfBeat(block.start);
    const end = sampleOfBeat(block.start + block.length);
    const first = block.fadeIn ? 0 : gain;
    const last = block.fadeOut ? 0 : gain;
    out.push(start, held ?? first, start, first);
    out.push(sampleOfBeat(block.start + (block.fadeIn || 0)), gain);
    out.push(sampleOfBeat(block.start + block.length - (block.fadeOut || 0)), gain, end, last);
    held = last;
  }
  return Float64Array.from(out);
}

// A block of audio as one clip, or as one for each time round when it repeats.
function audioClips(track, block, { tempo, sampleRate, sampleOfBeat }) {
  const every = block.repeat > 0 ? block.repeat : block.length;
  const out = [];
  let from = block.repeat > 0 ? block.phase || 0 : 0; // beats into the pass
  for (let at = 0; at < block.length - 1e-9; at += every - from, from = 0) {
    const beats = Math.min(every - from, block.length - at);
    const start = sampleOfBeat(block.start + at);
    const length = sampleOfBeat(block.start + at + beats) - start;
    if (length < 1) break;
    const first = at === 0;
    const last = at + beats >= block.length - 1e-9;
    const fadeIn = first && block.fadeIn ? sampleOfBeat(block.start + block.fadeIn) - start : 0;
    const fadeOut =
      last && block.fadeOut
        ? start + length - sampleOfBeat(block.start + block.length - block.fadeOut)
        : 0;
    out.push({
      id: out.length ? `${block.id}~${out.length}` : block.id,
      trackId: track.id,
      sourceId: block.sourceId,
      startBeat: secondsToBeat(tempo, start / sampleRate),
      startSample: start,
      length,
      // Where in the source: a repeated pass starts where the pass does.
      offsetSeconds:
        (block.offset || 0) +
        (from ? (sampleOfBeat(block.start + from) - sampleOfBeat(block.start)) / sampleRate : 0),
      lateSeconds: 0,
      rate: 1,
      gain: 10 ** ((block.gain || 0) / 20),
      pan: 0,
      env: {
        fadeIn: fadeIn ? Float64Array.of(0, 0, fadeIn, 1) : null,
        fadeOut: fadeOut ? Float64Array.of(length - fadeOut, 1, length, 0) : null,
      },
    });
  }
  return out;
}

/** For `EngineSession.update`: clip id -> where its audio is. `loaded`: sourceId -> {slot, rate}. */
export const clipSources = (song, loaded) =>
  new Map(song.clips.map((clip) => [clip.id, loaded.get(clip.sourceId)]));

/**
 * `sources`: id -> descriptor. `{ kind: 'make', track, swing }` is a pattern (see
 * project/arrangement.js); anything else is audio, whose samples the caller loads.
 */
export function compileArrangement(project, sources, { sampleRate }) {
  const tempo = normalizeTempoMap(project.tempo);
  const sampleOfBeat = (beat) => Math.round(beatToSeconds(tempo, beat) * sampleRate);
  const unsupported = new Set();
  const solo = project.tracks.some((track) => track.solo);
  const tracks = [];
  const instruments = [];
  const clips = [];
  let synth = 1;
  let pads = false;
  for (const track of project.tracks) {
    const made = track.blocks.filter((b) => sources[b.sourceId]?.kind === 'make');
    const audio = [
      ...track.blocks.filter((b) => sources[b.sourceId] && sources[b.sourceId].kind !== 'make'),
      ...pickToBlocks(project, track),
    ];
    if (track.blocks.some((b) => !sources[b.sourceId])) unsupported.add('a block without audio');
    const mix = {
      id: track.id,
      sends: [0, 0],
      gain: track.muted || (solo && !track.solo) ? 0 : 1,
      inserts: [],
      insertCurves: [],
    };
    if (audio.length) {
      if (made.length) unsupported.add('patterns and audio on one track');
      tracks.push({ ...mix, env: { gain: null, pan: null } });
      for (const block of audio)
        clips.push(...audioClips(track, block, { tempo, sampleRate, sampleOfBeat }));
      continue;
    }
    if (!made.length) continue;
    const part = sources[made[0].sourceId].track;
    let instrument;
    if (part.kind === 'beat') {
      if (pads) {
        unsupported.add('more than one beat track');
        continue;
      }
      pads = true;
      instrument = 0;
    } else {
      if (synth >= LIMITS.instruments) {
        unsupported.add(`more than ${LIMITS.instruments - 1} note tracks`);
        continue;
      }
      instrument = synth;
      synth += 1;
    }
    const notes = blockNotes(project, track, sources);
    if (notes.length > NOTES) unsupported.add(`more than ${NOTES} notes on one track`);
    const setup =
      part.kind === 'beat'
        ? [...padSetup({ swing: 50 }, part), command(INST.PARAM, P.SEQUENCE, 0, 0)]
        : soundSetup(part);
    instruments.push({
      instrument,
      setup,
      content: [
        command(INST.NOTES_CLEAR),
        command(INST.NOTES_LOOP, 0, 0, 0),
        ...notes.slice(0, NOTES).map((n) => noteCommand(n.note, n.beat, n.length, n.velocity)),
      ],
    });
    tracks.push({
      ...mix,
      instrument,
      env: { gain: levels({ ...track, blocks: made }, sampleOfBeat), pan: null },
    });
  }
  return {
    tempoMap: tempo,
    signature: { numerator: project.beatsPerBar || 4, denominator: 4 },
    signatureMap: project.signatureMap,
    tracks,
    clips,
    returns: [],
    instruments,
    unsupported: [...unsupported],
  };
}
