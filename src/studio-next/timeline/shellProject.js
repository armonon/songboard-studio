// The shell's project (shell/document.js) as the timeline sees it, and the
// timeline's edits written back.
//
// Make's beat and note tracks are not audio: each is shown as one block that
// repeats its pattern. Until one is moved, trimmed, cut or copied, nothing is
// stored and the block follows Make. Audio tracks, sections and the loop are
// read from and written to `doc.arrangement`, in the shape of A1's version 2
// project (tracks of clips: start in beats; offset, duration and fades in
// seconds; gain in percent), with what A1 has no place for under `songboard`:
//
//   arrangement.songboard = { lengthBeats, tracks: { [makeTrackId]: { muted, solo, blocks } },
//                             takes: { [recordTrackId]: { of, blocks } } }
//
// Recorded and brought-in tracks come from `doc.record`: a block for each run of
// one take, as Record plays it. What is done to their blocks here is kept until
// Record's choice of takes changes; then Record wins. Make's rows are left out of
// a song with no beat (`record.beat` false).
//
// Mute and solo are one thing on every screen: a recorded track's are Record's
// own, a Make track's are kept with Mix's settings (`doc.mix.tracks`).
//
// The song is as long as its last block, made up to a whole number of Make's
// loops while a Make track still follows Make. That is what Mix plays and Finish
// exports (arranged.js).
import { W } from '../mock/words.js';
import { beatLoopBeats, chainOf, loopBeats, variationBeats, BAR_STEPS } from '../make/project.js';
import { segments } from '../record/takes.js';
import { toMake } from '../shell/document.js';
import { tempoMap } from './grid.js';
import { block } from './model.js';

export const SHAPE_RATE = 4000; // samples a second for the drawn shape of a pattern
export const LEAST_BARS = 16;

const MAKE = {
  beat: { name: W.beat, stem: 'drm' },
  bass: { name: W.bass, stem: 'bas' },
  keys: { name: W.keys, stem: 'key' },
};
const makeId = (id) => `make:${id}`;

// The hits of one pass of a Make track: [beat, length in beats, loudness].
const hitsOf = (track) => {
  if (track.kind !== 'beat') {
    return track.notes
      .filter((n) => n.beat < track.bars * 4)
      .map((n) => [n.beat, n.length, n.velocity]);
  }
  let at = 0;
  return chainOf(track).flatMap((index) => {
    const variation = track.variations[index];
    const from = at;
    at += variationBeats(variation);
    return variation.cells.flatMap((row) =>
      row
        .slice(0, variation.bars * BAR_STEPS)
        .flatMap((cell, step) => (cell ? [[from + step / 4, 0.25, cell.v]] : []))
    );
  });
};

const passOf = (track) => (track.kind === 'beat' ? beatLoopBeats(track) : track.bars * 4);

const hash = (text) => {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
};

// A picture of one pass: each hit starts loud and falls away. Not its sound.
const shapes = new Map();
const shapeSource = (id, hits, pass, bpm) => {
  const key = hash(JSON.stringify([hits, pass, bpm]));
  let made = shapes.get(key);
  if (!made) {
    const perBeat = (SHAPE_RATE * 60) / bpm;
    const samples = new Float32Array(Math.max(1, Math.round(pass * perBeat)));
    for (const [beat, length, loud] of hits) {
      const from = Math.round(beat * perBeat);
      const to = Math.min(samples.length, Math.round((beat + Math.max(length, 0.25)) * perBeat));
      for (let i = from; i < to; i += 1) {
        const level = loud * (1 - (0.85 * (i - from)) / (to - from));
        if (level > samples[i]) samples[i] = level;
      }
    }
    for (let i = 0; i < samples.length; i += 1) if (!samples[i]) samples[i] = 0.03;
    made = { kind: 'pcm', samples, sampleRate: SHAPE_RATE, length: samples.length, contentId: key };
    if (shapes.size > 64) shapes.clear();
    shapes.set(key, made);
  }
  return { ...made, id };
};

