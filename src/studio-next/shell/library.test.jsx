import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { memoryLocks, openLock } from '../cloud/locks.js';
import { Library } from './Library.jsx';
import { fakeIndexedDB, fakeStorage } from './fakeIndexedDB.js';
import { erase, openElsewhere, rowOf } from './library.js';
import { createSession } from './session.js';
import { createStore } from './store.js';
import { newDocument } from './document.js';
import { newTrack } from '../record/takes.js';

afterEach(cleanup);

const device = () => {
  const d = { indexedDB: fakeIndexedDB(), storage: fakeStorage() };
  return { ...d, tab: () => createSession(createStore(d)) };
};
const recordings = { all: async () => [], remove: vi.fn(), channels: async () => [] };
const shelf = async (...names) => {
  const d = device();
  const session = d.tab();
  for (const name of names) await session.create({ name });
  return { d, session };
};
const settle = () => act(() => new Promise((done) => setTimeout(done, 20)));
const show = async (session, more = {}) => {
  const told = { onClose: vi.fn(), onOpen: vi.fn(), onNew: vi.fn() };
  const made = render(<Library session={session} recordings={recordings} {...told} {...more} />);
  await settle();
  return { ...told, ...made };
};
const press = async (name, role = 'button') => {
  fireEvent.click(screen.getByRole(role, { name }));
  await settle();
};
const names = () =>
  [...document.querySelectorAll('.sb-projectrow .sb-list-name')].map((e) => e.textContent);
const act_on = async (what) => {
  await press('More');
  await press(new RegExp(`^${what}`), 'menuitem');
};

