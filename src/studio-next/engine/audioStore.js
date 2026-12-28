// Audio in the engine's memory, in windows of LIMITS.chunk frames. Whoever plays says which
// stretches it needs next, soonest first; the store reads and sends the missing windows and
// gives back the least recently needed ones when the budget is full. A stretch that does not
// fit in the budget at all is not loaded: the engine plays silence there and counts it.
import { LIMITS } from './engineProtocol.js';

export const CHUNK_BYTES = LIMITS.chunk * 2 * 4;
export const AUDIO_BUDGET = 160 * 1024 * 1024; // of the engine's fixed 256 MB
const READ_CHUNKS = 8; // windows decoded in one read (about 5 s of audio)

export class AudioStore {
  /** `post(message, transfer)` reaches the engine. */
  constructor(post, budget = AUDIO_BUDGET) {
    this.post = post;
    this.room = Math.floor(budget / CHUNK_BYTES);
    this.sources = new Map(); // key -> { slot, channels, rate, frames, read, chunks: Set }
    this.opening = new Map();
    this.used = new Map(); // "key#index" -> when it was last needed
    this.freeSlots = Array.from({ length: LIMITS.sources }, (_, i) => LIMITS.sources - 1 - i);
    this.tick = 0;
    this.pastBudget = false;
  }

  /** `describe()` resolves to { channels, rate, frames, read(from, count) }. */
  async open(key, describe) {
    const have = this.sources.get(key);
    if (have) return have;
    let pending = this.opening.get(key);
    if (!pending) {
      pending = describe().then((source) => {
        const slot = this.freeSlots.pop();
        if (slot === undefined) throw new Error('Too many different audio files at once.');
        const entry = { ...source, slot, chunks: new Set() };
        this.post({
          type: 'srcOpen',
          slot,
          channels: entry.channels,
          frames: entry.frames,
        });
        this.sources.set(key, entry);
        return entry;
      });
      this.opening.set(key, pending);
      pending.finally(() => this.opening.delete(key)).catch(() => {});
    }
    return pending;
  }

  close(key) {
    const source = this.sources.get(key);
    if (!source) return;
    for (const index of source.chunks) this.used.delete(`${key}#${index}`);
    this.post({ type: 'sourceFree', slot: source.slot });
    this.freeSlots.push(source.slot);
    this.sources.delete(key);
  }

  evictOne(keep) {
    let oldest = null;
    let when = Infinity;
    for (const [id, tick] of this.used)
      if (tick < when && !keep.has(id)) {
        oldest = id;
        when = tick;
      }
    if (!oldest) return false;
    const at = oldest.lastIndexOf('#');
    const source = this.sources.get(oldest.slice(0, at));
    const index = Number(oldest.slice(at + 1));
    source.chunks.delete(index);
    this.used.delete(oldest);
    this.post({ type: 'srcDrop', slot: source.slot, index });
    return true;
  }

  /**
   * Makes `ranges` ([{ key, from, to }] in source frames, soonest first) resident. Every key
   * must be open. Resolves to false when some of it did not fit.
   */
  async require(ranges, { cancelled } = {}) {
    this.tick += 1;
    const keep = new Set();
    const wanted = [];
    let fits = true;
    for (const { key, from, to } of ranges) {
      const source = this.sources.get(key);
      if (!source) continue;
      const first = Math.max(0, Math.floor(from / LIMITS.chunk));
      const last = Math.floor((Math.min(source.frames, Math.ceil(to)) - 1) / LIMITS.chunk);
      for (let index = first; index <= last; index += 1) {
        const id = `${key}#${index}`;
        if (keep.has(id)) continue;
        if (keep.size >= this.room) {
          fits = false;
          continue;
        }
        keep.add(id);
        if (source.chunks.has(index)) this.used.set(id, this.tick);
        else wanted.push({ key, source, index });
      }
    }
    this.pastBudget = !fits;
    for (let i = 0; i < wanted.length; ) {
      const { key, source, index } = wanted[i];
      let count = 1;
      while (
        count < READ_CHUNKS &&
        wanted[i + count]?.key === key &&
        wanted[i + count].index === index + count
      )
        count += 1;
      const from = index * LIMITS.chunk;
      const data = await source.read(from, Math.min(source.frames - from, count * LIMITS.chunk));
      if (cancelled?.() || this.sources.get(key) !== source) return false;
      for (let part = 0; part < count; part += 1, i += 1) {
        const id = `${key}#${index + part}`;
        if (source.chunks.has(index + part)) continue;
        while (this.used.size >= this.room && this.evictOne(keep));
        const pieces = data.map((channel) => {
          const piece = new Float32Array(LIMITS.chunk);
          piece.set(channel.subarray(part * LIMITS.chunk, (part + 1) * LIMITS.chunk));
          return piece;
        });
        this.post(
          { type: 'srcChunk', slot: source.slot, index: index + part, data: pieces },
          pieces.map((piece) => piece.buffer)
        );
        source.chunks.add(index + part);
        this.used.set(id, this.tick);
      }
    }
    return fits;
  }

  bytes() {
    return this.used.size * CHUNK_BYTES;
  }
}
