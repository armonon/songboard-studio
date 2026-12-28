// Files in and out: bringing audio in, the project file, earlier versions, missing and unused
// recordings. The takes are kept in memory here; tools/files.mjs does the same in Chrome.
import { describe, expect, it } from 'vitest';
import { createTakeStore } from '../record/takeStore.js';
import { retime, segments } from '../record/takes.js';
import { archiveName, missingAudio, openArchive, packArchive, unused } from './archive.js';
import { downmix, musicTrack, readAudioFile, stemOfName, tracksFor } from './audioFiles.js';
import { demoDocument } from './demo.js';
import { VERSION, migrate, newDocument, readable } from './document.js';
import { fakeIndexedDB, fakeStorage } from './fakeIndexedDB.js';
import { createSession } from './session.js';
import { createStore } from './store.js';

const memoryTakes = () => createTakeStore({ indexedDB: fakeIndexedDB() });

const tone = (seconds) =>
  Float32Array.from({ length: seconds * 48000 }, (_, i) => Math.sin(i / 20) / 2);
const withMusic = async (store, seconds = 6, bpm = 120) => {
  const doc = newDocument({ id: 'p1', name: 'Harbour: Lights?' });
  const tracks = await tracksFor(
    [{ name: 'Harbour - Drums.wav', stem: 'drm', data: tone(seconds), seconds }],
    { project: 'p1', bpm, store }
  );
  return { ...doc, record: { beat: false, tracks } };
};

describe('audio files brought in', () => {
  it('guesses the stem from the name', () => {
    expect(
      ['Song - Vocals.wav', 'DRUMS.mp3', 'bass_di.flac', 'Keys.wav', 'instrumental (vox).wav'].map(
        stemOfName
      )
    ).toEqual(['vox', 'drm', 'bas', 'oth', 'oth']);
  });

  it('mixes to one channel, and refuses what does not decode', async () => {
    const buffer = {
      length: 2,
      numberOfChannels: 2,
      duration: 2 / 48000,
      getChannelData: (c) => (c ? Float32Array.of(0, 1) : Float32Array.of(1, 1)),
    };
    expect(Array.from(downmix(buffer))).toEqual([0.5, 1]);
    const file = { name: 'a - bass.wav' };
    expect(await readAudioFile(file, { decode: async () => buffer })).toMatchObject({
      stem: 'bas',
      sides: [Float32Array.of(1, 1), Float32Array.of(0, 1)],
    });
    expect(await readAudioFile(file, { decode: async () => Promise.reject(new Error()) })).toBe(
      null
    );
  });

  it('is a whole track from bar 1, and keeps its length when the tempo changes', () => {
    const track = musicTrack(
      { id: 'm', name: 'x', stem: 'oth', audio: 'a', seconds: 10, data: tone(10) },
      120
    );
    expect(segments(track)).toMatchObject([{ from: 1, to: 6 }]); // 10 s of 2 s bars
    const slower = retime({ beat: false, tracks: [track] }, 60).tracks[0];
    expect(segments(slower)).toMatchObject([{ from: 1, to: 3.5 }]); // the same 10 s
    expect(slower.edges).toEqual([1, 4]);
  });
});

describe('the project file', () => {
  it('opens again with the same project and the same audio', async () => {
    const here = memoryTakes();
    const doc = await withMusic(here);
    const { bytes, missing } = await packArchive(doc, { store: here });
    expect(missing).toBe(0);
    expect(archiveName(doc)).toBe('Harbour Lights.songboard.zip');
    const there = memoryTakes();
    const found = await openArchive(bytes, { store: there });
    expect(readable(found)).toBe('ok');
    expect(found.record).toEqual(doc.record);
    const [{ audio }] = found.record.tracks[0].takes;
    expect(await there.samples(audio)).toEqual(await here.samples(audio));
    expect(await there.get(audio)).toMatchObject({ done: true, rate: 48000 });
  });

  it('is refused when it is something else', async () => {
    expect(await openArchive(new Uint8Array([1, 2, 3]), { store: memoryTakes() })).toBe(null);
  });
});

