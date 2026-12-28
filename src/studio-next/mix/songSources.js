// The sound of every strip, all over one length: Make's loops repeated under the recorded
// takes, and each recorded track assembled from the parts picked on the Record screen.
import { segments } from '../record/takes.js';

const BAR = 4; // beats
const FADE = 0.008; // at each end of a part, as the Record screen plays it (recorder.js)

/** Linear is not enough for a voice: a windowed sinc, 32 samples wide. */
export function resample(data, from, to) {
  if (from === to) return data;
  const step = from / to;
  const cut = Math.min(1, to / from);
  const half = 16;
  const out = new Float32Array(Math.floor(data.length / step));
  for (let i = 0; i < out.length; i += 1) {
    const at = i * step;
    const first = Math.ceil(at - half);
    let sum = 0;
    let weight = 0;
    for (let j = first; j <= at + half; j += 1) {
      const x = Math.PI * (j - at) * cut;
      const w = (x ? Math.sin(x) / x : 1) * (0.5 + 0.5 * Math.cos((Math.PI * (j - at)) / half));
      weight += w;
      if (j >= 0 && j < data.length) sum += data[j] * w;
    }
    out[i] = sum / weight;
  }
  return out;
}

/** The recorded tracks that have something to play. */
export const heardTracks = (record) => (record?.tracks ?? []).filter((t) => segments(t).length);

/**
 * One recorded track as `frames` of audio. `buffers`: audio id -> samples at `rate`. A take
 * whose audio is not there is silent; null when none of the track's audio is.
 */
export function takeAudio(track, buffers, { bpm, rate, frames }) {
  const bar = (BAR * 60) / bpm;
  const out = new Float32Array(frames);
  let found = false;
  for (const { take, from, to } of segments(track)) {
    const data = buffers.get(take.audio);
    if (!data) continue;
    found = true;
    const at = Math.round((from - 1) * bar * rate);
    const skip = Math.max(
      0,
      Math.round((take.skip + take.shift + (from - take.from) * bar) * rate)
    );
    const length = Math.min(Math.round((to - from) * bar * rate), data.length - skip, frames - at);
    const fade = Math.round(FADE * rate);
    for (let i = 0; i < length; i += 1)
      out[at + i] += data[skip + i] * Math.min(1, i / fade, (length - i) / fade);
  }
  return found ? out : null;
}

/**
 * A recorded or brought-in track as Arrange holds it: its blocks, placed in beats. A block's
 * offset is seconds from its take's start. Blocks that simply carry on from each other (a
 * split) are joined with no fade, so cutting a block changes nothing until a piece is moved.
 */
export function blockAudio(track, blocks, buffers, { tempo, rate, frames }) {
  const out = new Float32Array(frames);
  const sample = (beat) => Math.round(tempo.secondsAt(beat) * rate);
  const edge = Math.round(FADE * rate);
  const takeOf = (block) => track.takes.find((t) => block.sourceId.endsWith(`:take${t.n}`));
  const carriesOn = (a, b) =>
    a.sourceId === b.sourceId &&
    !a.repeat &&
    !b.repeat &&
    !a.fadeOut &&
    !b.fadeIn &&
    a.gain === b.gain &&
    Math.abs(a.start + a.length - b.start) < 1e-6 &&
    Math.abs(a.offset + tempo.secondsAt(b.start) - tempo.secondsAt(a.start) - b.offset) < 1e-6;
  for (const block of blocks) {
    const take = takeOf(block);
    const data = take && buffers.get(take.audio);
    if (!data) continue;
    const joinedBefore = blocks.some((other) => other !== block && carriesOn(other, block));
    const joinedAfter = blocks.some((other) => other !== block && carriesOn(block, other));
    const gain = 10 ** ((block.gain || 0) / 20);
    const first = sample(block.start);
    const whole = sample(block.start + block.length) - first;
    const fadeIn = block.fadeIn ? sample(block.start + block.fadeIn) - first : 0;
    const fadeOut = block.fadeOut
      ? first + whole - sample(block.start + block.length - block.fadeOut)
      : 0;
    // A repeating block goes round its pass; any other is one pass.
    const every = block.repeat > 0 ? block.repeat : block.length;
    let from = block.repeat > 0 ? block.phase || 0 : 0;
    for (let done = 0; done < block.length - 1e-9; done += every - from, from = 0) {
      const beats = Math.min(every - from, block.length - done);
      const at = sample(block.start + done);
      const into = from ? tempo.secondsAt(block.start + from) - tempo.secondsAt(block.start) : 0;
      const skip = Math.max(0, Math.round((take.skip + take.shift + block.offset + into) * rate));
      const length = Math.min(
        sample(block.start + done + beats) - at,
        data.length - skip,
        frames - at
      );
      for (let i = 0; i < length; i += 1) {
        const within = at - first + i;
        let level = gain;
        if (!joinedBefore || done > 0) level *= Math.min(1, i / edge);
        if (!joinedAfter || done + beats < block.length - 1e-9)
          level *= Math.min(1, (length - i) / edge);
        if (within < fadeIn) level *= within / fadeIn;
        if (whole - within < fadeOut) level *= (whole - within) / fadeOut;
        out[at + i] += data[skip + i] * level;
      }
    }
  }
  return out;
}

