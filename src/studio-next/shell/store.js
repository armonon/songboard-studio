// Projects on this device. IndexedDB holds them; localStorage holds a journal of the open
// one, written in the same turn as each change, so a reload or a crash between a change and
// the end of its IndexedDB transaction loses nothing.
//
// Database "songboard-projects", version 2:
//   projects { id, seq, writer, doc }   doc without audio
//   history  { id, seq, past, future }  undo and redo, the last KEPT steps each way; the
//                                       documents share what did not change, on disk too
//   assets   { id, project, channels }  audio, never changed once written
//   versions { id, n, doc }     earlier states of a project, the last VERSIONS of them; `n` is
//                               when it was kept
//
// `seq` counts the changes to a project. `writer` names the tab that wrote. A tab whose
// project was written by another tab since it last read it does not write over it.

const DB = 'songboard-projects';
const journalKey = (id) => `songboard.journal.${id}`;
const CURRENT = 'songboard.current';
const DELETED = 'songboard.deleted'; // { id: when }: deleted in the Library, still undoable
export const KEPT = 50;
export const VERSIONS = 20;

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

/** The document without its audio, and the audio apart. `ids` keeps one id per recording. */
export function pack(doc, ids, newId) {
  const assets = [];
  const tracks = doc.make.tracks.map((track) => {
    if (!track.sample) return track;
    const { name, rate, channels } = track.sample;
    if (!ids.has(channels)) ids.set(channels, newId());
    assets.push({ id: ids.get(channels), project: doc.id, channels });
    return { ...track, sample: { name, rate, asset: ids.get(channels) } };
  });
  return { stored: { ...doc, make: { ...doc.make, tracks } }, assets };
}

/** Audio put back. A track whose audio is missing is returned in `lost` and left out. */
export function unpack(stored, assets, ids) {
  const lost = [];
  const tracks = stored.make.tracks.flatMap((track) => {
    if (!track.sample) return [track];
    const channels = assets.get(track.sample.asset);
    if (!channels) {
      lost.push(track.id);
      return [];
    }
    ids.set(channels, track.sample.asset);
    const { name, rate } = track.sample;
    return [{ ...track, sample: { name, rate, channels } }];
  });
  return { doc: { ...stored, make: { ...stored.make, tracks } }, lost };
}