describe('the Library', () => {
  it('a row says tempo, key, length, date and the colours of its tracks', () => {
    const now = Date.UTC(2026, 11, 26, 12);
    const row = rowOf(
      {
        format: 'songboard-project',
        version: 3,
        id: 'a',
        name: 'A',
        updatedAt: now,
        tempoMap: [{ beat: 0, bpm: 120 }],
        signature: { numerator: 4, denominator: 4 },
        key: { tonic: 9, mode: 'minor' },
        make: { swing: 0, loop: { bars: 2 }, tracks: [] },
        record: { beat: false, tracks: [] },
      },
      now
    );
    expect(row).toMatchObject({ tempo: 120, key: 'A minor', date: 'Today', stems: [] });
    expect(row.length).toMatch(/^\d+:\d\d$/);
  });

  it('a row reads a project whose tracks have nothing recorded on them', () => {
    const doc = newDocument({ id: 'a', name: 'A' });
    const tracks = [
      newTrack('voice-1', 'voice', 'Voice'),
      newTrack('guitar-1', 'guitar', 'Guitar'),
    ];
    const row = rowOf({ ...doc, record: { beat: false, tracks } });
    // No colour for a track with nothing to hear, as in Mix; the rest of the row is whole.
    expect(row).toMatchObject({ stems: [], tempo: 92 });
    expect(row.length).toBeTruthy();
  });

  it('lists, searches and opens', async () => {
    const { session } = await shelf('Night Ferry', 'Slow Glass');
    const { onOpen } = await show(session);
    expect(names()).toEqual(['Slow Glass', 'Night Ferry']);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'ferry' } });
    expect(names()).toEqual(['Night Ferry']);
    await press('Open');
    expect(onOpen).toHaveBeenCalledWith(expect.any(String));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'zzz' } });
    expect(screen.getByText('Nothing found')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Open' })).toBeDisabled();
  });

  it('renames and duplicates a project that is not open', async () => {
    const { d, session } = await shelf('Night Ferry', 'Slow Glass');
    await show(session);
    await press(/Night Ferry/);
    await act_on('Rename');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Low Tide' } });
    await press('Done');
    await waitFor(() => expect(names()).toContain('Low Tide'));
    await press(/Low Tide/);
    await act_on('Duplicate');
    await waitFor(() => expect(names()[0]).toBe('Low Tide (copy)'));
    expect((await d.tab().list()).map((p) => p.name).sort()).toEqual([
      'Low Tide',
      'Low Tide (copy)',
      'Slow Glass',
    ]);
    expect(session.state.history.now.name).toBe('Slow Glass');
  });

  it('deletes with undo, and erases when it is closed', async () => {
    const { d, session } = await shelf('Night Ferry', 'Slow Glass');
    const { unmount } = await show(session);
    await press(/Night Ferry/);
    await act_on('Delete');
    await waitFor(() => expect(names()).toEqual(['Slow Glass']));
    expect(screen.getByRole('status')).toHaveTextContent('Night Ferry deleted.');
    await press('Undo');
    await waitFor(() => expect(names()).toEqual(['Slow Glass', 'Night Ferry']));
    await act_on('Delete');
    unmount();
    await waitFor(() => expect(d.storage.getItem('songboard.deleted')).toBe('{}'));
    expect((await d.tab().list()).map((p) => p.name)).toEqual(['Slow Glass']);
  });

  it('Escape still closes it after the only match is deleted', async () => {
    const { session } = await shelf('Night Ferry', 'Slow Glass');
    const { onClose } = await show(session);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'ferry' } });
    await act_on('Delete');
    expect(screen.getByRole('searchbox')).toHaveFocus();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });

  it('erases a deletion still under way when it is closed', async () => {
    const { d, session } = await shelf('Night Ferry', 'Slow Glass');
    const { unmount } = await show(session);
    await press(/Night Ferry/);
    await press('More');
    fireEvent.click(screen.getByRole('menuitem', { name: /^Delete/ }));
    unmount();
    await waitFor(() => expect(d.storage.getItem('songboard.deleted')).toBe('{}'));
    expect((await d.tab().list()).map((p) => p.name)).toEqual(['Slow Glass']);
  });

  it('the open project cannot be deleted, here or in another tab', async () => {
    const { session } = await shelf('Night Ferry', 'Slow Glass');
    const night = (await session.list()).find((p) => p.name === 'Night Ferry').id;
    const locks = memoryLocks();
    const held = [{ name: openLock(night) }];
    locks.query = async () => ({ held });
    await show(session, { locks });
    await press('More');
    expect(screen.getByRole('menuitem', { name: /^Delete/ })).toBeDisabled();
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    expect(screen.getByRole('button', { name: /Night Ferry/ })).toHaveTextContent(
      'Open in another tab'
    );
    await press(/Night Ferry/);
    await press('More');
    expect(screen.getByRole('menuitem', { name: /^Delete/ })).toBeDisabled();
    expect(screen.getByRole('menuitem', { name: /^Rename/ })).toBeDisabled();
    expect(screen.getByRole('menuitem', { name: 'Duplicate' })).toBeEnabled();
    // Opened elsewhere after a deletion: it is brought back, not erased.
    session.remove(night);
    await erase(session, [night], { locks, recordings });
    expect((await session.list()).map((p) => p.id)).toContain(night);
    expect([...(await openElsewhere(night, locks))]).toEqual([]);
  });

  it('as a chooser it hands over the stored project and opens nothing', async () => {
    const { session } = await shelf('Night Ferry', 'Slow Glass');
    const onPick = vi.fn();
    const { onClose, onOpen } = await show(session, { chooser: { title: 'Song 1', onPick } });
    expect(screen.getByRole('dialog', { name: 'Song 1' })).toBeTruthy();
    for (const name of ['More', '+ New project', 'Open a file'])
      expect(screen.queryByRole('button', { name })).toBeNull();
    fireEvent.doubleClick(screen.getByRole('button', { name: /Night Ferry/ }));
    expect(onPick.mock.calls[0][0]).toMatchObject({ name: 'Night Ferry' });
    expect(onClose).toHaveBeenCalled();
    expect(onOpen).not.toHaveBeenCalled();
    expect(session.state.history.now.name).toBe('Slow Glass');
  });
});
