import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import * as P from '../make/project.js';
import { isGlossaryText, wordPatterns } from '../mock/words.js';
import { Header } from './Frame.jsx';
import { App } from './App.jsx';
import { VERSION, fromMake, newDocument, readable, toMake } from './document.js';
import { fakeIndexedDB, fakeStorage } from './fakeIndexedDB.js';
import { pictureNode } from './pictures.jsx';
import { createSession } from './session.js';
import { createStore } from './store.js';
import { PENDING } from './words.js';

let n = 0;
const newId = () => `id${(n += 1)}`;
/** One device: what survives a reload. Each call of `tab` is a page load. */
function device() {
  const indexedDB = fakeIndexedDB();
  const storage = fakeStorage();
  return {
    indexedDB,
    storage,
    tab: () => createSession(createStore({ indexedDB, storage, newId }), { newId }),
  };
}
const toggle = (session, step) =>
  session.commit((doc) => fromMake(doc, P.toggleStep(toMake(doc), 'beat', 0, 1, step)));
const cell = (session, step) =>
  toMake(session.state.history.now).tracks[0].variations[0].cells[1][step];

describe('the document', () => {
  it('has a version, and Make’s project goes in and out unchanged', () => {
    const doc = newDocument({ id: 'a', name: 'One', now: 5 });
    expect(doc).toMatchObject({ format: 'songboard-project', version: VERSION, arrangement: null });
    expect(doc.tempoMap).toEqual([{ beat: 0, bpm: 92 }]);
    expect(fromMake(doc, toMake(doc))).toEqual(doc);
    expect(fromMake(doc, { ...toMake(doc), tempo: 120 }).tempoMap).toEqual([{ beat: 0, bpm: 120 }]);
  });

  it('refuses what a later version saved', () => {
    const doc = newDocument({ id: 'a', name: 'One' });
    expect(readable(doc)).toBe('ok');
    expect(readable({ ...doc, version: VERSION + 1 })).toBe('newer');
    expect(readable({ version: 1 })).toBe('bad');
  });
});