export function createStore({
  indexedDB = globalThis.indexedDB,
  storage = globalThis.localStorage,
  newId = () => globalThis.crypto.randomUUID(),
} = {}) {
  const writer = newId();
  const ids = new WeakMap(); // channels -> asset id
  const written = new Set(); // asset ids known to be on disk
  const bases = new Map(); // project id -> the last seq this tab knows is on disk
  let opened = null;
  const open = () => {
    opened ||= new Promise((resolve, reject) => {
      const made = indexedDB.open(DB, 2);
      made.onupgradeneeded = (event) => {
        if (!event.oldVersion) {
          made.result.createObjectStore('projects', { keyPath: 'id' });
          made.result.createObjectStore('history', { keyPath: 'id' });
          made.result
            .createObjectStore('assets', { keyPath: 'id' })
            .createIndex('project', 'project');
        }
        made.result.createObjectStore('versions', { keyPath: ['id', 'n'] });
      };
      made.onsuccess = () => {
        // A tab with a newer database waits for the older ones to let go.
        made.result.onversionchange = () => made.result.close();
        resolve(made.result);
      };
      made.onerror = () => reject(made.error);
    });
    return opened;
  };
  const journalOf = (id) => {
    try {
      return JSON.parse(storage.getItem(journalKey(id)));
    } catch {
      return null;
    }
  };

  const hidden = () => {
    try {
      return JSON.parse(storage.getItem(DELETED)) || {};
    } catch {
      return {};
    }
  };
  const hide = (id, when) => {
    const all = hidden();
    if (when) all[id] = when;
    else delete all[id];
    storage.setItem(DELETED, JSON.stringify(all));
  };

  const rangeOf = (id) => IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]);
  const versionsOf = async (id) => {
    const db = await open();
    return request(db.transaction('versions').objectStore('versions').getAll(rangeOf(id)));
  };

  return {
    current: () => storage.getItem(CURRENT),
    setCurrent: (id) => storage.setItem(CURRENT, id),

    /** In the same turn as the change. Storage that is full or closed is not an error here. */
    journal(doc, seq) {
      const { stored } = pack(doc, ids, newId);
      try {
        storage.setItem(
          journalKey(doc.id),
          JSON.stringify({ seq, writer, base: bases.get(doc.id) ?? 0, doc: stored })
        );
      } catch {
        /* the IndexedDB write that follows is the one that must succeed */
      }
    },

    /** false: another tab has written this project since; nothing was written. */
    async save(doc, seq, { past = [], future = [] } = {}) {
      const db = await open();
      const assets = [];
      const packed = (one) => {
        const made = pack(one, ids, newId);
        assets.push(...made.assets);
        return made.stored;
      };
      const stored = packed(doc);
      const steps = {
        past: past.slice(-KEPT).map(packed),
        future: future.slice(0, KEPT).map(packed),
      };
      const tx = db.transaction(['projects', 'history', 'assets'], 'readwrite');
      const done = finished(tx);
      const projects = tx.objectStore('projects');
      const old = await request(projects.get(doc.id));
      if (old && old.writer !== writer && old.seq > (bases.get(doc.id) ?? 0)) {
        await done;
        return false;
      }
      for (const asset of assets) if (!written.has(asset.id)) tx.objectStore('assets').put(asset);
      projects.put({ id: doc.id, seq, writer, doc: stored });
      tx.objectStore('history').put({ id: doc.id, seq, ...steps });
      await done;
      for (const asset of assets) written.add(asset.id);
      bases.set(doc.id, seq);
      // On disk now: the journal of this change, if no later one has replaced it, can go. One
      // journal at a time stays in localStorage, however many projects there are.
      const journal = journalOf(doc.id);
      if (journal?.writer === writer && journal.seq <= seq) storage.removeItem(journalKey(doc.id));
      return true;
    },

    /** { doc, past, future, seq, lost, recovered } or null when there is no such project. */
    async load(id) {
      const db = await open();
      const tx = db.transaction(['projects', 'history', 'assets'], 'readonly');
      const [record, steps, rows] = await Promise.all([
        request(tx.objectStore('projects').get(id)),
        request(tx.objectStore('history').get(id)),
        request(tx.objectStore('assets').index('project').getAll(id)),
      ]);
      const assets = new Map(rows.map((row) => [row.id, row.channels]));
      for (const row of rows) written.add(row.id);
      const journal = journalOf(id);
      // The journal is newer when it follows from what is on disk, and its audio is there.
      const newer =
        journal &&
        (!record ||
          (journal.seq > record.seq &&
            (journal.writer === record.writer || journal.base >= record.seq))) &&
        unpack(journal.doc, assets, ids).lost.length === 0;
      const found = newer ? journal : record;
      if (!found) return null;
      bases.set(id, record?.seq ?? 0);
      const { doc, lost } = unpack(found.doc, assets, ids);
      // A step whose audio is gone is left out whole.
      const whole = (list) =>
        list.flatMap((one) => {
          const made = unpack(one, assets, ids);
          return made.lost.length ? [] : [made.doc];
        });
      let past = whole(steps?.past ?? []);
      let future = whole(steps?.future ?? []);
      // Recovered from the journal: what is on disk is one step back.
      if (newer && record) {
        past = [...past, ...whole([record.doc])].slice(-KEPT);
        future = [];
      }
      return { doc, past, future, seq: found.seq, lost, recovered: Boolean(newer) };
    },

    /** Keeps this state as an earlier version, unless the newest one is the same state. */
    async keepVersion(doc, n = Date.now()) {
      const have = await versionsOf(doc.id);
      if (have.at(-1)?.doc.updatedAt === doc.updatedAt) return;
      const { stored, assets } = pack(doc, ids, newId);
      const db = await open();
      const tx = db.transaction(['versions', 'assets'], 'readwrite');
      const done = finished(tx);
      for (const asset of assets) if (!written.has(asset.id)) tx.objectStore('assets').put(asset);
      tx.objectStore('versions').put({ id: doc.id, n, doc: stored });
      for (const old of have.slice(0, Math.max(0, have.length + 1 - VERSIONS)))
        tx.objectStore('versions').delete([doc.id, old.n]);
      await done;
      for (const asset of assets) written.add(asset.id);
    },

    /** Newest first: [{ n, doc }], the documents without their audio. */
    async versions(id) {
      return (await versionsOf(id)).reverse().map(({ n, doc }) => ({ n, doc }));
    },

    /** One earlier version with its audio, or null. */
    async version(id, n) {
      const db = await open();
      const tx = db.transaction(['versions', 'assets'], 'readonly');
      const [found, rows] = await Promise.all([
        request(tx.objectStore('versions').get([id, n])),
        request(tx.objectStore('assets').index('project').getAll(id)),
      ]);
      if (!found) return null;
      return unpack(found.doc, new Map(rows.map((row) => [row.id, row.channels])), ids).doc;
    },

    /**
     * Everything kept, as one text: a recording whose id is not in it is used by no project,
     * no Undo and no earlier version. `history: false` leaves out the last two.
     */
    async references({ history = true } = {}) {
      const db = await open();
      const names = history ? ['projects', 'history', 'versions'] : ['projects'];
      const tx = db.transaction(names, 'readonly');
      const rows = await Promise.all(names.map((n) => request(tx.objectStore(n).getAll())));
      const journals = rows[0].map((r) => storage.getItem(journalKey(r.id)) ?? '');
      return JSON.stringify(rows) + journals.join('');
    },

    /** Drops every project's Undo steps and earlier versions. */
    async forgetHistory() {
      const db = await open();
      const tx = db.transaction(['history', 'versions'], 'readwrite');
      const done = finished(tx);
      tx.objectStore('history').clear();
      tx.objectStore('versions').clear();
      await done;
    },

    /** Drops audio that no project state points at. */
    async prune(id) {
      const db = await open();
      const tx = db.transaction(['projects', 'history', 'assets', 'versions'], 'readwrite');
      const done = finished(tx);
      const [record, steps, keys, versions] = await Promise.all([
        request(tx.objectStore('projects').get(id)),
        request(tx.objectStore('history').get(id)),
        request(tx.objectStore('assets').index('project').getAllKeys(id)),
        request(tx.objectStore('versions').getAll(rangeOf(id))),
      ]);
      const docs = [record?.doc, ...(steps?.past ?? []), ...(steps?.future ?? [])];
      docs.push(...versions.map((v) => v.doc));
      const used = new Set(docs.flatMap((d) => d?.make.tracks.map((t) => t.sample?.asset) ?? []));
      for (const key of keys)
        if (!used.has(key)) {
          tx.objectStore('assets').delete(key);
          written.delete(key);
        }
      await done;
    },

    /** Newest first. A deleted project that can still be brought back is left out. */
    async list() {
      const db = await open();
      const all = await request(db.transaction('projects').objectStore('projects').getAll());
      const gone = hidden();
      return all
        .filter((r) => !gone[r.id])
        .map((r) => r.doc)
        .sort((a, b) => b.updatedAt - a.updatedAt);
    },

    /** Deleted so that it can be brought back: nothing is erased until `remove`. */
    hide: (id, when = Date.now()) => hide(id, when),
    unhide: (id) => hide(id, 0),
    hidden,

    /** Erases the project. Gives every state that was kept of it, without audio. */
    async remove(id) {
      const db = await open();
      const names = ['projects', 'history', 'assets', 'versions'];
      const tx = db.transaction(names, 'readwrite');
      const done = finished(tx);
      const [record, steps, keys, versions] = await Promise.all([
        request(tx.objectStore('projects').get(id)),
        request(tx.objectStore('history').get(id)),
        request(tx.objectStore('assets').index('project').getAllKeys(id)),
        request(tx.objectStore('versions').getAll(rangeOf(id))),
      ]);
      const docs = [record?.doc, ...(steps?.past ?? []), ...(steps?.future ?? [])];
      docs.push(...versions.map((v) => v.doc), journalOf(id)?.doc);
      tx.objectStore('projects').delete(id);
      tx.objectStore('history').delete(id);
      for (const key of keys) {
        tx.objectStore('assets').delete(key);
        written.delete(key);
      }
      for (const { n } of versions) tx.objectStore('versions').delete([id, n]);
      await done;
      storage.removeItem(journalKey(id));
      bases.delete(id);
      hide(id, 0);
      return docs.filter(Boolean);
    },

    /** Bytes used and allowed for this site, as the browser estimates them, and whether it has
     * agreed not to erase them when the disk fills up; or null. */
    async usage() {
      const storage = globalThis.navigator?.storage;
      const [estimate, kept] = await Promise.all([storage?.estimate?.(), storage?.persisted?.()]);
      return estimate?.quota ? { used: estimate.usage || 0, quota: estimate.quota, kept } : null;
    },
  };
}
