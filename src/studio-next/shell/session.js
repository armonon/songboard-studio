// The open project, its undo history and its saving. Screens read `state` and call the
// actions; nothing else writes projects.
import { holdOpen } from '../cloud/locks.js';
import { askToKeep } from './keepStorage.js';
import { migrate, newDocument, readable } from './document.js';
import { change, redo, startHistory, undo } from './history.js';

const VERSION_EVERY = 2 * 60 * 1000; // ms of changes between two earlier versions

/**
 * saving: 'saved' | 'saving' | 'failed' (the device refused) | 'elsewhere' (another tab).
 * problem: null | 'newer' | 'bad' (the project asked for cannot be opened).
 */
export function createSession(
  store,
  { newId = () => globalThis.crypto.randomUUID(), word = 'Project' } = {}
) {
  let state = { history: null, saving: 'saved', problem: null, lost: [] };
  let seq = 0;
  let pending = null; // the newest { history, seq } not yet being written
  let writing = null;
  let starting = null;
  const listeners = new Set();
  // Online saving writes nothing into a project some tab holds (cloud/locks.js). The browser
  // lets go by itself when the tab is closed or crashes.
  let hold = null;
  let versionAt = 0; // when the open project's state was last kept as an earlier version
  const set = (part) => {
    state = { ...state, ...part };
    for (const fn of listeners) fn();
  };

  async function pump() {
    while (pending) {
      const { history, seq: at } = pending;
      pending = null;
      try {
        if (!(await store.save(history.now, at, history))) {
          pending = null;
          set({ saving: 'elsewhere' });
          return;
        }
        if (Date.now() - versionAt > VERSION_EVERY) {
          versionAt = Date.now();
          await store.keepVersion(history.now);
        }
      } catch {
        set({ saving: 'failed' });
        return;
      }
    }
    set({ saving: 'saved' });
  }

  function keep(history) {
    if (state.saving === 'elsewhere') return;
    seq += 1;
    store.journal(history.now, seq);
    pending = { history, seq };
    set({ saving: 'saving' });
    writing = (writing || Promise.resolve()).then(pump);
  }

  function apply(history) {
    if (history === state.history) return;
    askToKeep();
    set({ history });
    keep(history);
  }
  const touched = (doc) => ({ ...doc, updatedAt: Date.now() });

  /** A project just read or just made becomes the open one. */
  function show(history, at, lost = [], held = holdOpen(history.now.id)) {
    hold?.release();
    hold = held;
    seq = at;
    store.setCurrent(history.now.id);
    set({ history, saving: 'saved', problem: null, lost });
  }

  async function open(id) {
    await writing;
    // Held before it is read, so that what is read is not about to be written over.
    const held = holdOpen(id);
    await held.held;
    let found;
    let current;
    let ok;
    try {
      found = await store.load(id);
      current = found && migrate(found.doc);
      ok = found && readable(current);
    } finally {
      if (ok !== 'ok') held.release();
    }
    if (!found) return false;
    if (ok !== 'ok') {
      set({ problem: ok });
      return false;
    }
    const { past = [], future = [] } = found;
    const history = {
      ...startHistory(current),
      past: past.map(migrate),
      future: future.map(migrate),
    };
    show(history, found.seq, found.lost, held);
    // As it was opened, before anything is done to it.
    if (current.updatedAt !== current.createdAt) await store.keepVersion(current);
    versionAt = Date.now();
    // What the journal held and the disk did not goes to disk now.
    if (found.recovered || current !== found.doc) keep(state.history);
    else await store.prune(id);
    return true;
  }

  /** `name`: else "Project n". `make(doc)`: what the new project starts as; may be async. */
  async function create({ name, make, ...options } = {}) {
    await writing;
    const taken = new Set((await store.list()).map((doc) => doc.name));
    let wanted = name;
    for (let n = 2; wanted && taken.has(wanted); n += 1) wanted = `${name} ${n}`;
    for (let n = 1; !wanted; n += 1) if (!taken.has(`${word} ${n}`)) wanted = `${word} ${n}`;
    let doc = newDocument({ ...options, id: newId(), name: wanted });
    if (make) {
      askToKeep();
      doc = await make(doc);
    }
    show(startHistory(doc), 0);
    keep(state.history);
    await writing;
  }

  /** `doc` as a new project of its own, open. */
  async function copy(doc, name) {
    askToKeep();
    await writing;
    const taken = new Set((await store.list()).map((d) => d.name));
    let wanted = name;
    for (let n = 2; taken.has(wanted); n += 1) wanted = `${name} ${n}`;
    // The sample arrays are copied so that the new project stores audio of its own.
    const tracks = doc.make.tracks.map((t) =>
      t.sample
        ? { ...t, sample: { ...t.sample, channels: t.sample.channels.map((c) => c.slice()) } }
        : t
    );
    const made = {
      ...doc,
      id: newId(),
      name: wanted,
      updatedAt: Date.now(),
      make: { ...doc.make, tracks },
    };
    show(startHistory(made), 0);
    versionAt = Date.now();
    keep(state.history);
    await writing;
  }

  /** A project as it is now, the open one from memory; null when it cannot be read. */
  async function read(id) {
    await writing;
    if (state.history?.now.id === id) return { doc: state.history.now };
    const found = await store.load(id);
    const doc = found && migrate(found.doc);
    return doc && readable(doc) === 'ok' ? { ...found, doc } : null;
  }

  return {
    copy,
    /** A copy of its own, not opened. `name`: what to call it, given the old name. */
    async duplicate(id, name) {
      const found = await read(id);
      if (!found) return null;
      const taken = new Set((await store.list()).map((d) => d.name));
      const first = name(found.doc.name);
      let wanted = first;
      for (let n = 2; taken.has(wanted); n += 1) wanted = `${first} ${n}`;
      const { doc } = found;
      // The sample arrays are copied so that the new project stores audio of its own.
      const tracks = doc.make.tracks.map((t) =>
        t.sample
          ? { ...t, sample: { ...t.sample, channels: t.sample.channels.map((c) => c.slice()) } }
          : t
      );
      const made = touched({ ...doc, id: newId(), name: wanted, make: { ...doc.make, tracks } });
      await store.save(made, 1, {});
      return made;
    },
    /** Any project's name; the open one is renamed like any other change. */
    async renameProject(id, name) {
      const clean = name.trim();
      if (!clean) return;
      if (state.history?.now.id === id) {
        this.rename(clean);
        await writing;
        return;
      }
      const found = await read(id);
      if (!found || found.doc.name === clean) return;
      await store.save(touched({ ...found.doc, name: clean }), found.seq + 1, found);
    },
    /** Deleted but not erased, until `erase`. The open project cannot be. */
    remove(id) {
      if (state.history?.now.id !== id) store.hide(id);
    },
    restore: (id) => store.unhide(id),
    deleted: () => store.hidden(),
    erase: (id) => store.remove(id),
    versions: () => store.versions(state.history.now.id),
    version: (n) => store.version(state.history.now.id, n),
    /** Undo steps not yet or no longer on disk count too. */
    async references({ history = true } = {}) {
      await writing;
      const kept = await store.references({ history });
      return history && state.history ? kept + JSON.stringify(state.history) : kept;
    },
    /** Undo and earlier versions of every project are dropped, the open one's too. */
    async forgetHistory() {
      await writing;
      await store.forgetHistory();
      set({ history: startHistory(state.history.now) });
      keep(state.history);
      await writing;
    },
    get state() {
      return state;
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    open,
    create,
    /** The project last open, or a new one. */
    start() {
      starting ||= (async () => {
        const id = store.current();
        if (id && (await open(id))) return;
        if (state.problem) return;
        await create();
      })().finally(() => {
        starting = null;
      });
      return starting;
    },
    /** `make` gets the document and gives the next one (or the same one: no change). */
    commit(make, tag = null) {
      if (!state.history) return;
      const next = make(state.history.now);
      if (next === state.history.now) return;
      apply(change(state.history, touched(next), tag));
    },
    undo: () => state.history && apply(undo(state.history)),
    redo: () => state.history && apply(redo(state.history)),
    rename(name) {
      const clean = name.trim();
      if (clean) this.commit((doc) => (doc.name === clean ? doc : { ...doc, name: clean }));
    },
    clearProblem: () => set({ problem: null }),
    list: () => store.list(),
    usage: () => store.usage(),
    /** For tests: every change is on disk when this resolves. */
    settled: () => writing || Promise.resolve(),
  };
}
