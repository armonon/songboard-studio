// Peaks, built once. Held in memory up to a budget (the least recently drawn go
// first) and written to a store that outlives the page, so a project opened
// again draws at once. One source is built at a time, the ones on screen first.
import { peakBytes } from './peaks.js';
import { peaksKey } from './sources.js';

export const BUDGET = 128 * 1024 * 1024;

export const createPeaksCache = ({ makeWorker, store = null, budget = BUDGET, onReady }) => {
  const held = new Map(); // key -> peaks, oldest first
  const wanted = new Map(); // key -> source, not yet started
  const failed = new Set();
  let bytes = 0;
  let worker = null;
  let busy = null;
  let closed = false;

  const keep = (key, peaks) => {
    held.set(key, peaks);
    bytes += peakBytes(peaks);
    for (const [old, value] of held) {
      if (bytes <= budget || old === key) break;
      held.delete(old);
      bytes -= peakBytes(value);
    }
  };

  const finish = (key, peaks) => {
    busy = null;
    if (closed) return;
    if (peaks) {
      keep(key, peaks);
      onReady?.(key);
    } else failed.add(key);
    pump();
  };

  const build = (key, source) => {
    if (!worker) {
      worker = makeWorker();
      worker.onmessage = ({ data }) => {
        if (data.peaks) store?.put(data.key, data.peaks).catch(() => {});
        finish(data.key, data.peaks ?? null);
      };
      worker.onerror = () => busy && finish(busy, null);
    }
    worker.postMessage({ key, source });
  };

  function pump() {
    if (busy || closed || !wanted.size) return;
    // Asked for most recently is on screen now: build that first.
    const [key, source] = [...wanted].at(-1);
    wanted.delete(key);
    busy = key;
    Promise.resolve(store?.get(key))
      .catch(() => null)
      .then((saved) => {
        if (closed) return;
        if (saved) finish(key, saved);
        else build(key, source);
      });
  }

  return {
    // The peaks if they are in memory; otherwise asks for them and returns null.
    get(source) {
      const key = peaksKey(source);
      const peaks = held.get(key);
      if (peaks) {
        held.delete(key);
        held.set(key, peaks);
        return peaks;
      }
      if (key !== busy && !failed.has(key)) {
        wanted.delete(key);
        wanted.set(key, source);
        pump();
      }
      return null;
    },
    stats: () => ({
      bytes,
      held: held.size,
      waiting: wanted.size + (busy ? 1 : 0),
      failed: failed.size,
    }),
    close() {
      closed = true;
      wanted.clear();
      held.clear();
      worker?.terminate();
    },
  };
};

// The store that outlives the page. Without IndexedDB there is none, and peaks
// are built again each time.
export const indexedDbStore = (name = 'studio-peaks') => {
  if (typeof indexedDB === 'undefined') return null;
  let opened = null;
  const open = () => {
    opened ??= new Promise((resolve, reject) => {
      const request = indexedDB.open(name, 1);
      request.onupgradeneeded = () => request.result.createObjectStore('peaks');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return opened;
  };
  const run = async (mode, act) => {
    const db = await open();
    return new Promise((resolve, reject) => {
      const request = act(db.transaction('peaks', mode).objectStore('peaks'));
      request.onsuccess = () => resolve(request.result ?? null);
      request.onerror = () => reject(request.error);
    });
  };
  return {
    get: (key) => run('readonly', (s) => s.get(key)),
    put: (key, value) => run('readwrite', (s) => s.put(value, key)),
  };
};