const recordId = (id) => `record:${id}`;
// What Record would play: a change in it replaces what was done to the blocks here.
// A brought-in file's end in bars moves with the tempo, which is not a new choice.
const pickOf = (track) =>
  hash(
    JSON.stringify(
      segments(track).map((s) => [
        s.take.n,
        s.take.audio,
        s.from,
        track.kind === 'music' ? null : s.to,
      ])
    )
  );

// A take as Record draws it: the heights kept in the project, not its samples.
const takeShape = (id, take, seconds) => {
  const key = hash(JSON.stringify([take.peaks, seconds]));
  let made = shapes.get(key);
  if (!made) {
    const samples = new Float32Array(Math.max(1, Math.round(seconds * SHAPE_RATE)));
    const { peaks } = take;
    for (let i = 0; i < samples.length; i += 1) {
      samples[i] = Math.max(0.03, peaks[Math.floor((i * peaks.length) / samples.length)] ?? 0);
    }
    made = { kind: 'pcm', samples, sampleRate: SHAPE_RATE, length: samples.length, contentId: key };
    if (shapes.size > 64) shapes.clear();
    shapes.set(key, made);
  }
  return { ...made, id };
};

const recordedTrack = (track, kept, sources, bpb, barSeconds, bpm) => {
  const id = recordId(track.id);
  const runs = segments(track).map(({ take, from, to }, i) => {
    const sourceId = `${id}:take${take.n}`;
    sources[sourceId] ??= takeShape(sourceId, take, (take.to - take.from) * barSeconds);
    return block({
      id: `${id}:${i}`,
      start: (from - 1) * bpb,
      length: (to - from) * bpb,
      sourceId,
      offset: (from - take.from) * barSeconds,
      lane: id,
    });
  });
  // Blocks kept from before may be cut from takes that no run uses.
  for (const take of track.takes) {
    const sourceId = `${id}:take${take.n}`;
    sources[sourceId] ??= takeShape(sourceId, take, (take.to - take.from) * barSeconds);
  }
  return {
    id,
    name: track.name,
    kind: { guitar: W.guitar, music: W.music }[track.kind] ?? W.voice,
    stem: track.kind === 'music' ? track.stem : track.kind === 'guitar' ? 'gtr' : 'vox',
    lane: id,
    muted: Boolean(track.mute),
    solo: Boolean(track.solo),
    blocks:
      kept && kept.of === pickOf(track)
        ? kept.blocks.map((b) =>
            b.live
              ? {
                  ...b,
                  lane: id,
                  offset: (b.offset * b.live.offsetTempo) / bpm,
                  live: { ...b.live, offsetTempo: bpm },
                }
              : { ...b, lane: id }
          )
        : runs,
  };
};

const dbOf = (percent = 100) =>
  percent > 0 ? Math.round(20 * Math.log10(percent / 100) * 10) / 10 : -60;
const percentOf = (db) => Math.round(100 * 10 ** (db / 20) * 100) / 100;

const blockOfClip = (clip, track, tempo) => {
  const start = clip.startBeat;
  const from = tempo.secondsAt(start);
  const beats = (seconds) => tempo.beatAt(from + seconds) - start;
  return block({
    id: clip.id,
    start,
    length: beats(clip.duration),
    sourceId: clip.assetId ?? null,
    offset: clip.offset ?? 0,
    gain: dbOf(clip.gain),
    fadeIn: beats(clip.fadeIn ?? 0),
    fadeOut: clip.fadeOut
      ? beats(clip.duration) - (tempo.beatAt(from + clip.duration - clip.fadeOut) - start)
      : 0,
    lane: `audio`,
    clip, // kept whole, so what the timeline does not show survives an edit
  });
};

