// The audio of recordings, written while they are made. IndexedDB "songboard-recordings":
//   recordings { id, project, rate, meta, done, channels? }   meta: what is needed to put the
//                                                  take in the project if the page is closed
//   chunks     { rec, i, data, right? }            key [rec, i]; Float32Arrays
// Float, one channel or two (`channels: 2`, the left in `data`). A recording is never changed after it is done, and is not deleted when a take
// is: Undo brings the take back.

const DB = 'songboard-recordings';

const request = (made) =>
  new Promise((resolve, reject) => {
    made.onsuccess = () => resolve(made.result);
    made.onerror = () => reject(made.error);
  });
const finished = (tx) =>
  new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('aborted'));
  });

const joined = (parts) => {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};

export function createTakeStore({ indexedDB = globalThis.indexedDB } = {}) {
  let opened = null;
  const open = () => {
    opened ||= new Promise((resolve, reject) => {
      const made = indexedDB.open(DB, 1);
      made.onupgradeneeded = () => {
        made.result.createObjectStore('recordings', { keyPath: 'id' });
        made.result.createObjectStore('chunks', { keyPath: ['rec', 'i'] });
      };
      made.onsuccess = () => resolve(made.result);
      made.onerror = () => reject(made.error);
    });
    return opened;
  };
  const write = async (name, fn) => {
    const tx = (await open()).transaction(name, 'readwrite');
    const done = finished(tx);
    fn(tx.objectStore(name));
    await done;
  };
  const read = async (name, fn) =>
    request(fn((await open()).transaction(name, 'readonly').objectStore(name)));
  const range = (id) => IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]);

  /** The stored pieces in order, up to the first missing one. */
  const pieces = async (id) => {
    const rows = await read('chunks', (s) => s.getAll(range(id)));
    let count = 0;
    while (rows[count]?.i === count) count += 1;
    return rows.slice(0, count);
  };
  /** [samples] or [left, right]; null when there are none. */
  const channels = async (id) => {
    const rows = await pieces(id);
    const left = joined(rows.map((r) => r.data));
    if (!left.length) return null;
    return rows[0].right ? [left, joined(rows.map((r) => r.right))] : [left];
  };

  return {
    put: (record) => write('recordings', (s) => s.put(record)),
    chunk: (rec, i, data, right) =>
      write('chunks', (s) => s.put(right ? { rec, i, data, right } : { rec, i, data })),
    get: (id) => read('recordings', (s) => s.get(id)),
    all: () => read('recordings', (s) => s.getAll()),
    async list(project) {
      return (await read('recordings', (s) => s.getAll())).filter((r) => r.project === project);
    },
    channels,
    /** One channel, for drawing and listening to: the mean of the two; null when empty. */
    async samples(id) {
      const [left, right] = (await channels(id)) ?? [];
      if (!right) return left ?? null;
      return left.map((v, i) => (v + right[i]) / 2);
    },
    async remove(id) {
      await write('chunks', (s) => s.delete(range(id)));
      await write('recordings', (s) => s.delete(id));
    },
  };
}

/** `count` heights from 0 to 1, for drawing. */
export function peaksOf(data, count) {
  const step = data.length / count;
  return Array.from({ length: count }, (_, i) => {
    let peak = 0;
    for (let j = Math.floor(i * step); j < Math.floor((i + 1) * step); j += 1)
      peak = Math.max(peak, Math.abs(data[j]));
    return Math.round(Math.min(1, Math.sqrt(peak)) * 100) / 100;
  });
}