describe('recordings', () => {
  it('says which are missing', async () => {
    const store = memoryTakes();
    const doc = await withMusic(store);
    expect(await missingAudio(doc, { store })).toEqual([]);
    await store.remove(doc.record.tracks[0].takes[0].audio);
    expect(await missingAudio(doc, { store })).toMatchObject([{ track: 'Harbour - Drums' }]);
  });

  it('only finds unused what no kept state names, and never one still being written', async () => {
    const takes = memoryTakes();
    const indexedDB = fakeIndexedDB();
    const session = createSession(createStore({ indexedDB, storage: fakeStorage() }));
    const doc = await withMusic(takes);
    await session.create({ make: (made) => ({ ...made, record: doc.record }) });
    await takes.put({ id: 'loose', done: true });
    await takes.chunk('loose', 0, new Float32Array(10));
    await takes.put({ id: 'recording-now', done: false });
    const [{ audio }] = doc.record.tracks[0].takes;
    const found = async (options) =>
      (await unused(await session.references(options), { store: takes })).ids;
    expect(await found()).toEqual(['loose']);
    // Taken out of the song, it is still Undo's.
    session.commit((d) => ({ ...d, record: { ...d.record, tracks: [] } }));
    expect(await found()).toEqual(['loose']);
    expect((await found({ history: false })).sort()).toEqual([audio, 'loose'].sort());
    await session.forgetHistory();
    expect((await found()).sort()).toEqual([audio, 'loose'].sort());
  });
});

describe('earlier versions', () => {
  it('keeps the last twenty and opens one as a copy', async () => {
    const indexedDB = fakeIndexedDB();
    const store = createStore({ indexedDB, storage: fakeStorage() });
    const session = createSession(store);
    await session.create({ name: 'Demo', make: demoDocument });
    const first = session.state.history.now;
    for (let n = 1; n <= 24; n += 1)
      await store.keepVersion({ ...first, updatedAt: first.updatedAt + n }, n * 1000);
    const list = await session.versions();
    expect(list.length).toBe(20);
    expect(list[0].n).toBeGreaterThan(list[1].n);
    await session.copy(await session.version(list[0].n), 'Demo (copy)');
    const copy = session.state.history.now;
    expect(copy.name).toBe('Demo (copy)');
    expect(copy.id).not.toBe(first.id);
    expect(copy.make).toEqual(first.make);
    await session.settled();
    expect((await session.list()).map((d) => d.name).sort()).toEqual(['Demo', 'Demo (copy)']);
  });
});

const two = () => [tone(2), tone(2).map((v) => -v / 2)];

describe('stereo', () => {
  const bring = async (store) => {
    const doc = newDocument({ id: 'p1', name: 'Wide' });
    const sides = two();
    const data = sides[0].map((v, i) => (v + sides[1][i]) / 2);
    const file = { name: 'Wide.wav', stem: 'oth', data, sides, seconds: 2 };
    const tracks = await tracksFor([file], { project: 'p1', bpm: 120, store });
    return { ...doc, record: { beat: false, tracks } };
  };

  it('is stored with its two channels, and gives their mean where one is wanted', async () => {
    const store = memoryTakes();
    const [take] = (await bring(store)).record.tracks[0].takes;
    expect(take.channels).toBe(2);
    expect(await store.get(take.audio)).toMatchObject({ channels: 2, done: true });
    const [left, right] = await store.channels(take.audio);
    expect([left, right]).toEqual(two());
    expect((await store.samples(take.audio))[100]).toBeCloseTo(left[100] / 4, 6);
  });

  it('goes into the project file and comes out again', async () => {
    const here = memoryTakes();
    const doc = await bring(here);
    const there = memoryTakes();
    const found = await openArchive((await packArchive(doc, { store: here })).bytes, {
      store: there,
    });
    const [take] = found.record.tracks[0].takes;
    expect(await there.channels(take.audio)).toEqual(two());
  });

  it('counts both channels when it says what can be freed', async () => {
    const store = memoryTakes();
    await bring(store);
    expect((await unused('', { store })).bytes).toBe(2 * 2 * 48000 * 4);
  });

  it('leaves a project of the version before as it was', async () => {
    const store = memoryTakes();
    const now = await bring(store);
    const [track] = now.record.tracks;
    const { channels: _, ...mono } = track.takes[0];
    const old = {
      ...now,
      version: 2,
      record: { ...now.record, tracks: [{ ...track, takes: [mono] }] },
    };
    expect(migrate(old)).toEqual({ ...old, version: VERSION });
    expect(readable(migrate(old))).toBe('ok');
    expect(migrate(migrate(old))).toEqual(migrate(old));
  });
});