const clipOfBlock = (b, tempo) => {
  const from = tempo.secondsAt(b.start);
  const end = tempo.secondsAt(b.start + b.length);
  const round = (v) => Math.round(v * 1e10) / 1e10;
  return {
    ...(b.clip ?? { kind: 'audio', assetId: b.sourceId }),
    id: b.id,
    startBeat: b.start,
    offset: round(b.offset),
    duration: round(end - from),
    fadeIn: round(tempo.secondsAt(b.start + b.fadeIn) - from),
    fadeOut: round(end - tempo.secondsAt(b.start + b.length - b.fadeOut)),
    // Decibels are shown to one place: a gain nobody touched keeps its own number.
    gain: b.clip && dbOf(b.clip.gain) === b.gain ? (b.clip.gain ?? 100) : percentOf(b.gain),
    followsTempo: false,
  };
};

// `assets` are the sources of audio clips, when there are any: { [assetId]: source }.
export const fromShell = (doc, assets = {}) => {
  const made = toMake(doc);
  const arranged = doc.arrangement;
  const own = arranged?.songboard ?? {};
  const tempo = tempoMap(doc.tempoMap);
  const bpb = doc.signature.numerator;
  const beat = doc.record?.beat ?? true;
  const recorded = doc.record?.tracks ?? [];
  const barSeconds = tempo.secondsAt(bpb) - tempo.secondsAt(0);
  const loop = beat ? loopBeats(made) : bpb;
  const audio = arranged?.tracks ?? [];
  const ends = [
    ...audio.flatMap((t) =>
      t.clips.map((c) => tempo.beatAt(tempo.secondsAt(c.startBeat) + c.duration))
    ),
    ...Object.values(own.tracks ?? {}).flatMap((t) =>
      (t.blocks ?? []).map((b) => b.start + b.length)
    ),
  ];
  ends.push(
    ...recorded.flatMap((t) => segments(t).map((s) => (s.to - 1) * bpb)),
    ...Object.values(own.takes ?? {}).flatMap((t) => t.blocks.map((b) => b.start + b.length))
  );
  // How long the song itself is: see the top of this file.
  const edited = {
    make: (beat ? made.tracks : []).filter((t) => own.tracks?.[t.id]?.blocks).map((t) => t.id),
    takes: recorded
      .filter((t) => own.takes?.[t.id]?.of === pickOf(t) && segments(t).length)
      .map((t) => t.id),
  };
  const played = [
    ...recorded.flatMap((t) =>
      edited.takes.includes(t.id)
        ? own.takes[t.id].blocks.map((b) => b.start + b.length)
        : segments(t).map((s) => (s.to - 1) * bpb)
    ),
    ...edited.make.flatMap((id) => own.tracks[id].blocks.map((b) => b.start + b.length)),
  ];
  const follows = beat && edited.make.length < made.tracks.length;
  const round = follows || !(edited.make.length + edited.takes.length) ? loop : bpb;
  const live = recorded.some((t) => t.live);
  const songBeats =
    live && !beat
      ? Math.max(1 / 64, ...played)
      : Math.max(round, Math.ceil(Math.max(0, ...played) / round - 1e-9) * round);
  const least = Math.max(LEAST_BARS * bpb, own.lengthBeats ?? 0, songBeats, ...ends);
  const unit = own.lengthBeats ? bpb : loop;
  const lengthBeats = Math.ceil(least / unit - 1e-9) * unit;
  const sources = { ...assets };
  const makeTracks = (beat ? made.tracks : []).map((track) => {
    const id = makeId(track.id);
    const hits = hitsOf(track);
    const pass = passOf(track);
    const kept = own.tracks?.[track.id];
    sources[id] = shapeSource(id, hits, pass, made.tempo);
    const follows = hits.length
      ? [
          block({
            id: `${id}:0`,
            start: 0,
            length: songBeats,
            sourceId: id,
            repeat: pass,
            lane: id,
          }),
        ]
      : [];
    return {
      id,
      name: MAKE[track.id]?.name ?? W.beat,
      kind: MAKE[track.id]?.name ?? W.beat,
      stem: MAKE[track.id]?.stem ?? 'oth',
      lane: id,
      muted: Boolean(doc.mix?.tracks?.[track.id]?.mute ?? kept?.muted),
      solo: Boolean(doc.mix?.tracks?.[track.id]?.solo ?? kept?.solo),
      blocks: kept?.blocks
        ? kept.blocks.map((b) => ({ ...b, sourceId: id, repeat: b.repeat ? pass : 0, lane: id }))
        : follows,
    };
  });
  const tracks = [
    ...recorded.map((t) =>
      recordedTrack(t, own.takes?.[t.id], sources, bpb, barSeconds, doc.tempoMap[0].bpm)
    ),
    ...makeTracks,
  ];
  for (const track of audio) {
    tracks.push({
      id: track.id,
      name: track.name,
      kind: W.kindOther,
      stem: track.stem ?? 'oth',
      lane: 'audio',
      muted: Boolean(track.muted),
      solo: Boolean(track.solo),
      blocks: track.clips.map((c) => blockOfClip(c, track, tempo)),
    });
  }
  const project = {
    beatsPerBar: bpb,
    lengthBeats,
    tempo: doc.tempoMap,
    tracks,
    sections: (arranged?.markers ?? []).map((m) => ({ id: m.id, name: m.name, start: m.beat })),
    loop: arranged?.loop ? { start: arranged.loop.start, end: arranged.loop.end } : null,
  };
  return { project, sources, edited, songBeats };
};

