// Only what store.js and record/takeStore.js ask of IndexedDB, in memory, for unit tests. A transaction's writes
// appear when it completes, as the real one's do. The real one is used by tools/run.mjs.
export function fakeIndexedDB() {
  globalThis.IDBKeyRange ||= { bound: (lower, upper) => ({ lower, upper }) };
  const stores = new Map();
  let created = false;
  const later = (value) => {
    const made = {};
    setTimeout(() => {
      made.result = value();
      made.onsuccess?.();
    });
    return made;
  };
  const db = {
    createObjectStore(name) {
      stores.set(name, new Map());
      return { createIndex() {} };
    },
    transaction() {
      const writes = [];
      let waiting = 0;
      const tx = {
        objectStore(name) {
          const data = stores.get(name);
          const read = (value) => {
            waiting += 1;
            return later(() => {
              waiting -= 1;
              return structuredClone(value());
            });
          };
          const mine = (project) => [...data.values()].filter((r) => r.project === project);
          // A key of two parts is kept as their text.
          const keyOf = (key) => (Array.isArray(key) ? key.join('|') : key);
          // A range is [owner, from number]: versions are { id, n }, chunks { rec, i }.
          const within = (row, range) =>
            !range ||
            ((row.rec ?? row.id) === range.lower[0] && (row.i ?? row.n) >= range.lower[1]);
          const parts = { versions: (v) => [v.id, v.n], chunks: (v) => [v.rec, v.i] }[name];
          return {
            get: (key) => read(() => data.get(keyOf(key))),
            getAll: (range) =>
              read(() =>
                [...data.values()]
                  .filter((row) => within(row, range))
                  .sort((a, b) => (a.i ?? a.n ?? 0) - (b.i ?? b.n ?? 0))
              ),
            clear: () => writes.push(() => data.clear()),
            put: (value) => {
              const copy = structuredClone(value);
              const key = parts ? keyOf(parts(copy)) : copy.id;
              writes.push(() => data.set(key, copy));
            },
            delete: (key) =>
              writes.push(() => {
                if (!key?.lower) return data.delete(keyOf(key));
                for (const [at, row] of data) if (within(row, key)) data.delete(at);
              }),
            index: () => ({
              getAll: (project) => read(() => mine(project)),
              getAllKeys: (project) => read(() => mine(project).map((r) => r.id)),
            }),
          };
        },
      };
      const finish = () =>
        setTimeout(() => {
          if (waiting) return finish();
          for (const write of writes) write();
          return tx.oncomplete?.();
        }, 1);
      finish();
      return tx;
    },
  };
  return {
    stores,
    open() {
      const made = {};
      setTimeout(() => {
        made.result = db;
        if (!created) made.onupgradeneeded?.({ oldVersion: 0 });
        created = true;
        made.onsuccess?.();
      });
      return made;
    },
  };
}

export function fakeStorage() {
  const map = new Map();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
  };
}