/** Make's loop (with what rings out after it) `times` round, the ring over the next round. */
function repeat(data, loop, times) {
  if (times === 1) return data;
  const out = new Float32Array(loop * times + Math.max(0, data.length - loop));
  for (let round = 0; round < times; round += 1) {
    const at = round * loop;
    for (let i = 0; i < data.length && at + i < out.length; i += 1) out[at + i] += data[i];
  }
  return out;
}

/** One side of every buffer: a stereo recording is [left, right], a mono one its samples. */
const sideOf = (buffers, side) =>
  new Map([...buffers].map(([id, data]) => [id, Array.isArray(data) ? data[side] : data]));

/**
 * `made`: renderSources of Make's tracks, or {} when the song has no beat. `record`: the
 * project's record section. `arranged`: arranged.js's description, when Arrange has changed
 * blocks. Returns { [stripId]: { l, r, loop } }.
 */
export function songSources(made, record, buffers, { bpm, rate, arranged }) {
  const tracks = heardTracks(record);
  const changed = arranged?.edited ? arranged : null;
  const loop = Object.values(made)[0]?.loop ?? Math.round((BAR * 60 * rate) / bpm);
  const bar = (BAR * 60 * rate) / bpm;
  let body;
  if (changed) {
    // Make's rendered tracks repeat whole; with none left to repeat, the blocks set the end.
    const following = Object.keys(made).filter((id) => !changed.make[id]);
    const frames = (changed.beats * 60 * rate) / bpm;
    body = following.length ? loop * Math.round(frames / loop) : Math.round(frames);
  } else {
    const end = Math.max(0, ...tracks.flatMap((t) => segments(t).map((s) => (s.to - 1) * bar)));
    body = loop * Math.max(1, Math.ceil((end - 1) / loop));
  }
  const out = {};
  for (const [id, source] of Object.entries(made)) {
    if (changed?.make[id]) {
      out[id] = { l: source.l, r: source.r, loop: body };
    } else {
      const times = Math.round(body / loop);
      out[id] = { l: repeat(source.l, loop, times), r: repeat(source.r, loop, times), loop: body };
    }
  }
  const sides = [sideOf(buffers, 0), sideOf(buffers, 1)];
  const tempo = { secondsAt: (beat) => (beat * 60) / bpm };
  for (const track of tracks) {
    const stereo = track.takes.some((take) => Array.isArray(buffers.get(take.audio)));
    const blocks = changed?.takes[track.id];
    const one = (side) =>
      blocks
        ? blockAudio(track, blocks, sides[side], { tempo, rate, frames: body })
        : takeAudio(track, sides[side], { bpm, rate, frames: body });
    const left = one(0);
    if (left) out[track.id] = { l: left, r: stereo ? one(1) : left, loop: body };
  }
  return out;
}