// The document after the timeline turned `before` into `after`. Both are
// timeline projects, `before` being fromShell(doc).project.
export const toShell = (doc, before, after) => {
  if (before === after) return doc;
  const tempo = tempoMap(doc.tempoMap);
  const old = doc.arrangement ?? {
    version: 2,
    tempoMap: doc.tempoMap,
    signature: doc.signature,
    tracks: [],
  };
  const was = new Map(before.tracks.map((t) => [t.id, t]));
  const kept = { ...old.songboard?.tracks };
  const audio = [];
  const takes = { ...old.songboard?.takes };
  let record = doc.record;
  let mixed = doc.mix;
  for (const track of after.tracks) {
    const prior = was.get(track.id);
    if (track.lane === 'audio') {
      const source = old.tracks.find((t) => t.id === track.id);
      audio.push(
        track === prior
          ? source
          : {
              ...source,
              muted: track.muted,
              solo: track.solo,
              clips:
                track.blocks === prior?.blocks
                  ? source.clips
                  : track.blocks.map((b) => clipOfBlock(b, tempo)),
            }
      );
    } else if (track.id.startsWith('record:')) {
      if (track === prior) continue;
      const id = track.id.slice('record:'.length);
      const source = record.tracks.find((t) => t.id === id);
      if (track.muted !== prior.muted || track.solo !== prior.solo) {
        record = {
          ...record,
          tracks: record.tracks.map((t) =>
            t === source ? { ...t, mute: track.muted, solo: track.solo } : t
          ),
        };
      }
      if (track.blocks !== prior.blocks) {
        takes[id] = {
          of: pickOf(source),
          blocks: track.blocks.map(({ lane: _lane, ...b }) => b),
        };
      }
    } else if (track !== prior) {
      const id = track.id.slice('make:'.length);
      if (track.muted !== prior.muted || track.solo !== prior.solo) {
        mixed = {
          ...mixed,
          tracks: {
            ...mixed?.tracks,
            [id]: { ...mixed?.tracks?.[id], mute: track.muted, solo: track.solo },
          },
        };
      }
      if (track.blocks !== prior.blocks) {
        kept[id] = {
          ...kept[id],
          blocks: track.blocks.map(({ lane: _lane, sourceId: _source, ...b }) => b),
        };
      }
    }
  }
  return {
    ...doc,
    ...(record === doc.record ? {} : { record }),
    ...(mixed === doc.mix ? {} : { mix: mixed }),
    arrangement: {
      ...old,
      tracks: audio,
      markers: after.sections.map((s) => ({ id: s.id, name: s.name, beat: s.start })),
      loop: after.loop ? { ...old.loop, ...after.loop } : null,
      songboard: { ...old.songboard, lengthBeats: after.lengthBeats, tracks: kept, takes },
    },
  };
};