describe('saving', () => {
  it('a reload after saving gives the project back, and Undo and Redo still work', async () => {
    const d = device();
    const a = d.tab();
    await a.start();
    toggle(a, 3);
    await a.settled();
    expect(a.state.saving).toBe('saved');
    expect(d.storage.getItem(`songboard.journal.${a.state.history.now.id}`)).toBeNull();
    const b = d.tab();
    await b.start();
    expect(cell(b, 3)).not.toBeNull();
    b.undo();
    expect(cell(b, 3)).toBeNull();
    await b.settled();
    const c = d.tab();
    await c.start();
    expect(cell(c, 3)).toBeNull();
    c.redo();
    expect(cell(c, 3)).not.toBeNull();
  });

  it('a reload before the write has finished loses nothing', async () => {
    const d = device();
    const a = d.tab();
    await a.start();
    toggle(a, 3);
    toggle(a, 5);
    // No waiting: the page is gone before IndexedDB has the second change.
    const b = d.tab();
    await b.start();
    expect(cell(b, 3)).not.toBeNull();
    expect(cell(b, 5)).not.toBeNull();
    await b.settled();
    expect(d.indexedDB.stores.get('projects').size).toBe(1);
    b.undo();
    expect(cell(b, 5)).toBeNull();
  });

  it('keeps a chopped beat’s audio once, and drops audio nothing points at', async () => {
    const d = device();
    const a = d.tab();
    await a.start();
    const channels = [new Float32Array([0, 0.5, -0.5])];
    a.commit((doc) => ({
      ...doc,
      make: {
        ...doc.make,
        tracks: [
          ...doc.make.tracks,
          { ...doc.make.tracks[0], id: 'beat2', sample: { name: 'x', rate: 48000, channels } },
        ],
      },
    }));
    await a.settled();
    toggle(a, 1);
    await a.settled();
    expect(d.indexedDB.stores.get('assets').size).toBe(1);
    const b = d.tab();
    await b.start();
    const chopped = toMake(b.state.history.now).tracks.find((t) => t.id === 'beat2');
    expect(Array.from(chopped.sample.channels[0])).toEqual([0, 0.5, -0.5]);
    b.commit((doc) => ({ ...doc, make: { ...doc.make, tracks: doc.make.tracks.slice(0, 3) } }));
    await b.settled();
    const c = d.tab();
    await c.start();
    // Still there while Undo can bring the chop back.
    expect(d.indexedDB.stores.get('assets').size).toBe(1);
    c.undo();
    expect(toMake(c.state.history.now).tracks).toHaveLength(4);
    c.redo();
    for (let step = 0; step < 60; step += 1) toggle(c, step);
    await c.settled();
    const e = d.tab();
    await e.start();
    // An earlier version still has the chop; with those forgotten, nothing does.
    expect(d.indexedDB.stores.get('assets').size).toBe(1);
    await e.forgetHistory();
    await d.tab().start();
    expect(d.indexedDB.stores.get('assets').size).toBe(0);
  });

  it('a tab does not write over what another tab wrote since', async () => {
    const d = device();
    const a = d.tab();
    await a.start();
    const b = d.tab();
    await b.start();
    toggle(a, 3);
    await a.settled();
    toggle(b, 6);
    await b.settled();
    expect(b.state.saving).toBe('elsewhere');
    toggle(b, 7);
    await b.settled();
    const c = d.tab();
    await c.start();
    expect(cell(c, 3)).not.toBeNull();
    expect(cell(c, 6)).toBeNull();
    expect(cell(c, 7)).toBeNull();
  });

  it('says so when the device refuses', async () => {
    const session = createSession(
      {
        current: () => null,
        setCurrent() {},
        journal() {},
        save: async () => {
          throw new Error('full');
        },
        list: async () => [],
      },
      { newId }
    );
    await session.start();
    expect(session.state.saving).toBe('failed');
  });
});

describe('several projects', () => {
  it('are named, renamed, listed newest first and undone apart', async () => {
    const d = device();
    const s = d.tab();
    await s.start();
    const first = s.state.history.now.id;
    await s.create();
    expect(s.state.history.now.name).toBe('Project 2');
    s.rename('  Night Ferry ');
    toggle(s, 2);
    s.undo();
    expect(cell(s, 2)).toBeNull();
    expect(s.state.history.now.name).toBe('Night Ferry');
    s.redo();
    expect(cell(s, 2)).not.toBeNull();
    await s.settled();
    expect((await s.list()).map((doc) => doc.name)).toEqual(['Night Ferry', 'Project 1']);
    await s.open(first);
    expect(s.state.history.now.name).toBe('Project 1');
    expect(cell(s, 2)).toBeNull();
    expect(s.state.history.past).toEqual([]);
  });
});

