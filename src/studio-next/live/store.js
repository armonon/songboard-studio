// Live sets on this device. IndexedDB "songboard-live", version 2:
//   sets      made -> { set, blocks, tempo, documentId? }
//   sources   hash -> { shape } with its audio in `channels`, or (version 1) the audio itself
//   channels  [hash, part, channel] -> Float32Array
//   takes     made -> { set, start, end, bpm }   a set still being recorded (take.js)
//   moves     [made, n] -> events                its moves so far, in order
const STORES = ['sources', 'sets', 'channels', 'takes', 'moves'];
const open = () =>
  new Promise((resolve, reject) => {
    const q = indexedDB.open('songboard-live', 2);
    q.onupgradeneeded = () => {
      for (const name of STORES)
        if (!q.result.objectStoreNames.contains(name)) q.result.createObjectStore(name);
    };
    q.onerror = () => reject(q.error);
    q.onsuccess = () => {
      q.result.onversionchange = () => q.result.close();
      resolve(q.result);
    };
  });
const result = (q) =>
  new Promise((resolve, reject) => {
    q.onsuccess = () => resolve(q.result);
    q.onerror = () => reject(q.error);
  });
/** Runs `work` in one transaction. Resolves only when it is on disk. */
async function within(mode, names, work) {
  const d = await open();
  try {
    const tx = d.transaction(names, mode);
    const done = new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error || Error('Storage was closed.'));
    });
    const [value] = await Promise.all([work((name) => tx.objectStore(name)), done]);
    return value;
  } finally {
    d.close();
  }
}
const under = (key) => IDBKeyRange.bound([key], [key, []]);

/** Deletes the songs among `hashes` that no set, finished or not, still uses. */
async function sweep(at, hashes) {
  const [sets, takes] = await Promise.all(
    ['sets', 'takes'].map((name) => result(at(name).getAll()))
  );
  const used = new Set([...sets, ...takes].flatMap(({ set }) => set.songs.map((s) => s.hash)));
  for (const hash of hashes) {
    if (used.has(hash)) continue;
    at('sources').delete(hash);
    at('channels').delete(under(hash));
  }
}

/** Keeps a finished set. The copy made while it was recorded goes in the same transaction. */
export const save = (project) =>
  within('readwrite', ['sets', 'takes', 'moves'], (at) => {
    const { made } = project.set;
    at('sets').put(project, made);
    at('takes').delete(made);
    at('moves').delete(under(made));
  });

/** Keeps a song once. One channel at a time, so that the page can answer in between. */
export async function saveSource({ meta: { hash }, parts }) {
  if (await hasSource(hash)) return;
  for (const [i, part] of parts.entries())
    for (const [c, data] of (part || []).entries()) {
      await within('readwrite', ['channels'], (at) => {
        at('channels').put(data, [hash, i, c]);
      });
      await new Promise((resolve) => setTimeout(resolve));
    }
  // Written last: a song without this row is not whole.
  await within('readwrite', ['sources'], (at) => {
    at('sources').put({ shape: parts.map((p) => p?.length || 0) }, hash);
  });
}
export const hasSource = (hash) =>
  within('readonly', ['sources'], async (at) => (await result(at('sources').getKey(hash))) != null);

/** One row, or every key when none is named. A song comes back as its parts. */
export const read = (key, store = 'sets') =>
  within('readonly', [store, 'channels'], async (at) => {
    if (!key) return result(at(store).getAllKeys());
    const row = await result(at(store).get(key));
    if (!row?.shape) return row;
    return Promise.all(
      row.shape.map((count, i) =>
        count
          ? Promise.all(
              Array.from({ length: count }, (_, c) => result(at('channels').get([key, i, c])))
            )
          : null
      )
    );
  });
export const cacheParts = (key, parts) =>
  within('readwrite', ['sources'], (at) => {
    at('sources').put(parts, key);
  });

/** What the list of saved sets shows, newest first. */
export async function savedSets() {
  const all = await within('readonly', ['sets'], (at) => result(at('sets').getAll()));
  return all
    .map(({ set }) => ({
      made: set.made,
      names: set.songs.map((s) => s.name),
      seconds: (set.events.at(-1)?.at || 0) / set.sampleRate,
    }))
    .sort((a, b) => b.made.localeCompare(a.made));
}
/** Deletes a set and the songs only it used. A project made from it has audio of its own. */
export const deleteSet = (made) =>
  within('readwrite', STORES, async (at) => {
    const found = await result(at('sets').get(made));
    if (!found) return;
    at('sets').delete(made);
    await sweep(
      at,
      found.set.songs.map((s) => s.hash)
    );
  });

export const writeTake = (head, n, events) =>
  within('readwrite', ['takes', 'moves'], (at) => {
    at('takes').put(head, head.set.made);
    if (events.length) at('moves').put(events, [head.set.made, n]);
  });
export const readTake = (made) =>
  within('readonly', ['takes', 'moves'], async (at) => {
    const [head, moves] = await Promise.all([
      result(at('takes').get(made)),
      result(at('moves').getAll(under(made))),
    ]);
    return head && { ...head, events: moves.flat() };
  });
export const dropTake = (made) =>
  within('readwrite', STORES, async (at) => {
    const found = await result(at('takes').get(made));
    at('takes').delete(made);
    at('moves').delete(under(made));
    if (found)
      await sweep(
        at,
        found.set.songs.map((s) => s.hash)
      );
  });
