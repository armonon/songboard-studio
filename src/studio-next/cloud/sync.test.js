// The sync layer against the fake account, with the studio's own stores on a stand-in for
// IndexedDB (cloud/tools runs the same rule in two real browsers). Audio is generated.
// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { createTakeStore } from '../record/takeStore.js';
import { newTrack } from '../record/takes.js';
import { storeAudio } from '../shell/audioFiles.js';
import { newDocument } from '../shell/document.js';
import { fakeIndexedDB, fakeStorage } from '../shell/fakeIndexedDB.js';
import { createStore } from '../shell/store.js';
import { createFakeBackend } from './fakeBackend.js';
import { bytesText, sha256 } from './hash.js';
import { createLocalProjects } from './localProjects.js';
import { holdOpen, memoryLocks } from './locks.js';
import { fetched, rebuild } from './manifest.js';
import { packAudio, unpackAudio } from './pack.js';
import { createSync, createSyncState } from './sync.js';

const tone = (n, hz) => Float32Array.from({ length: n }, (_, i) => Math.sin((i * hz) / 7000) * 0.4);

/** A device: its own databases, and a switch that stops a write part way. */
function device(name, backend, locks = memoryLocks()) {
  const indexedDB = fakeIndexedDB();
  const store = createStore({ indexedDB, storage: fakeStorage() });
  const takes = createTakeStore({ indexedDB: fakeIndexedDB() });
  const stop = { after: Infinity, writes: 0 };
  const guard =
    (fn) =>
    async (...args) => {
      if ((stop.writes += 1) > stop.after) throw new Error('stopped');
      return fn(...args);
    };
  const local = createLocalProjects({
    store: { ...store, save: guard(store.save), keepVersion: guard(store.keepVersion) },
    takes: { ...takes, put: guard(takes.put), chunk: guard(takes.chunk) },
  });
  const state = createSyncState(fakeStorage(), name);
  const tab = () => createSync({ backend, local, state, device: name, locks });
  return { name, store, takes, local, state, stop, locks, tab, sync: tab() };
}

/** A project with a chopped beat and one recorded take of two sides (over one chunk each). */
async function make(dev, id = 'p1', name = 'Song') {
  const doc = newDocument({ id, name, now: 1000, beat: true });
  const audio = await storeAudio([tone(300000, 3), tone(300000, 5)], {
    project: id,
    id: `take-${id}`,
    store: dev.takes,
  });
  const track = {
    ...newTrack('v1', 'music', 'Vocal'),
    takes: [{ n: 1, audio, from: 1, to: 3, skip: 0, shift: 0, seconds: 6.25, channels: 2 }],
  };
  const tracks = doc.make.tracks.map((t, i) =>
    i ? t : { ...t, sample: { name: 'chop', rate: 48000, channels: [tone(2000, 11)] } }
  );
  await dev.store.save(
    { ...doc, make: { ...doc.make, tracks }, record: { ...doc.record, tracks: [track] } },
    1
  );
  return id;
}

/** An edit on a device, as the studio makes one: its own store, one step later. */
async function edit(dev, id, change) {
  const found = await dev.store.load(id);
  expect(await dev.store.save(change(found.doc), found.seq + 1, { past: [], future: [] })).toBe(
    true
  );
}
const rename = (name) => (doc) => ({ ...doc, name, updatedAt: doc.updatedAt + 1 });
const tempo = (bpm) => (doc) => ({
  ...doc,
  tempoMap: [{ beat: 0, bpm }],
  updatedAt: doc.updatedAt + 1,
});

/** What a device holds of a project, as names of its content. */
async function holds(dev, id) {
  const found = await dev.local.read(id);
  if (!found) return null;
  const audio = [];
  for (const t of found.doc.make.tracks)
    for (const side of t.sample?.channels ?? []) audio.push(await sha256(side));
  for (const [key, take] of found.takes)
    for (const side of take?.sides ?? []) audio.push(`${key}:${await sha256(side)}`);
  const make = found.doc.make.tracks.map(({ sample: _sample, ...t }) => t);
  return { ...found.doc, make: { ...found.doc.make, tracks: make }, audio };
}

