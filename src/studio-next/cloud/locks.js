// Who may do what at once, across the tabs of one device: the browser's Web Locks.
//
//   one sync at a time        the lock "songboard-sync-<account>"; a second tab waits its turn
//   an open project is left   a tab showing a project holds "songboard-open-<id>" (holdOpen),
//   alone                     and sync writes nothing into it meanwhile
export const syncLock = (account) => `songboard-sync-${account}`;
export const openLock = (id) => `songboard-open-${id}`;

/** For where there are no Web Locks (tests): the same, within one JavaScript realm. */
export function memoryLocks() {
  const held = new Map(); // name -> { shared, count }
  const waiting = [];
  const free = (name, shared) => {
    const now = held.get(name);
    return !now || (shared && now.shared);
  };
  const next = () => {
    for (let i = 0; i < waiting.length; i += 1)
      if (free(waiting[i].name, waiting[i].shared)) {
        waiting.splice(i, 1)[0].run();
        i -= 1;
      }
  };
  return {
    request(name, options, callback) {
      const fn = callback ?? options;
      const { mode = 'exclusive', ifAvailable = false } = callback ? options : {};
      const shared = mode === 'shared';
      return new Promise((resolve, reject) => {
        const run = () => {
          const now = held.get(name) ?? { shared, count: 0 };
          held.set(name, { shared, count: now.count + 1 });
          Promise.resolve()
            .then(() => fn({ name, mode }))
            .then(resolve, reject)
            .finally(() => {
              const left = held.get(name);
              if ((left.count -= 1) === 0) held.delete(name);
              next();
            });
        };
        if (free(name, shared)) run();
        else if (ifAvailable) Promise.resolve(fn(null)).then(resolve, reject);
        else waiting.push({ name, shared, run });
      });
    },
  };
}

const here = memoryLocks();
export const deviceLocks = () => globalThis.navigator?.locks ?? here;

/**
 * For the studio: holds a project as open. `held` resolves when it is so (after any write that
 * was under way), and the project should be read after that. `release()` lets it go.
 */
export function holdOpen(id, locks = deviceLocks()) {
  let release;
  const closed = new Promise((resolve) => (release = resolve));
  let got;
  const held = new Promise((resolve) => (got = resolve));
  locks.request(openLock(id), { mode: 'shared' }, () => {
    got();
    return closed;
  });
  return { held, release };
}
