import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../shell/App.jsx';
import { fakeIndexedDB, fakeStorage } from '../shell/fakeIndexedDB.js';
import { createSession } from '../shell/session.js';
import { createStore } from '../shell/store.js';
import { fromShell, toShell } from '../timeline/shellProject.js';
import { fakeRecorder, fakeSound } from './fakeRecorder.js';
import { newTrack, addTake } from './takes.js';

// The rendering is Mix's own and tested there; here it hands back eight bars at once.
vi.mock('../timeline/useArrangedSound.js', () => {
  const silence = { l: new Float32Array(48000 * 16), r: new Float32Array(48000 * 16) };
  const strip = { ...silence, loop: silence.l.length };
  const sources = { 'voice-1': strip, beat: strip };
  return { useArrangedSound: (doc) => ({ sources: doc ? sources : null }) };
});

afterEach(cleanup);

/** Edits blocks the way Arrange does. */
const arrange = (doc, edit) => {
  const before = fromShell(doc).project;
  const after = {
    ...before,
    tracks: before.tracks.map((t) => edit[t.id]?.(t) ?? t),
  };
  return toShell(doc, before, after);
};

describe('Record after Arrange', () => {
  const setup = async () => {
    const session = createSession(
      createStore({ indexedDB: fakeIndexedDB(), storage: fakeStorage() })
    );
    await session.start();
    const recorder = fakeRecorder();
    const sound = fakeSound();
    const apply = vi.spyOn(sound, 'apply');
    render(
      <App
        path="/record"
        go={() => {}}
        session={session}
        sound={async () => sound}
        recorder={() => recorder}
      />
    );
    await screen.findByRole('button', { name: 'Record' });
    const take = { audio: 'a', from: 1, to: 3, skip: 0, shift: 0, peaks: [0.5, 0.5] };
    await act(async () => {
      session.commit((d) => ({
        ...d,
        record: {
          beat: true,
          tracks: [addTake(newTrack('voice-1', 'voice', 'Voice'), take)],
        },
      }));
    });
    const play = async () => {
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Play' }));
      });
    };
    return { session, recorder, apply, play };
  };
  const drawn = (name) =>
    [...document.querySelectorAll('.sb-block')]
      .filter((e) => e.getAttribute('aria-label')?.startsWith(name))
      .map((e) => [e.style.left, e.style.width]);

  it('draws and plays a moved take where Arrange has it', async () => {
    const { session, recorder, play } = await setup();
    const was = drawn('Voice');
    await act(async () => {
      session.commit((d) =>
        arrange(d, {
          'record:voice-1': (t) => ({
            ...t,
            blocks: t.blocks.map((b) => ({ ...b, start: b.start + 8 })),
          }),
        })
      );
    });
    expect(drawn('Voice')).not.toEqual(was);
    expect(drawn('Voice')[0][0]).toBe('12.5%'); // bar 3 of 16
    await play();
    const list = recorder.played.at(-1);
    expect(list.map((i) => i.track)).toEqual(['voice-1']);
    expect(list[0].buffer.numberOfChannels).toBe(2);
    expect(list[0].at).toBe(0);
  });

  it('a Make track deleted there is not drawn or played by its instrument', async () => {
    const { session, apply, play } = await setup();
    expect(drawn('Beat')).toHaveLength(1);
    await act(async () => {
      session.commit((d) => arrange(d, { 'make:beat': (t) => ({ ...t, blocks: [] }) }));
    });
    expect(drawn('Beat')).toHaveLength(0);
    await play();
    const beat = apply.mock.calls.at(-1)[0].tracks.find((t) => t.id === 'beat');
    expect(beat.variations.every((v) => v.cells.every((r) => r.every((c) => !c)))).toBe(true);
  });
});
