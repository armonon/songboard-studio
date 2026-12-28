// Made-up projects for the bench and the tests. `referenceProject` is the song in
// the approved pictures (mock/data.js); `longProject` is the load: many tracks,
// an hour long, every block with its own generated sound.
import { project as made, tracks as mockTracks, seeded, wave } from '../mock/data.js';
import { W } from '../mock/words.js';
import { block } from './model.js';

export const SAMPLE_RATE = 48000;

// `step`: how long one loudness lasts, in seconds.
const source = (id, seed, seconds, quiet, step) => ({
  id,
  kind: 'generated',
  seed,
  sampleRate: SAMPLE_RATE,
  length: Math.round(seconds * SAMPLE_RATE),
  ...(quiet?.length ? { quiet } : {}),
  ...(step ? { step } : {}),
});

// The very bars the mock draws (ten to a bar), as samples, so the pictures can
// be compared.
const SLOT = 64;
const drawn = (id, seed, seconds, count, quiet) => {
  const samples = new Float32Array(count * SLOT);
  wave(seed, count, quiet).forEach((height, i) =>
    samples.fill(height, i * SLOT + 6, (i + 1) * SLOT - 6)
  );
  return { id, kind: 'pcm', samples, sampleRate: samples.length / seconds, length: samples.length };
};

export const referenceProject = () => {
  const beat = 60 / made.tempo;
  const sources = {};
  const tracks = mockTracks.map((track) => ({
    id: track.id,
    name: track.name,
    kind: track.kind,
    stem: track.stem,
    muted: false,
    solo: false,
    blocks: track.blocks.map((b) => {
      const id = `${track.id}-${b.from}`;
      const length = (b.to - b.from) * 4;
      // A pattern's sound is one pass of two bars.
      const pattern = track.id === 'beat';
      const beats = pattern ? 8 : length;
      sources[id] = drawn(id, b.seed, beats * beat, (beats / 4) * 10, b.quiet);
      return block({
        id,
        start: (b.from - 1) * 4,
        length,
        sourceId: id,
        repeat: pattern ? 8 : 0,
        ...(track.id === 'vocal' && b.from === 9 ? { fadeIn: 4, fadeOut: 4 } : {}),
      });
    }),
  }));
  return {
    project: {
      beatsPerBar: 4,
      lengthBeats: made.bars * 4,
      tempo: [{ beat: 0, bpm: made.tempo }],
      tracks,
      sections: [W.sectionIntro, W.sectionVerse, W.sectionChorus, W.sectionOutro].map(
        (name, i) => ({
          id: `s${i}`,
          name,
          start: i * 16,
        })
      ),
      loop: null,
    },
    sources,
  };
};

// The reference song with four takes of the lead vocal's bars 5 to 12.
export const takesProject = () => {
  const { project, sources } = referenceProject();
  const beat = 60 / made.tempo;
  const list = [1, 2, 3, 4].map((n) => {
    const id = `take-${n}`;
    const only = n === 4;
    sources[id] = source(
      id,
      30 + n,
      (only ? 8 : 32) * beat,
      n === 2 ? [[0.6, 0.85]] : [],
      0.4 * beat
    );
    return { id, n, sourceId: id, start: only ? 32 : 16, length: only ? 8 : 32, offset: 0 };
  });
  const pick = [
    { start: 16, end: 24, takeId: 'take-3' },
    { start: 24, end: 32, takeId: 'take-1' },
    { start: 32, end: 40, takeId: 'take-4' },
    { start: 40, end: 48, takeId: 'take-3' },
  ];
  project.tracks = project.tracks.map((t) =>
    t.id === 'vocal' ? { ...t, takes: { list, pick } } : t
  );
  return { project, sources };
};

const STEMS = ['vox', 'gtr', 'drm', 'bas', 'key', 'oth'];
const KINDS = [W.voice, W.guitar, W.beat, W.bass, W.keys, W.kindOther];

// `tracks` tracks of `minutes` minutes. Each track's sound is one source as long
// as the song, cut into blocks of 4 to 32 bars with some gaps and fades.
export const longProject = ({ tracks = 30, minutes = 60, bpm = 120, seed = 7 } = {}) => {
  const next = seeded(seed);
  const beats = Math.ceil((minutes * bpm) / 4) * 4;
  const seconds = (beats * 60) / bpm;
  const sources = {};
  const list = Array.from({ length: tracks }, (_, t) => {
    const id = `long-${t}`;
    sources[id] = source(id, seed * 100 + t, seconds);
    const blocks = [];
    let at = 0;
    while (at < beats) {
      const gap = next() < 0.3 ? 4 * (1 + Math.floor(next() * 4)) : 0;
      const length = Math.min(beats - at - gap, 4 * (4 + Math.floor(next() * 29)));
      if (length <= 0) break;
      const start = at + gap;
      blocks.push(
        block({
          id: `${id}-${blocks.length}`,
          start,
          length,
          sourceId: id,
          offset: (start * 60) / bpm,
          fadeIn: next() < 0.2 ? 2 : 0,
          fadeOut: next() < 0.2 ? 2 : 0,
        })
      );
      at = start + length;
    }
    return {
      id: `t${t}`,
      name: `${W.track} ${t + 1}`,
      kind: KINDS[t % KINDS.length],
      stem: STEMS[t % STEMS.length],
      muted: false,
      solo: false,
      blocks,
    };
  });
  const names = [W.sectionIntro, W.sectionVerse, W.sectionChorus, W.sectionOutro];
  const sections = [];
  for (let at = 0, i = 0; at < beats; at += 64, i += 1) {
    sections.push({ id: `s${i}`, name: names[i % names.length], start: at });
  }
  return {
    project: {
      beatsPerBar: 4,
      lengthBeats: beats,
      tempo: [{ beat: 0, bpm }],
      tracks: list,
      sections,
      loop: null,
    },
    sources,
  };
};
