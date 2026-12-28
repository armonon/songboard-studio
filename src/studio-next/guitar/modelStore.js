// A player's own amp models on this device. A model file is kept whole, apart from the
// project, as a recording is: the project names it by an id made from its contents, so the
// same file picked twice is one model, and a model is never changed once written.
//
// IndexedDB "songboard-amp-models", version 1:
//   models { id, name, head, weights, about, buildMs }
//
// A project opened on another device names a model that is not here: get() answers null, the
// built-in amp plays in its place (the rack entry's `or`, see guitarEffects.js) and the card
// says so. Nothing here uploads a file.
import { BLOCK } from '../mix/mixCore.js';
import { buildTime, checkModel, readModelFile } from './modelFile.js';
import { modelsCopy } from './modelModule.js';

const DB = 'songboard-amp-models';

const request = (made) =>
  new Promise((resolve, reject) => {
    made.onsuccess = () => resolve(made.result);
    made.onerror = () => reject(made.error);
  });

/** An id from what the file holds: 16 bytes of its SHA-256, as text. */
export async function modelId({ head, weights }) {
  const text = new TextEncoder().encode(head);
  const all = new Uint8Array(text.length + weights.byteLength);
  all.set(text);
  all.set(new Uint8Array(weights.buffer, weights.byteOffset, weights.byteLength), text.length);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', all));
  return Array.from(hash.slice(0, 16), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Whether the audio side may build this model between two blocks while sound runs: only when
 * the build was measured at under a quarter of a block (0.67 ms at 48 kHz). Anything slower
 * goes in when nothing plays.
 */
export const quickEnough = (model, sampleRate) =>
  model.buildMs <= (0.25 * BLOCK * 1000) / sampleRate;

/** What the audio side is handed for a model (mixCore.js, modelData). */
export const forAudio = (model, sampleRate) => ({
  head: model.head,
  weights: model.weights,
  quick: quickEnough(model, sampleRate),
});

export function createModelBank({ indexedDB = globalThis.indexedDB, copy = modelsCopy } = {}) {
  const here = new Map(); // id -> model, or null when it is known not to be on this device
  const watchers = new Set();
  let opened = null;
  let module = null;
  const open = () => {
    opened ||= new Promise((resolve, reject) => {
      const made = indexedDB.open(DB, 1);
      made.onupgradeneeded = () => made.result.createObjectStore('models', { keyPath: 'id' });
      made.onsuccess = () => resolve(made.result);
      made.onerror = () => reject(made.error);
    });
    return opened;
  };
  const tell = () => watchers.forEach((fn) => fn());
  const remember = (id, model) => {
    here.set(id, model);
    tell();
    return model;
  };

  return {
    /**
     * Reads a picked or dropped file, builds it once away from the audio thread (which finds
     * every fault), measures how long a build takes, and keeps it. Throws a ModelFileError
     * whose message is one plain sentence.
     */
    async add(file, sampleRate) {
      const read = await readModelFile(file);
      module ||= copy();
      const x = await module;
      const facts = checkModel(x, read, sampleRate);
      const model = {
        id: await modelId(read),
        name: String(file.name || 'Amp model').replace(/\.nam$/i, ''),
        head: read.head,
        weights: read.weights,
        about: { ...read.about, ...facts },
        buildMs: buildTime(x, read, sampleRate),
      };
      try {
        const tx = (await open()).transaction('models', 'readwrite');
        tx.objectStore('models').put(model);
      } catch {
        // Not kept (private browsing, a full disk): it still plays until the page is closed.
      }
      return remember(model.id, model);
    },

    /** The model, or null when it is not on this device. */
    async get(id) {
      if (here.has(id)) return here.get(id);
      const model = await open()
        .then((db) => request(db.transaction('models', 'readonly').objectStore('models').get(id)))
        .then((found) => found ?? null)
        .catch(() => null);
      return here.has(id) ? here.get(id) : remember(id, model);
    },

    /** Without waiting: the model, null when it is not here, undefined when not looked up yet. */
    peek: (id) => here.get(id),

    watch(fn) {
      watchers.add(fn);
      return () => watchers.delete(fn);
    },
  };
}

let shared;
/** The app's one bank. */
export const modelBank = () => (shared ||= createModelBank());
