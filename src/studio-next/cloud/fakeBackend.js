// The only backend there is (backend.md): an account in memory, on no network. `fault` is
// asked before and after every call and may throw, which is a connection cut before the
// server acted, or after it acted and before the answer arrived.
import { bytesText, sha256 } from './hash.js';
import { namedBy } from './manifest.js';
import { unpackAudio } from './pack.js';

export function createFakeBackend({ fault = () => {} } = {}) {
  const blobs = new Map();
  const heads = new Map();
  let revs = 0;
  const api = { blobs, projects: heads, fault, uploads: [] };

  const call = (op, fn) =>
    async function (...args) {
      await api.fault(op, 'before', args);
      const result = await fn(...args);
      await api.fault(op, 'after', args);
      return result;
    };
  const manifestOf = (name) => bytesText(unpackAudio(blobs.get(name)));
  const sweep = () => {
    const used = new Set();
    for (const head of heads.values()) {
      used.add(head.manifest);
      for (const name of namedBy(manifestOf(head.manifest))) used.add(name);
    }
    for (const name of blobs.keys()) if (!used.has(name)) blobs.delete(name);
  };

  return Object.assign(api, {
    missing: call('missing', (names) => names.filter((n) => !blobs.has(n))),
    // `check` is of the bytes as sent, which may be packed: a part upload is refused.
    put: call('put', async (name, bytes, check) => {
      const copy = Uint8Array.from(bytes);
      if ((await sha256(copy)) !== check) throw new Error('refused: it did not all arrive');
      blobs.set(name, copy);
      api.uploads.push(name);
    }),
    get: call('get', (name) => {
      if (!blobs.has(name)) throw new Error('not found');
      return blobs.get(name).slice();
    }),
    head: call('head', (id) => structuredClone(heads.get(id) ?? null)),
    heads: call('heads', () => structuredClone([...heads.values()])),
    swap: call('swap', (id, expected, { manifest, name, device }) => {
      const now = heads.get(id) ?? null;
      if ((now?.rev ?? null) !== expected) return { ok: false, head: structuredClone(now) };
      const whole = blobs.has(manifest) && namedBy(manifestOf(manifest)).every((n) => blobs.has(n));
      if (!whole) throw new Error('refused: the project is not all here');
      const head = { id, rev: `r${(revs += 1)}`, manifest, name, device, savedAt: Date.now() };
      heads.set(id, head);
      return { ok: true, head: structuredClone(head) };
    }),
    remove: call('remove', (id) => {
      heads.delete(id);
      sweep();
    }),
    erase: call('erase', () => {
      heads.clear();
      blobs.clear();
    }),
  });
}
