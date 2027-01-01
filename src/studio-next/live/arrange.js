import { Voice } from './mixer.worklet.js';
import { SIDES } from './setFormat.js';

const VOICES = SIDES * 4;

// Split a row only at a new start or a stem switch. Blend/level moves remain
// editable gain points inside the block. The head of a cut keeps its glide.
export function blocksOf(set) {
  const open = Array(VOICES).fill(null),
    blocks = [];
  const end = set.events.at(-1).at;
  const positions = new Array(VOICES).fill(0),
    starts = new Array(VOICES).fill(0);
  const armed = Array(VOICES).fill(false),
    gains = new Array(VOICES).fill(0);
  const refs = Array(SIDES).fill(null);
  for (const e of set.events) {
    if (e.type === 'load') refs[e.song] = e.ref;
    for (const c of e.changes || []) {
      const i = c.index;
      let b = open[i];
      if (c.pos != null || c.playing === false) {
        if (b) b.end = Math.min(e.at, b.end);
        b = open[i] = null;
        if (c.pos != null) {
          positions[i] = c.pos;
          starts[i] = e.at;
        }
      }
      if (c.playing != null) armed[i] = c.playing;
      if (c.gain != null) gains[i] = c.gain;
      if (!armed[i]) continue;
      if (!b || b.end <= e.at) {
        if (c.muted) continue;
        b = {
          index: i,
          ref: refs[i >> 2],
          at: e.at,
          end,
          pos: positions[i] + e.at - starts[i],
          db: 0,
          pitch: c.pitch || 0,
          bpm: c.bpm,
          loop: c.loop,
          treatment: c.treatment,
          points: [],
        };
        blocks.push(b);
        open[i] = b;
      } else if (!c.muted) b.end = end;
      b.points.push({
        at: e.at - b.at,
        gain: gains[i],
        glide: c.glide || 0,
        tone: c.tone,
        cutoff: c.cutoff,
      });
      if (c.muted) b.end = Math.min(end, e.at + (c.glide || 0));
    }
  }
  return blocks.filter((b) => b.end > b.at);
}
export function cut(block, frame) {
  if (frame <= block.at || frame >= block.end) return [block];
  const shift = frame - block.at;
  return [
    { ...block, end: frame },
    {
      ...block,
      at: frame,
      pos: block.pos + shift,
      points: block.points.map((p) => ({ ...p, at: p.at - shift })),
    },
  ];
}
export function paint(b, data, l, r, scale = 1) {
  const voice = new Voice();
  const start = Math.round(b.at * scale),
    end = Math.min(l.length, Math.round(b.end * scale));
  const loop = b.loop
    ? { start: Math.round(b.loop.start * scale), end: Math.round(b.loop.end * scale) }
    : null;
  // A cut can fall inside a filter transient or a gain glide. Recreate
  // that history from the original trigger without writing into earlier clips.
  const offset = Math.max(-b.pos, Math.min(0, b.points[0]?.at ?? 0));
  let at = start + Math.round(offset * scale);
  voice.apply({ data, loop, pos: Math.round((b.pos + offset) * scale), playing: true });
  for (const p of b.points) {
    const t = start + Math.round(p.at * scale);
    if (t >= end) break;
    if (t > at) voice.mix(l, r, at, t, start);
    at = Math.max(at, t);
    voice.apply({
      instant: p.at === offset,
      tone: p.tone,
      cutoff: p.cutoff,
      gain: p.gain * 10 ** (b.db / 20),
      glide: Math.round(p.glide * scale),
    });
  }
  voice.mix(l, r, at, end, start);
}