/** Every project in the account can be put together whole. */
async function accountIsWhole(backend) {
  const fault = backend.fault;
  backend.fault = () => {};
  for (const head of await backend.heads())
    await rebuild(bytesText(await fetched((n) => backend.get(n), head.manifest)), (n) =>
      backend.get(n)
    );
  backend.fault = fault;
}

const cutAt = (backend, index, phase) => {
  let calls = 0;
  backend.fault = (op, when) => {
    if (when === phase && (calls += 1) === index) throw new Error('cut');
  };
};

describe('sync', () => {
  it('takes a project to another device sample for sample, and sends a change alone', async () => {
    const backend = createFakeBackend();
    const a = device('laptop', backend);
    const b = device('desk', backend);
    await make(a);
    expect(await a.sync.project('p1')).toEqual({ outcome: 'pushed' });
    expect(await b.sync.all()).toEqual([{ id: 'p1', outcome: 'pulled' }]);
    expect(await holds(b, 'p1')).toEqual(await holds(a, 'p1'));
    expect(await a.sync.project('p1')).toEqual({ outcome: 'same' });
    backend.uploads.length = 0;
    await edit(a, 'p1', tempo(101));
    expect(await a.sync.project('p1')).toEqual({ outcome: 'pushed' });
    expect(backend.uploads.length).toBe(2); // that part and the manifest
    expect(await b.sync.project('p1')).toEqual({ outcome: 'pulled' });
    // What was there before the other device's change is an Undo step and an earlier version.
    const found = await b.store.load('p1');
    expect(found.past.at(-1).tempoMap[0].bpm).not.toBe(101);
    expect((await b.store.versions('p1')).length).toBeGreaterThan(0);
  });

  for (const phase of ['before', 'after'])
    it(`resumes an upload cut ${phase} any call, with the account always whole`, async () => {
      for (let index = 1; ; index += 1) {
        const backend = createFakeBackend();
        const a = device('laptop', backend);
        await make(a);
        const had = await holds(a, 'p1');
        cutAt(backend, index, phase);
        const first = await a.sync.project('p1').catch((error) => error.message);
        backend.fault = () => {};
        await accountIsWhole(backend);
        expect(await holds(a, 'p1')).toEqual(had);
        const kept = backend.uploads.length;
        const second = await a.sync.project('p1');
        expect(['pushed', 'same']).toContain(second.outcome);
        // Nothing that had arrived is sent again.
        expect(new Set(backend.uploads).size).toBe(backend.uploads.length);
        expect(backend.uploads.length).toBeGreaterThanOrEqual(kept);
        await accountIsWhole(backend);
        if (first !== 'cut') break;
      }
    }, 120000);

  it('resumes a download cut at any call, the project here old or new and never part', async () => {
    const backend = createFakeBackend();
    const a = device('laptop', backend);
    await make(a);
    await a.sync.project('p1');
    for (let index = 1; ; index += 1) {
      const b = device('desk', backend);
      cutAt(backend, index, 'before');
      const first = await b.sync.project('p1').catch((error) => error.message);
      backend.fault = () => {};
      const between = await holds(b, 'p1');
      if (between) expect(between).toEqual(await holds(a, 'p1'));
      await b.sync.project('p1');
      expect(await holds(b, 'p1')).toEqual(await holds(a, 'p1'));
      if (first !== 'cut') break;
    }
  }, 120000);

  it('survives a stop at any write on this device', async () => {
    const backend = createFakeBackend();
    const a = device('laptop', backend);
    await make(a);
    await a.sync.project('p1');
    for (let after = 0; ; after += 1) {
      const b = device('desk', backend);
      b.stop.after = after;
      const first = await b.sync.project('p1').catch((error) => error.message);
      b.stop.after = Infinity;
      await b.sync.project('p1');
      expect(await holds(b, 'p1')).toEqual(await holds(a, 'p1'));
      if (first !== 'stopped') break;
    }
  }, 120000);

  async function twoEdits() {
    const backend = createFakeBackend();
    const a = device('laptop', backend);
    const b = device('desk', backend);
    await make(a);
    await a.sync.project('p1');
    await b.sync.project('p1');
    await edit(a, 'p1', tempo(101));
    await edit(b, 'p1', tempo(137));
    await a.sync.project('p1');
    return { backend, a, b };
  }
  const settled = async ({ backend, a, b }) => {
    await a.sync.all();
    await b.sync.all();
    await accountIsWhole(backend);
    const heads = await backend.heads();
    expect(heads.map((h) => h.name).sort()).toEqual(['Song', 'Song (from desk)']);
    for (const { id } of heads) expect(await holds(a, id)).toEqual(await holds(b, id));
    const tempos = await Promise.all(
      heads.map(async (h) => (await holds(a, h.id)).tempoMap[0].bpm)
    );
    expect(tempos.sort()).toEqual([101, 137]);
    expect((await a.local.ids()).length).toBe(2);
    expect((await b.local.ids()).length).toBe(2);
  };

  it('keeps both when two devices changed one project, and says so', async () => {
    const made = await twoEdits();
    const result = await made.b.sync.project('p1');
    expect(result).toMatchObject({ outcome: 'both-kept', copy: { name: 'Song (from desk)' } });
    await settled(made);
  });

  for (const phase of ['before', 'after'])
    it(`keeps both, and only one copy, when cut ${phase} any call while doing it`, async () => {
      for (let index = 1; ; index += 1) {
        const made = await twoEdits();
        cutAt(made.backend, index, phase);
        const first = await made.b.sync.project('p1').catch((error) => error.message);
        made.backend.fault = () => {};
        await made.b.sync.project('p1');
        await settled(made);
        if (first !== 'cut') break;
      }
    }, 240000);

  it('keeps both, and only one copy, after a stop at any write on this device', async () => {
    for (let after = 0; ; after += 1) {
      const made = await twoEdits();
      made.b.stop.writes = 0;
      made.b.stop.after = after;
      const first = await made.b.sync.project('p1').catch((error) => error.message);
      made.b.stop.after = Infinity;
      await made.b.sync.project('p1');
      await settled(made);
      if (first !== 'stopped') break;
    }
  }, 240000);

  it('keeps both when the other device saves during an upload', async () => {
    const { backend, a, b } = await twoEdits();
    await edit(a, 'p1', rename('Song'));
    await edit(a, 'p1', tempo(102));
    let once = true;
    backend.fault = async (op, when) => {
      if (op === 'swap' && when === 'before' && once) {
        once = false;
        await b.sync.project('p1');
      }
    };
    const result = await a.sync.project('p1');
    backend.fault = () => {};
    expect(['pushed', 'both-kept']).toContain(result.outcome);
    await a.sync.all();
    await b.sync.all();
    const heads = await backend.heads();
    const tempos = await Promise.all(
      heads.map(async (h) => (await holds(a, h.id)).tempoMap[0].bpm)
    );
    expect(tempos).toContain(102);
    expect(tempos).toContain(137);
  });

  it('never deletes on a device, and lets a removal and an erasure stand', async () => {
    const backend = createFakeBackend();
    const a = device('laptop', backend);
    const b = device('desk', backend);
    await make(a);
    await a.sync.project('p1');
    await b.sync.project('p1');
    await a.sync.removeFromAccount('p1');
    expect(backend.blobs.size).toBe(0);
    expect(await b.sync.project('p1')).toEqual({ outcome: 'only-here' });
    expect(await a.sync.project('p1')).toEqual({ outcome: 'only-here' });
    await edit(b, 'p1', tempo(99));
    expect(await b.sync.project('p1')).toEqual({ outcome: 'pushed' });
    await b.sync.eraseAccount();
    expect([backend.blobs.size, backend.projects.size]).toEqual([0, 0]);
    expect(await holds(b, 'p1')).not.toBeNull();
  });

  it('leaves alone what a later version of the studio saved', async () => {
    const backend = createFakeBackend();
    const a = device('laptop', backend);
    const b = device('desk', backend);
    await make(a);
    await edit(a, 'p1', (doc) => ({ ...doc, version: 99 }));
    await a.sync.project('p1');
    expect(await b.sync.project('p1')).toEqual({ outcome: 'newer' });
    expect(await b.local.read('p1')).toBeNull();
  });

  it('refuses an upload that did not all arrive', async () => {
    const backend = createFakeBackend();
    const sent = new Uint8Array(4);
    await expect(backend.put('0'.repeat(64), sent, await sha256(sent.slice(1)))).rejects.toThrow(
      'refused'
    );
  });

  it('lets one tab sync while the other waits', async () => {
    const backend = createFakeBackend();
    const a = device('laptop', backend);
    await make(a);
    const order = [];
    backend.fault = (op, when) => {
      if (when === 'before' && (op === 'put' || op === 'head')) order.push(op);
    };
    const [first, second] = await Promise.all([a.tab().project('p1'), a.tab().project('p1')]);
    expect([first.outcome, second.outcome]).toEqual(['pushed', 'same']);
    // The second tab looked only when the first had done.
    expect(order.lastIndexOf('put')).toBeLessThan(order.lastIndexOf('head'));
    expect(order.filter((x) => x === 'head')).toHaveLength(2);
  });

  it('writes nothing into a project a tab has open, and catches up when it is closed', async () => {
    const backend = createFakeBackend();
    const a = device('laptop', backend);
    const b = device('desk', backend);
    await make(a);
    await a.sync.project('p1');
    await b.sync.project('p1');
    const tab = holdOpen('p1', b.locks);
    await tab.held;
    // Sending what is open is safe and happens.
    await edit(b, 'p1', tempo(99));
    expect(await b.sync.project('p1')).toEqual({ outcome: 'pushed' });
    await a.sync.project('p1');
    await edit(a, 'p1', tempo(101));
    await a.sync.project('p1');
    expect(await b.sync.project('p1')).toEqual({ outcome: 'open-here' });
    expect((await holds(b, 'p1')).tempoMap[0].bpm).toBe(99);
    // Changed on both sides while open: still nothing written, and nothing lost.
    await edit(b, 'p1', tempo(137));
    expect(await b.sync.project('p1')).toEqual({ outcome: 'open-here' });
    tab.release();
    await new Promise((done) => setTimeout(done));
    expect(await b.sync.project('p1')).toMatchObject({ outcome: 'both-kept' });
    await a.sync.all();
    const tempos = await Promise.all(
      (await backend.heads()).map(async (h) => (await holds(a, h.id)).tempoMap[0].bpm)
    );
    expect(tempos.sort()).toEqual([101, 137]);
  });
});

