// @vitest-environment jsdom
// Sound and Auto Pitch on Record: what the screen shows is what goes on the track's chain, and
// the take itself is left alone. tools/voice.mjs checks the exported file in Chrome.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../shell/App.jsx';
import { fakeIndexedDB, fakeStorage } from '../shell/fakeIndexedDB.js';
import { createSession } from '../shell/session.js';
import { createStore } from '../shell/store.js';
import { autoPitchOn, soundOf } from '../voice/project.js';
import { fakeRecorder, fakeSound } from './fakeRecorder.js';

afterEach(cleanup);

async function setup() {
  const session = createSession(
    createStore({ indexedDB: fakeIndexedDB(), storage: fakeStorage() })
  );
  await session.start();
  const recorder = fakeRecorder();
  render(
    <App
      path="/record"
      go={() => {}}
      session={session}
      sound={async () => fakeSound()}
      recorder={() => recorder}
    />
  );
  await screen.findByRole('button', { name: 'Record' });
  const doc = () => session.state.history.now;
  const press = async (name, role = 'button') => {
    await act(async () => {
      fireEvent.click(screen.getByRole(role, { name }));
    });
  };
  const take = async () => {
    await press('Record');
    await press('Stop recording');
    await waitFor(() => expect(doc().record.tracks[0]?.takes.length).toBeGreaterThan(0));
  };
  return { session, doc, press, take };
}

describe('the voice on Record', () => {
  it('gives a voice nobody has set Clean vocal with Auto Pitch on, with its first take', async () => {
    const { doc, press, take, session } = await setup();
    expect(screen.getByRole('switch', { name: 'Auto Pitch' })).toBeChecked();
    expect(doc().mix?.tracks?.['voice-1']?.chain).toBeUndefined();
    await take();
    expect(soundOf(doc(), 'voice-1')).toBe('clean');
    expect(autoPitchOn(doc(), 'voice-1')).toBe(true);
    await press('Undo');
    expect(doc().mix?.tracks?.['voice-1']?.chain).toBeUndefined();
    await act(() => session.settled());
  });

  it('leaves Auto Pitch off when it was switched off before the take', async () => {
    const { doc, press, take, session } = await setup();
    await press('Auto Pitch', 'switch');
    expect(autoPitchOn(doc(), 'voice-1')).toBe(false);
    await take();
    expect(soundOf(doc(), 'voice-1')).toBe('clean');
    expect(autoPitchOn(doc(), 'voice-1')).toBe(false);
    await act(() => session.settled());
  });
});
