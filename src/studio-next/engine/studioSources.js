// Where each clip's audio comes from: a stored file read in windows at the file's own rate
// (the decoder the old export uses), or, for an instrument pattern, the old engine's voices
// rendered once into a buffer.
import { getAudioAsset } from '../../utils/audioProjectStore.js';
import { decodeSourceWindow } from '../../utils/arrangementSourceWindow.js';
import { instrumentVoice } from '../../utils/arrangementInstruments.js';
import { LIMITS } from './engineProtocol.js';

/**
 * The source frame a clip's first sample reads: the offset on a whole frame, as the browser
 * places it, plus what has passed since the clip's true start.
 */
export function firstFrame(spec, sourceRate) {
  const first = Math.round(spec.offsetSeconds * sourceRate) + spec.lateSeconds * sourceRate;
  return Math.abs(first - Math.round(first)) < 1e-6 ? Math.round(first) : first;
}

const DECODE_BUDGET = 64 * 1024 * 1024;

const channelsOf = (buffer) => Math.min(2, buffer.numberOfChannels);

async function blobOf(assetId) {
  const asset = await getAudioAsset(assetId);
  if (!asset?.blob)
    throw new Error(
      `Arrangement audio is missing (${assetId}). Reimport the original project with embedded audio.`
    );
  return asset.blob;
}

/** A stored file. `seconds`: how far into it any clip reads. */
export async function fileSource(raw, assetId, seconds) {
  const blob = await blobOf(assetId);
  const options = { cacheKey: `${assetId}:${blob.size}` };
  const probe = await decodeSourceWindow(raw, blob, 0, 0.01, DECODE_BUDGET, options);
  const rate = probe.buffer.sampleRate;
  const channels = channelsOf(probe.buffer);
  return {
    channels,
    rate,
    frames: Math.ceil(seconds * rate) + 2,
    seconds,
    async read(from, count) {
      const out = Array.from({ length: channels }, () => new Float32Array(count));
      let decoded;
      try {
        decoded = await decodeSourceWindow(
          raw,
          blob,
          from / rate,
          (from + count) / rate,
          DECODE_BUDGET,
          options
        );
      } catch (error) {
        if (/outside the/i.test(error.message)) return out; // past the file's end
        throw error;
      }
      const skip = from - Math.round(decoded.offset * rate);
      out.forEach((channel, c) => {
        const data = decoded.buffer.getChannelData(c);
        const start = Math.max(0, skip);
        channel.set(data.subarray(start, Math.max(start, skip + count)), Math.max(0, -skip));
      });
      return out;
    },
  };
}

/** What makes two patterns sound different: the key of the rendered buffer. */
export function patternKey(clip, sampleRate) {
  return `notes:${JSON.stringify([
    sampleRate,
    clip.duration,
    clip.instrument,
    clip.assetId,
    clip.sampleRoot,
    clip.instrumentSettings,
    clip.notes,
  ])}`;
}

/** An instrument pattern, rendered the way the old engine's export schedules it. */
export async function patternSource(raw, clip, sampleRate) {
  const samples = new Map();
  if (clip.instrument === 'sampler')
    samples.set(
      clip.assetId,
      await raw.decodeAudioData(await (await blobOf(clip.assetId)).arrayBuffer())
    );
  const channels = samples.size ? channelsOf(samples.get(clip.assetId)) : 1;
  const frames = Math.ceil(clip.duration * sampleRate) + 1;
  const offline = new OfflineAudioContext(channels, frames, sampleRate);
  const output = offline.createGain();
  output.connect(offline.destination);
  for (const note of clip.notes || []) {
    const end = Math.min(clip.duration, note.time + note.duration);
    if (end <= note.time) continue;
    instrumentVoice(
      offline,
      output,
      clip,
      note,
      note.time,
      end - note.time,
      0,
      samples,
      end - note.time
    );
  }
  const rendered = await offline.startRendering();
  const data = Array.from({ length: channels }, (_, c) => rendered.getChannelData(c));
  return {
    channels,
    rate: sampleRate,
    frames,
    async read(from, count) {
      return data.map((channel) => {
        const out = new Float32Array(count);
        out.set(channel.subarray(from, from + count));
        return out;
      });
    },
  };
}

/**
 * Opens what `song`'s clips need in `store`. Returns clip id -> { key, slot, rate }, and
 * closes sources no clip uses any more (`close`: keys to give back once the change is in).
 */
export async function openSources(song, { raw, store, sampleRate, providers }) {
  const needs = new Map();
  const keyOf = new Map();
  for (const spec of song.clips) {
    const clip = spec.source;
    const midi = clip.kind === 'midi';
    const key = midi ? patternKey(clip, sampleRate) : `file:${clip.assetId}`;
    const end = Math.max(
      clip.sourceDuration || 0,
      spec.offsetSeconds + spec.lateSeconds + clip.duration * spec.rate
    );
    const need = needs.get(key) || { clip, midi, seconds: 0 };
    need.seconds = Math.max(need.seconds, end);
    needs.set(key, need);
    keyOf.set(spec.id, key);
  }
  if (needs.size > LIMITS.sources)
    throw new Error('Too many different audio files for the new engine.');
  const opened = new Map();
  for (const [key, need] of needs) {
    const have = store.sources.get(key);
    if (have && !need.midi && have.seconds < need.seconds - 1e-9) store.close(key);
    opened.set(
      key,
      await store.open(key, () =>
        need.midi
          ? providers.pattern(raw, need.clip, sampleRate)
          : providers.file(raw, need.clip.assetId, need.seconds)
      )
    );
  }
  const sources = new Map();
  for (const [id, key] of keyOf)
    sources.set(id, { key, slot: opened.get(key).slot, rate: opened.get(key).rate });
  const unused = [...store.sources.keys()].filter((key) => !needs.has(key));
  return { sources, unused };
}

/** The stretches of source audio that `song` reads between two transport samples. */
export function rangesFor(song, sources, sampleRate, from, to) {
  const ranges = [];
  for (const spec of song.clips) {
    const source = sources.get(spec.id);
    if (!source) continue;
    const a = Math.max(from, spec.startSample);
    const b = Math.min(to, spec.startSample + spec.length);
    if (b <= a) continue;
    const step = (spec.rate * source.rate) / sampleRate;
    const first = firstFrame(spec, source.rate) - 1;
    ranges.push({
      at: a,
      key: source.key,
      from: first + (a - spec.startSample) * step,
      to: first + (b - spec.startSample) * step + 3,
    });
  }
  return ranges.sort((x, y) => x.at - y.at);
}