describe('packing audio', () => {
  const bytes = (f) => new Uint8Array(f.buffer, f.byteOffset, f.byteLength);
  const noise = (seed) => () => ((seed = (seed * 48271) % 2147483647) / 2147483647) * 2 - 1;
  const n = 50000;
  // (+ 0: rounding gives -0, which whole numbers cannot hold; recorded audio has none)
  const made = (fn, length = n) => Float32Array.from({ length }, (_, i) => fn(i) + 0);
  const random = noise(7);
  // Each with the way it must go (null: whichever is smallest).
  const cases = {
    tone16: [made((i) => Math.round(Math.sin(i / 9) * 9000) / 32768), 1],
    tone24: [
      made((i) => Math.round((Math.sin(i / 7) * 0.6 + random() * 0.01) * 8388608) / 8388608),
      1,
    ],
    loud: [made(() => Math.round(random() * 8388607) / 8388608), null],
    ends: [made((i) => (i % 2 ? -1 : 8388607 / 8388608), 5000), null],
    browser: [
      made((i) => {
        const k = Math.round(Math.sin(i / 9) * 9000 + random() * 20);
        return Math.fround(k * Math.fround(1 / (k < 0 ? 32768 : 32767)));
      }),
      3,
    ],
    silence: [new Float32Array(n), null],
    float: [made((i) => Math.sin(i / 11) * 0.3), 2],
    awkward: [Float32Array.of(-0, 0, 1, -1, 1.5, -3.25, NaN, Infinity, -Infinity, 1e-45), null],
    bits: [new Float32Array(new Int32Array([0x7fc00001, -1, -2147483648, 1]).buffer), null],
    short: [Float32Array.of(0.5), null],
    noise: [made(() => random()), null],
  };

  it('gives back every bit, whatever the samples', () => {
    for (const [name, [data, how]] of Object.entries(cases)) {
      const stored = packAudio(bytes(data));
      expect(unpackAudio(stored), name).toEqual(bytes(data).slice());
      expect(stored.length, name).toBeLessThanOrEqual(data.byteLength + 1);
      if (how) expect(stored[0], name).toBe(how);
    }
    expect(packAudio(bytes(cases.tone16[0])).length).toBeLessThan(n * 4 * 0.3);
  });
});
