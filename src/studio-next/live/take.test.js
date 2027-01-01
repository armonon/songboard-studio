import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { memoryLocks } from '../cloud/locks.js';
import { addSong, newSet } from './setFormat.js';
import { recover, recoverAll, TakeKeeper } from './take.js';

const rate = 48000;
const made = '2026-12-31T12:00:00.000Z';
const song = (hash) => ({
  meta: {
    hash: 'sha256:' + hash,
    name: hash,
    bpm: 120,
    stems: { from: 'given' },
    map: [
      [0, 0],
      [1, 0.5],
    ],
  },
  parts: [[new Float32Array(4)]],
});
/** What store.js does, in memory; every row is copied as the disk would. */
function memory() {
  const takes = new Map(),
    moves = new Map(),
    sources = new Set(),
    sets = new Map();
  return {
    takes,
    sets,
    sources,
    writeTake: vi.fn(async (head, n, events) => {
      takes.set(head.set.made, structuredClone(head));
      moves.set(n, structuredClone(events));
    }),
    readTake: async (key) =>
      takes.has(key) ? { ...takes.get(key), events: [...moves.values()].flat() } : undefined,
    dropTake: async (key) => {
      takes.delete(key);
      moves.clear();
    },
    save: async (project) => {
      sets.set(project.set.made, project);
      takes.delete(project.set.made);
      moves.clear();
    },
    saveSource: async (s) => sources.add(s.meta.hash),
    hasSource: async (hash) => sources.has(hash),
    read: async () => [...takes.keys()],
  };
}
let now, store, locks, rec, keeper;
const move = (frame, type, fields, changes = []) =>
  rec.events.push({ frame, type, fields: { ...fields, changes } });
function start() {
  rec = {
    set: newSet({ sampleRate: rate, made }),
    sources: [song('a')],
    events: [],
    frame: 1000,
    bpm: 120,
  };
  keeper = new TakeKeeper(rec, () => now, { store, locks });
  move(1000, 'tempo', { bpm: 120 });
  addSong(rec.set, song('a').meta);
  keeper.song(song('a'));
  move(1000, 'load', { song: 0, ref: 0 });
  move(1000, 'play', { song: 0, songBeat: 0 }, [
    { index: 0, pos: 0, playing: true, gain: 1, bpm: 120, glide: 0 },
  ]);
}
/** The page is gone: nothing more is written, and the browser lets go of its lock. */
function crash() {
  keeper.quiet();
  keeper.release();
}
beforeEach(() => {
  vi.useFakeTimers();
  now = 1000;
  store = memory();
  locks = memoryLocks();
  start();
});
afterEach(() => {
  crash();
  vi.useRealTimers();
});

test('a recording cut short becomes a set that ends at the last write', async () => {
  now = 25000;
  await vi.advanceTimersByTimeAsync(600);
  move(30000, 'level', { song: 0, db: -6 }, [{ index: 0, gain: 0.5, glide: 0, bpm: 120 }]);
  now = 49000;
  await vi.advanceTimersByTimeAsync(600);
  move(50000, 'level', { song: 0, db: 0 }, [{ index: 0, gain: 1, glide: 0, bpm: 120 }]);
  crash();
  const [{ project }] = await recoverAll({ store, locks });
  expect(project.set.events.map((e) => e.type)).toEqual(['tempo', 'load', 'play', 'level', 'end']);
  expect(project.set.events.at(-1)).toMatchObject({ at: 48000, beat: 2 });
  expect(project.blocks).toHaveLength(1);
  expect(project.blocks[0].points).toHaveLength(2);
  expect(store.sets.has(made)).toBe(true);
  expect(store.takes.size).toBe(0);
});

test('each move is written once', async () => {
  for (let i = 0; i < 4; i++) await vi.advanceTimersByTimeAsync(500);
  const written = store.writeTake.mock.calls.flatMap(([, , events]) => events);
  expect(written).toHaveLength(3);
});

test('a failed write is told once and its moves are sent again', async () => {
  await vi.advanceTimersByTimeAsync(600);
  keeper.onTrouble = vi.fn();
  store.writeTake.mockRejectedValueOnce(Error('full')).mockRejectedValueOnce(Error('full'));
  move(2000, 'level', { song: 0, db: -6 });
  now = 25000;
  await vi.advanceTimersByTimeAsync(1600);
  expect(keeper.onTrouble).toHaveBeenCalledTimes(1);
  crash();
  const { project } = await recover(made, { store, locks });
  expect(project.set.events.some((e) => e.type === 'level')).toBe(true);
});

test('another tab still recording is waited for, and its set is not made twice', async () => {
  await vi.advanceTimersByTimeAsync(600);
  let done = false;
  const waiting = recover(made, { store, locks }).then((r) => {
    done = true;
    return r;
  });
  await vi.advanceTimersByTimeAsync(2000);
  expect(done).toBe(false);
  keeper.quiet();
  await store.dropTake(made); // it was finished there
  keeper.release();
  expect(await waiting).toBe(null);
  expect(store.sets.size).toBe(0);
});

test('a song that never reached the disk ends the set before it came in', async () => {
  await vi.advanceTimersByTimeAsync(600);
  addSong(rec.set, song('b').meta);
  move(20000, 'load', { song: 1, ref: 1 });
  now = 40000;
  await vi.advanceTimersByTimeAsync(600);
  crash();
  const { project } = await recover(made, { store, locks });
  expect(project.set.events.at(-1).at).toBe(18999);
});

test('says when the first song was never saved, and leaves nothing behind', async () => {
  now = 40000;
  await vi.advanceTimersByTimeAsync(600);
  crash();
  store.sources.clear();
  expect(await recover(made, { store, locks })).toEqual({ lost: true });
  expect(store.takes.size).toBe(0);
});

test('a recording stopped before it began is dropped without a word', async () => {
  await vi.advanceTimersByTimeAsync(100);
  crash();
  expect(await recover(made, { store, locks })).toBe(null);
  expect(store.takes.size).toBe(0);
});

test('a song that failed to save is tried again when the recording stops', async () => {
  await vi.advanceTimersByTimeAsync(600);
  rec.sources.push(song('b'));
  const save = store.saveSource;
  store.saveSource = vi.fn(save).mockRejectedValueOnce(Error('busy'));
  keeper.song(song('b'));
  await vi.advanceTimersByTimeAsync(100);
  expect(store.sources.has('sha256:b')).toBe(false);
  await keeper.stop();
  expect(store.sources.has('sha256:b')).toBe(true);
});
