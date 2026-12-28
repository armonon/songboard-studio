// An open project is marked (cloud/locks.js), so that online saving leaves it alone.
// tools/openMark.mjs checks in Chrome that the mark goes when a tab crashes.
import { describe, expect, it } from 'vitest';
import { deviceLocks, openLock } from '../cloud/locks.js';
import { fakeIndexedDB, fakeStorage } from './fakeIndexedDB.js';
import { createSession } from './session.js';
import { createStore } from './store.js';

const marked = (id) => deviceLocks().request(openLock(id), { ifAvailable: true }, (lock) => !lock);
const settle = () => new Promise((done) => setTimeout(done, 0));

describe('the mark on an open project', () => {
  it('is on the open one only, and moves with it', async () => {
    const d = { indexedDB: fakeIndexedDB(), storage: fakeStorage() };
    const session = createSession(createStore(d));
    await session.start();
    const first = session.state.history.now.id;
    expect(await marked(first)).toBe(true);
    await session.create({ name: 'Second' });
    const second = session.state.history.now.id;
    await settle();
    expect([await marked(first), await marked(second)]).toEqual([false, true]);
    expect(await session.open(first)).toBe(true);
    await settle();
    expect([await marked(first), await marked(second)]).toEqual([true, false]);
    expect(await session.open(first)).toBe(true);
    await settle();
    expect(await marked(first)).toBe(true);
    expect(await session.open('no-such-project')).toBe(false);
    await settle();
    expect([await marked(first), await marked('no-such-project')]).toEqual([true, false]);
  });
});
