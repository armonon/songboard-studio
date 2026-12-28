// @vitest-environment jsdom
// Play in Arrange: the strips and the plan Mix would use, given to Mix's player. The sound
// and the player are stand-ins; the in-app run has the real ones.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { newDocument } from '../shell/document.js';
import { ArrangePlace } from './ArrangePlace.jsx';
import * as edit from './model.js';
import { fromShell, toShell } from './shellProject.js';

afterEach(cleanup);

const made = () => newDocument({ id: 'p', name: 'Project 1', now: 0, beat: true });
const looped = () => {
  const doc = made();
  const { project } = fromShell(doc);
  return toShell(doc, project, edit.setLoop(project, 4, 8));
};
const source = () => {
  const l = Float32Array.from({ length: 48000 * 30 }, (_, i) => i % 7);
  return { l, r: l, loop: l.length };
};

async function show(doc) {
  const session = {
    subscribe: () => () => {},
    state: { history: { now: doc, past: [doc], future: [] } },
    commit: vi.fn(),
    undo: vi.fn(),
    redo: vi.fn(),
  };
  const sources = { beat: source() };
  const player = {
    kind: 'engine',
    load: vi.fn(),
    setPlan: vi.fn(),
    loop: vi.fn(),
    play: vi.fn(),
    stop: vi.fn(),
    dispose: vi.fn(),
  };
  let report;
  const makePlayer = vi.fn(async ({ onState }) => {
    report = onState;
    return player;
  });
  const useSound = () => ({ sources, arranged: { beats: 16 } });
  const view = render(
    <ArrangePlace
      session={session}
      header={{ host: {}, name: doc.name, tempo: 92, keyName: 'A minor' }}
      useSound={useSound}
      makePlayer={makePlayer}
    />
  );
  return { session, player, sources, view, say: (state) => act(() => report(state)) };
}
const press = async (name) => {
  fireEvent.click(screen.getByRole('button', { name }));
  await act(async () => {});
};

describe('Play in Arrange', () => {
  it('gives the player the strips and the plan of the mix, and stops it', async () => {
    const { player, sources, view } = await show(made());
    await press('Play');
    expect(player.load).toHaveBeenCalledWith(sources);
    expect(player.setPlan.mock.calls[0][0].tracks.map((t) => t.id)).toContain('beat');
    expect(player.play).toHaveBeenCalledWith(0);
    await press('Pause');
    expect(player.stop).toHaveBeenCalled();
    view.unmount();
    expect(player.dispose).toHaveBeenCalled();
  });

  it('has Undo and Redo on its bar, off when there is nothing to go to', async () => {
    const { session } = await show(made());
    await press('Undo');
    expect(session.undo).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Redo' }).disabled).toBe(true);
  });

  it('plays just the loop, round and round', async () => {
    const { player, sources } = await show(looped());
    await press('Play');
    const strip = player.load.mock.calls[0][0].beat;
    const from = Math.round((4 * 60 * 48000) / 92);
    expect(strip.l.length).toBe(Math.round((8 * 60 * 48000) / 92) - from);
    expect(strip.l[0]).toBe(sources.beat.l[from]);
    expect(player.loop).toHaveBeenCalledWith(true);
    expect(player.play).toHaveBeenCalledWith(0);
  });

  it('stops at the end of the song', async () => {
    const { player, say } = await show(made());
    await press('Play');
    say({ playing: true, frame: 48000, tracks: { beat: { peak: 0.5 } } });
    expect(screen.getByRole('button', { name: 'Pause' })).toBeTruthy();
    say({ playing: true, frame: 48000 * 20, tracks: {} });
    expect(player.stop).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Play' })).toBeTruthy();
  });
});