describe('the app', () => {
  const silent = () => new Promise(() => {});

  it('first run: every way in works, and Make a beat goes to Make', async () => {
    const d = device();
    const gone = [];
    render(<App path="/" go={(to) => gone.push(to)} session={d.tab()} sound={silent} />);
    expect(screen.getByRole('button', { name: /Settings/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Library' })).toBeEnabled();
    for (const name of [/Sing or play/, /Play a song/, /Bring in a song/, /Open a project/])
      expect(screen.getByRole('button', { name })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: /Bring in a song/ }));
    expect(gone.pop()).toBe('/bring-in');
    fireEvent.click(screen.getByRole('button', { name: /Make a beat/ }));
    await waitFor(() => expect(gone).toEqual(['/make']));
  });

  it('Mix is its own screen, and undo reaches Make’s changes from there', async () => {
    const d = device();
    const session = d.tab();
    await session.start();
    toggle(session, 3);
    const gone = [];
    render(<App path="/mix" go={(to) => gone.push(to)} session={session} sound={silent} />);
    expect(screen.queryByRole('heading', { name: 'Mix is not built yet.' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(cell(session, 3)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Redo' }));
    expect(cell(session, 3)).not.toBeNull();
    fireEvent.click(screen.getAllByRole('tab', { name: 'Make' })[0]);
    expect(gone).toEqual(['/make']);
    await act(() => session.settled());
  });

  it('the project menu renames', async () => {
    const d = device();
    const session = d.tab();
    await session.start();
    render(<App path="/record" go={() => {}} session={session} sound={silent} />);
    fireEvent.click(screen.getByRole('button', { name: 'Project: Project 1' }));
    expect(screen.getByRole('menuitem', { name: /Keep a copy online/ })).toBeDisabled();
    expect(screen.getByRole('menuitem', { name: /Save a copy/ })).toBeEnabled();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Low Tide' } });
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(session.state.history.now.name).toBe('Low Tide');
    await act(() => session.settled());
  });

  const patterns = [...wordPatterns(), ...Object.values(PENDING).map((w) => new RegExp(`^${w}$`))];
  const isWords = (text) => {
    const trimmed = text.replace(/\s+/g, ' ').trim();
    if (isGlossaryText(trimmed, patterns)) return true;
    for (let at = trimmed.indexOf(' '); at > -1; at = trimmed.indexOf(' ', at + 1))
      if (isGlossaryText(trimmed.slice(0, at), patterns) && isWords(trimmed.slice(at + 1)))
        return true;
    return false;
  };
  it.each([
    'first-run_real',
    'record',
    'mix',
    'library',
    'library_empty',
    'library_loops',
    'rename',
    'newer',
  ])('%s shows only words from the words file and names every control', async (name) => {
    const { container } = render(await pictureNode(name));
    if (name === 'library') {
      await screen.findByText('Slow Glass');
      // Every row is whole: tempo, key, length and its colours.
      expect(container.querySelectorAll('.sb-projectrow small')).toHaveLength(5);
      expect(container.querySelectorAll('.sb-projectrow .sb-stack span').length).toBeGreaterThan(9);
    }
    if (name.startsWith('library')) await screen.findByText(/used on this device/);
    const stray = [];
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode())
      if (!node.parentElement.closest('[data-made-up], .sb-app') && !isWords(node.textContent))
        stray.push(node.textContent);
    expect(stray).toEqual([]);
    const nameless = [...container.querySelectorAll('button, input')].filter(
      (c) => !(c.getAttribute('aria-label') || c.textContent).trim()
    );
    expect(nameless).toEqual([]);
    cleanup();
  });
});

describe('the header', () => {
  it('shows Arrange as chosen when it is the screen shown, and no place', () => {
    render(<Header mode="Arrange" host={{ onArrange() {} }} tempo={92} name="x" keyName="x" />);
    expect(screen.getByRole('tab', { name: 'Arrange' })).toHaveAttribute('aria-selected', 'true');
    for (const name of ['Record', 'Make', 'Mix'])
      expect(screen.getByRole('tab', { name })).toHaveAttribute('aria-selected', 'false');
  });
});

describe('the keyboard on the places that have no undo of their own', () => {
  it.each(['/mix', '/arrange'])('Cmd+Z and Shift undo and redo on %s', async (path) => {
    const session = device().tab();
    await session.start();
    toggle(session, 3);
    HTMLCanvasElement.prototype.getContext = () => null;
    render(<App path={path} go={() => {}} session={session} sound={() => new Promise(() => {})} />);
    await act(async () => {
      fireEvent.keyDown(window, { key: 'z', metaKey: true });
    });
    expect(cell(session, 3)).toBeNull();
    await act(async () => {
      fireEvent.keyDown(window, { key: 'z', metaKey: true, shiftKey: true });
    });
    expect(cell(session, 3)).not.toBeNull();
    await act(() => session.settled());
  });
});
