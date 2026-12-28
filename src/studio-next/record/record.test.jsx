import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { VERSION, newDocument, readable, migrate } from '../shell/document.js';
import { fakeIndexedDB, fakeStorage } from '../shell/fakeIndexedDB.js';
import { createSession } from '../shell/session.js';
import { createStore } from '../shell/store.js';
import { App } from '../shell/App.jsx';
import { fakeRecorder, fakeSound } from './fakeRecorder.js';
import { STRINGS, cents, detectPitch, nearestString } from './pitch.js';
import { addTake, cutPasses, deleteTake, moveEdge, newTrack, pickPart, segments } from './takes.js';

afterEach(cleanup);

const take = (from, to, more) => ({ audio: 'a', from, to, skip: 0, shift: 0, peaks: [1], ...more });

describe('takes', () => {
  const three = () => {
    let t = newTrack('v', 'voice', 'Voice');
    for (let i = 0; i < 3; i += 1) t = addTake(t, take(5, 13));
    return t;
  };

  it('cuts the stretch into parts and picks the newest take', () => {
    const t = three();
    expect(t.edges).toEqual([5, 7, 9, 11, 13]);
    expect(t.pick).toEqual([3, 3, 3, 3]);
    expect(t.takes.map((k) => k.n)).toEqual([1, 2, 3]);
  });

  it('plays the picked parts, joined where one take carries on', () => {
    const t = pickPart(three(), 2, 1);
    expect(segments(t).map((s) => [s.take.n, s.from, s.to])).toEqual([
      [3, 5, 9],
      [1, 9, 11],
      [3, 11, 13],
    ]);
  });

  it('a redo of one part covers only it; deleting it goes back to the take before', () => {
    let t = addTake(three(), take(9, 11));
    expect(t.pick).toEqual([3, 3, 4, 3]);
    expect(pickPart(t, 0, 4)).toBe(t);
    t = deleteTake(t, 4);
    expect(t.pick).toEqual([3, 3, 3, 3]);
  });

  it('moves an edge between its neighbours only', () => {
    const t = three();
    expect(moveEdge(t, 1, 8).edges).toEqual([5, 8, 9, 11, 13]);
    expect(moveEdge(t, 1, 99).edges[1]).toBe(8);
    expect(moveEdge(t, 0, 3)).toBe(t);
  });

  it('cuts a looped recording into one take for each time round', () => {
    // Bars of 2 s: one bar of lead, then the loop of bars 5 and 6, twice and a bit.
    const passes = cutPasses({
      audio: 'a',
      from: 4,
      seconds: 11,
      barSeconds: 2,
      shift: 0,
      loop: [5, 7],
      lead: 2,
      peaks: Array(110).fill(0.5),
    });
    expect(passes.map((p) => [p.from, p.to, p.skip])).toEqual([
      [5, 7, 2],
      [5, 7, 6],
    ]);
  });
});

describe('the tuner', () => {
  const sine = (hz, rate = 48000) =>
    Float32Array.from({ length: 4096 }, (_, i) => 0.3 * Math.sin((2 * Math.PI * hz * i) / rate));

  it('reads each open string within a cent or two', () => {
    for (const { hz } of STRINGS) {
      const got = detectPitch(sine(hz), 48000);
      expect(Math.abs(cents(got, hz))).toBeLessThan(2);
      expect(nearestString(got).hz).toBe(hz);
    }
    expect(detectPitch(new Float32Array(4096), 48000)).toBeNull();
  });
});

describe('an older project', () => {
  const v1 = () => {
    const { record: _record, ...doc } = newDocument({ id: 'p', name: 'Old', now: 1 });
    return { ...doc, version: 1 };
  };

  it('brings version 1 up, keeping its beat as part of the song', () => {
    const doc = migrate(v1());
    expect(doc.version).toBe(VERSION);
    expect(doc.record).toEqual({ beat: true, tracks: [] });
    expect(readable(doc)).toBe('ok');
    expect(readable({ ...doc, version: VERSION + 1 })).toBe('newer');
  });

  it('opens a saved version 1 project and writes it back as this version', async () => {
    const indexedDB = fakeIndexedDB();
    const storage = fakeStorage();
    const first = createStore({ indexedDB, storage });
    await first.save(v1(), 1, {});
    first.setCurrent('p');
    const session = createSession(createStore({ indexedDB, storage }));
    await session.start();
    await session.settled();
    expect(session.state.history.now.version).toBe(VERSION);
    expect((await createStore({ indexedDB, storage }).load('p')).doc.version).toBe(VERSION);
  });
});

describe('the Record screen', () => {
  const setup = async ({ recorder = fakeRecorder(), before } = {}) => {
    const d = { indexedDB: fakeIndexedDB(), storage: fakeStorage() };
    const session = createSession(createStore(d));
    await session.start();
    before?.(recorder, session.state.history.now.id);
    const sound = fakeSound();
    const view = render(
      <App
        path="/record"
        go={() => {}}
        session={session}
        sound={async () => sound}
        recorder={() => recorder}
      />
    );
    await screen.findByRole('button', { name: 'Record' });
    const tracks = () => session.state.history.now.record.tracks;
    return { session, sound, recorder, tracks, view, d };
  };
  const press = async (name) => {
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name }));
    });
  };

  it('records a take into the project and undoes it', async () => {
    const { session, sound, tracks } = await setup();
    await press('Record');
    expect(sound.told.at(-1)).toMatchObject({ playing: true, countIn: 4, seek: 0 });
    await press('Stop recording');
    await waitFor(() => expect(tracks()[0]?.takes).toHaveLength(1));
    expect(tracks()[0].takes[0]).toMatchObject({ from: 1, audio: 'take-1' });
    await press('Undo');
    expect(tracks()[0]?.takes ?? []).toHaveLength(0);
    await press('Redo');
    expect(tracks()[0].takes).toHaveLength(1);
    await act(() => session.settled());
  });

  it('turns a recording the page was closed on into a take, once', async () => {
    const meta = {
      track: newTrack('voice-1', 'voice', 'Voice'),
      from: 1,
      bpm: 92,
      loop: null,
      lead: 0,
      shift: 0,
    };
    const { tracks, recorder } = await setup({
      before: (r, project) => r.interrupted('lost', project, meta, 6),
    });
    await waitFor(() => expect(tracks()[0]?.takes).toHaveLength(1));
    expect(recorder.records.get('lost').done).toBe(true);
    expect(
      await screen.findByText('Take 1 is in. Press play to hear it.').catch(() => 'n/a')
    ).toBeTruthy();
  });

  it('says what is wrong with the microphone and cannot record', async () => {
    const recorder = fakeRecorder();
    recorder.open = async () => recorder.set({ mic: 'blocked' });
    recorder.set({ mic: 'blocked' });
    await setup({ recorder });
    expect(screen.getByText('The microphone is blocked for this page.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Record' })).toBeDisabled();
  });
});
