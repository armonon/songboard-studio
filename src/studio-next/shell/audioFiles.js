// Audio files brought into a project. A file is decoded at 48 kHz, keeping its two channels if
// it has them (of more, the first two), stored with the recordings, and added to the project as
// a "music" track of one take on bar 1. Tempo and key are guesses from the
// finders the studio already has.
import { analyzeAutoKey } from '../../loop/autoKey.js';
import { analyzeSong } from '../analysis/analyzeSong.js';
import { createTakeStore, peaksOf } from '../record/takeStore.js';
import { newTrack } from '../record/takes.js';

export const RATE = 48000;
export const MAX_SECONDS = 15 * 60;
export const STEMS = ['vox', 'drm', 'bas', 'oth'];
const BAR = 4; // beats
const PEAKS_PER_SECOND = 40;
const PIECE = RATE / 2; // samples in one stored piece
const NOTES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];

export const isAudioFile = (file) =>
  file.type.startsWith('audio/') || /\.(wav|aiff?|flac|mp3|m4a|aac|ogg|opus)$/i.test(file.name);

/** The stem a file's name says it is; 'oth' when it says nothing. */
export function stemOfName(name) {
  const n = name.toLowerCase();
  if (/instrumental|backing|karaoke/.test(n)) return 'oth';
  if (/vocal|vox|voice|acapella|a cappella/.test(n)) return 'vox';
  if (/drum|beat|percussion|kick|snare/.test(n)) return 'drm';
  if (/bass(?!oon)/.test(n)) return 'bas';
  return 'oth';
}

export const titleOf = (name) =>
  name
    .replace(/\.[^.]+$/, '')
    .trim()
    .slice(0, 60) || name;

/** One channel: the mean of the file's channels. */
export function downmix(buffer) {
  const out = new Float32Array(buffer.length);
  for (let c = 0; c < buffer.numberOfChannels; c += 1) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < out.length; i += 1) out[i] += data[i] / buffer.numberOfChannels;
  }
  return out;
}

async function decodeWithBrowser(file) {
  // An offline context decodes without a press on the page, and resamples to its own rate.
  const context = new OfflineAudioContext(1, 1, RATE);
  return context.decodeAudioData(await file.arrayBuffer());
}

/**
 * { name, stem, data, sides, seconds }: `data` is one channel (for the guesses and the
 * drawing), `sides` is [left, right] or null. Null when the file is not audio that opens here. */
export async function readAudioFile(file, { decode = decodeWithBrowser } = {}) {
  try {
    const buffer = await decode(file);
    if (!buffer.length || buffer.duration > MAX_SECONDS) return null;
    return {
      name: file.name,
      stem: stemOfName(file.name),
      data: downmix(buffer),
      sides:
        buffer.numberOfChannels > 1
          ? [buffer.getChannelData(0).slice(), buffer.getChannelData(1).slice()]
          : null,
      seconds: buffer.length / RATE,
    };
  } catch {
    return null;
  }
}

/** The files heard together, as the analysis reads an AudioBuffer: up to two channels. */
function together(files) {
  const length = Math.max(...files.map((f) => f.data.length));
  const stereo = files.some((f) => f.sides);
  const channels = Array.from({ length: stereo ? 2 : 1 }, (_, c) => {
    if (files.length === 1) return files[0].sides?.[c] ?? files[0].data;
    const sum = new Float32Array(length);
    for (const f of files) {
      const side = f.sides?.[c] ?? f.data;
      for (let i = 0; i < side.length; i += 1) sum[i] += side[i];
    }
    return sum;
  });
  return {
    sampleRate: RATE,
    numberOfChannels: channels.length,
    getChannelData: (c) => channels[c],
  };
}

/**
 * { bpm, bpm2, tonic, mode }, each null when it was not found. All are guesses. The tempo is
 * the desktop's analysis on the full mix (analysis/); the key is read from the bass or the
 * other parts.
 */
export async function guess(files, { analyze = analyzeSong } = {}) {
  const forKey = ['bas', 'oth', 'vox'].map((s) => files.find((f) => f.stem === s)).find(Boolean);
  const tempo = await analyze(together(files)).catch(() => null);
  const key = analyzeAutoKey((forKey ?? files[0]).data, RATE);
  const round = (bpm) => (bpm ? Math.round(bpm) : null);
  return {
    bpm: round(tempo?.bpm),
    bpm2: round(tempo?.secondBpm),
    ...(key.valid && key.evidence !== 'insufficient'
      ? { tonic: key.root, mode: key.minor ? 'minor' : 'major' }
      : { tonic: null, mode: null }),
  };
}

export const keyText = (tonic) => NOTES[tonic];

/** Writes a finished recording of `project`: one Float32Array, or [left, right]. */
export async function storeAudio(
  audio,
  { project, id = globalThis.crypto.randomUUID(), rate = RATE, store = createTakeStore() } = {}
) {
  const [data, right] = Array.isArray(audio) ? audio : [audio];
  const record = { id, project, rate, meta: null, ...(right && { channels: 2 }) };
  await store.put({ ...record, done: false });
  const step = rate === RATE ? PIECE : Math.round(rate / 2);
  for (let i = 0; i * step < data.length; i += 1)
    await store.chunk(
      id,
      i,
      data.slice(i * step, (i + 1) * step),
      right?.slice(i * step, (i + 1) * step)
    );
  await store.put({ ...record, done: true });
  return id;
}

/** A music track holding the whole of one recording from bar 1. */
export function musicTrack({ id, name, stem, audio, seconds, data, sides }, bpm) {
  const to = 1 + (seconds * bpm) / 60 / BAR;
  const end = Math.max(2, Math.ceil(to - 0.05));
  return {
    ...newTrack(id, 'music', name),
    stem,
    takes: [
      {
        n: 1,
        audio,
        from: 1,
        to,
        skip: 0,
        shift: 0,
        seconds,
        ...(sides && { channels: 2 }),
        peaks: peaksOf(data, Math.max(1, Math.round(seconds * PEAKS_PER_SECOND))),
      },
    ],
    edges: [1, end],
    pick: [1],
  };
}

/** Stores each file and gives the tracks for them. */
export async function tracksFor(files, { project, bpm, store = createTakeStore() }) {
  const tracks = [];
  for (const file of files) {
    const audio = await storeAudio(file.sides ?? file.data, { project, store });
    tracks.push(
      musicTrack(
        { ...file, id: `music-${audio.slice(0, 8)}`, name: titleOf(file.name), audio },
        bpm
      )
    );
  }
  return tracks;
}
