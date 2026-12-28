// @vitest-environment jsdom
// The guitar card on Record: its controls write the track's chain, where Mix keeps it, and
// "Hear myself" is given that chain. The take itself is left alone.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { RACK } from '../engine/engineProtocol.js';
import { App } from '../shell/App.jsx';
import { fakeIndexedDB, fakeStorage } from '../shell/fakeIndexedDB.js';
import { createSession } from '../shell/session.js';
import { createStore } from '../shell/store.js';
import { fakeRecorder, fakeSound } from './fakeRecorder.js';

afterEach(cleanup);

async function setup() {
  const session = createSession(
    createStore({ indexedDB: fakeIndexedDB(), storage: fakeStorage() })
  );
  await session.start();
  const chains = [];
  const recorder = fakeRecorder();
  recorder.setMonitorChain = (racks) => chains.push(racks);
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
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Add a track' }));
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('menuitem', { name: /Guitar/ }));
  });
  const doc = () => session.state.history.now;
  const press = async (name, role = 'switch') => {
    await act(async () => {
      fireEvent.click(screen.getByRole(role, { name }));
    });
  };
  const track = () => doc().record.tracks.find((t) => t.kind === 'guitar');
  const chain = () => doc().mix?.tracks?.[track().id]?.chain;
  const amps = () => chains.at(-1).filter((r) => r.type === RACK.amp);
  return { session, doc, press, chain, amps, recorder, track };
}

describe('the guitar card on Record', () => {
  it('is heard through the clean Sound, and switching the amp off is kept on the track', async () => {
    const { press, chain, amps, session } = await setup();
    expect(screen.getByRole('switch', { name: 'Amp' })).toBeChecked();
    expect(amps()).toEqual([expect.objectContaining({ bypass: false })]);
    expect(chain().find((e) => e.fx === 'amp').on).toBe(true);
    await press('Amp');
    expect(chain().find((e) => e.fx === 'amp').on).toBe(false);
    expect(amps()).toEqual([expect.objectContaining({ bypass: true })]);
    await act(() => session.settled());
  });

  it('stores the take as played, with the chain left on the track', async () => {
    const { press, chain, track, recorder, session } = await setup();
    await press('Record', 'button');
    await press('Stop recording', 'button');
    await waitFor(() => expect(track().takes.length).toBe(1));
    expect(chain().map((e) => e.fx)).toContain('amp');
    const [take] = track().takes;
    expect((await recorder.samples(take.audio)).every((v) => v === 0.25)).toBe(true);
    await act(() => session.settled());
  });

  it('offers the four Sounds, and calls a changed one your own', async () => {
    const { press, chain, session } = await setup();
    const sound = () => screen.getByRole('button', { name: /^Sound for Guitar/ });
    expect(sound()).toHaveTextContent('Sound: Clean');
    await press(/^Sound for Guitar/, 'button');
    expect(screen.getAllByRole('menuitemradio').map((e) => e.textContent)).toEqual([
      'Clean',
      'Crunch',
      'Lead',
      'Bass',
    ]);
    await press('Lead', 'menuitemradio');
    expect(chain().map((e) => e.fx)).toContain('echo');
    expect(sound()).toHaveTextContent('Sound: Lead');
    await press('Amp');
    expect(sound()).toHaveTextContent('Sound: Your own');
    await act(() => session.settled());
  });
});
