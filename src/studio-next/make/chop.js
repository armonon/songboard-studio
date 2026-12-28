// Where a sample is cut. `from` and `to` are the stretch that is cut, in frames.

export function mixDown(channels, from, to) {
  const out = new Float32Array(Math.max(0, to - from));
  for (const channel of channels)
    for (let i = 0; i < out.length; i += 1) out[i] += channel[from + i] / channels.length;
  return out;
}

/** The starts of the pieces, rising, the first at `from`. At most `pieces`. */
export function cutStarts({ by, pieces, from, to, rate, bpm, hits }) {
  const length = to - from;
  if (length <= 0) return [];
  if (by === 'even')
    return Array.from({ length: pieces }, (_, i) => from + Math.round((i * length) / pieces));
  if (by === 'beats') {
    const beat = (rate * 60) / bpm;
    const count = Math.max(1, Math.ceil(length / beat - 1e-6));
    const each = Math.ceil(count / pieces);
    return Array.from({ length: Math.ceil(count / each) }, (_, i) =>
      Math.round(from + i * each * beat)
    );
  }
  // By hits: the strongest ones, in time order. The stretch's start is always a piece.
  const close = Math.round(rate * 0.02);
  const inside = hits
    .map((h) => ({ at: from + h.at, strength: h.strength }))
    .filter((h) => h.at > from + close && h.at < to - close)
    .sort((a, b) => b.strength - a.strength)
    .slice(0, pieces - 1)
    .map((h) => h.at);
  return [from, ...inside.sort((a, b) => a - b)];
}

/** Onsets of `mono` with their strengths, from the instruments' module. */
export function findHits(x, mono, rate, sensitivity = 0.6) {
  const slices = x.sat_slices_create(rate);
  const at = x.sat_inst_buffer_create(mono.length);
  if (!slices || !at) throw new Error('out of memory');
  new Float32Array(x.memory.buffer, at, mono.length).set(mono);
  const count = x.sat_slices_detect(slices, at, mono.length, sensitivity);
  const hits = [];
  for (let i = 0; i < count; i += 1)
    hits.push({ at: x.sat_slices_at(slices, i), strength: x.sat_slices_strength(slices, i) });
  x.sat_inst_buffer_destroy(at);
  x.sat_slices_destroy(slices);
  return hits;
}

export const piecesOf = (starts, to) =>
  starts.map((start, i) => ({ start, end: starts[i + 1] ?? to }));

/** Heights 0..1 of `count` bars of a drawn waveform over a stretch of the audio. */
export function shapeOf(channels, from, to, count) {
  const out = Array(count).fill(0);
  let top = 0;
  for (let i = 0; i < count; i += 1) {
    const a = from + Math.floor((i * (to - from)) / count);
    const b = from + Math.floor(((i + 1) * (to - from)) / count);
    for (let s = a; s < b; s += 1) out[i] = Math.max(out[i], Math.abs(channels[0][s]));
    top = Math.max(top, out[i]);
  }
  return out.map((v) => (top > 0 ? v / top : 0));
}
