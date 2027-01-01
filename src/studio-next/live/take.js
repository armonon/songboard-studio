// A set is written to disk while it is being recorded, so that a reload, a crash or leaving
// the screen costs at most the last moment of it, not the whole performance.
import { deviceLocks } from '../cloud/locks.js';
import { blocksOf } from './arrange.js';
import { addEvent, setProblems } from './setFormat.js';
import * as disk from './store.js';

const EVERY = 500; // ms between two writes
const lockOf = (made) => `songboard-live-take-${made}`;

/** The project a recording makes: its moves up to `end`, timed from `start`. */
export function assemble({ set: { songs, ...head }, events, start, end, bpm }) {
  const set = { ...head, songs, events: [] };
  let beat = 0,
    last = start;
  for (const e of [...events].sort((a, b) => a.frame - b.frame)) {
    if (e.frame > end) continue;
    beat += (((e.frame - last) / set.sampleRate) * bpm) / 60;
    addEvent(set, Math.max(0, e.frame - start), beat, e.type, e.fields);
    last = e.frame;
    if (e.type === 'tempo') bpm = e.fields.bpm;
  }
  const errors = setProblems(set);
  if (errors.length) throw Error(errors.join(', '));
  return { set, blocks: blocksOf(set), tempo: set.events[0].bpm };
}

/** Keeps `rec` on disk until `release`. `frame()` is the time now. */
export class TakeKeeper {
  constructor(rec, frame, { store = disk, locks = deviceLocks(), onTrouble } = {}) {
    Object.assign(this, { rec, frame, store, onTrouble });
    this.sent = 0;
    this.n = 0;
    this.queue = Promise.resolve();
    // Held by this tab while it records. The browser lets go if the tab dies.
    const closed = new Promise((resolve) => (this.release = resolve));
    locks.request(lockOf(rec.set.made), () => closed);
    this.songs = this.write();
    this.timer = setInterval(() => {
      if (!this.busy) this.write().catch(() => this.trouble());
    }, EVERY);
    this.hidden = () => this.write().catch(() => {});
    globalThis.addEventListener?.('pagehide', this.hidden);
    this.songs.catch(() => this.trouble());
  }
  trouble() {
    if (this.told) return;
    this.told = true;
    this.onTrouble?.();
  }
  write(end = this.frame()) {
    this.busy = true;
    const job = this.queue.then(async () => {
      const { set, events, frame, bpm } = this.rec;
      const upTo = events.length;
      await this.store.writeTake(
        { set, start: frame, end, bpm },
        this.n,
        events.slice(this.sent, upTo)
      );
      this.sent = upTo;
      this.n++;
    });
    this.queue = job
      .catch(() => {})
      .then(() => {
        this.busy = false;
      });
    return job;
  }
  /** The song is saved after the take that names it, so that nothing deletes it as unused. */
  song(asset) {
    this.songs = this.songs.then(() => this.write()).then(() => this.store.saveSource(asset));
    this.songs.catch(() => this.trouble());
  }
  /** No more writes by itself: a write after the set is saved would bring the take back. */
  quiet() {
    clearInterval(this.timer);
    globalThis.removeEventListener?.('pagehide', this.hidden);
  }
  /** Resolves when the songs and every move are on disk. */
  async stop(end = this.frame()) {
    this.quiet();
    await Promise.allSettled([this.write(end), this.songs]);
    // Again for any song whose first try failed; one that is there is not written twice.
    for (const asset of this.rec.sources) await this.store.saveSource(asset);
  }
}

/**
 * Makes a saved set of a recording that never finished. Waits while a tab is still making it.
 * Gives { project }, { lost: true } when its songs never reached the disk, or null when there
 * was nothing to keep.
 */
export async function recover(
  made,
  { store = disk, locks = deviceLocks(), signal = new AbortController().signal } = {}
) {
  return locks.request(lockOf(made), { signal }, async () => {
    const take = !signal.aborted && (await store.readTake(made));
    if (!take) return null;
    let { end } = take;
    for (const e of take.events)
      if (e.type === 'load' && !(await store.hasSource(take.set.songs[e.fields.ref].hash)))
        end = Math.min(end, e.frame - 1);
    let project = null;
    if (end > take.start) {
      const events = take.events.filter((e) => e.frame <= end);
      const { bpm } = events.find((e) => e.type === 'tempo')?.fields ?? take;
      events.push({ frame: end, type: 'end', fields: { changes: [] } });
      project = assemble({ ...take, events, end, bpm });
    }
    if (project?.blocks.length) {
      await store.save(project);
      return { project };
    }
    await store.dropTake(made);
    return end < take.end ? { lost: true } : null;
  });
}
/** Every one of them. One that cannot be made into a set is left on disk as it is. */
export async function recoverAll({ store = disk, ...options } = {}) {
  return Promise.all(
    (await store.read(null, 'takes')).map((made) =>
      recover(made, { store, ...options }).catch((error) => {
        if (!options.signal?.aborted) console.error('Recording not recovered:', error);
        return null;
      })
    )
  );
}
