// Keeps the projects of this device and of the account the same. One rule when two devices
// changed one project: **nothing is thrown away**. The one that reached the account first
// keeps the name; this device's is kept beside it as "<name> (from <device>)", here and in the
// account, and the result says so. No merging.
//
//   const sync = createSync({ backend, local, state, device: 'Studio laptop' });
//   await sync.project(id);   // { outcome, copy?, missing? }
//   await sync.all();         // [{ id, outcome, ... }]
//
// One sync runs at a time on a device (a second tab waits), and nothing is written into a
// project some tab has open (locks.js): sending it is safe, fetching it waits.
//
// outcome: 'open-here' (the account differs, and the project is open: nothing written; sync
// again once it is closed) | 'same' | 'pushed' | 'pulled' | 'both-kept' | 'only-here' (removed from the account
// elsewhere; left on this device) | 'deleted-here' (left in the account) | 'newer' (made by a
// later version of the studio; not touched) | 'damaged-here' (audio is gone on this device;
// nothing is sent or written) | 'none'.
//
// Undo steps and earlier versions stay on the device they were made on.
import { readable } from '../shell/document.js';
import { bytesText, sha256, textBytes } from './hash.js';
import { deviceLocks, openLock, syncLock } from './locks.js';
import { describe, fetched, namedBy, rebuild } from './manifest.js';
import { packAudio, packPlain } from './pack.js';

const TRIES = 4;

/** What was last the same on both sides, kept per project. `storage` as localStorage. */
export function createSyncState(storage, account = 'local') {
  const key = (id) => `songboard.sync.${account}.${id}`;
  return {
    get: (id) => {
      try {
        return JSON.parse(storage.getItem(key(id)));
      } catch {
        return null;
      }
    },
    set: (id, content) => storage.setItem(key(id), JSON.stringify({ content })),
    drop: (id) => storage.removeItem(key(id)),
  };
}

export function createSync({
  backend,
  local,
  state,
  device,
  account = 'local',
  locks = deviceLocks(),
  onProgress = () => {},
}) {
  const alone = (fn) => locks.request(syncLock(account), fn);
  /** Runs `fn`, which writes into project `id`, unless a tab has that project open. */
  const unlessOpen = (id, fn) =>
    locks.request(openLock(id), { ifAvailable: true }, (lock) =>
      lock ? fn() : { outcome: 'open-here' }
    );
  const get = (name) => backend.get(name);
  const manifestOf = async (head) => bytesText(await fetched(get, head.manifest));

  /** Sends what the account lacks, then moves the head. false: another got there first. */
  async function push(id, described, expected) {
    const { manifest, blobs } = described;
    const bytes = textBytes(manifest);
    const name = await sha256(bytes);
    const all = new Map([...blobs, [name, bytes]]);
    const audio = new Set(Object.values(manifest.audio).flatMap((a) => a.channels.flat()));
    const wanted = await backend.missing([...new Set([...namedBy(manifest), name])]);
    let sent = 0;
    for (const each of wanted) {
      if (!all.has(each)) continue; // audio that is not here: the account already has it
      // Packed only as it is about to go: what has arrived is not packed again.
      const stored = audio.has(each) ? packAudio(all.get(each)) : packPlain(all.get(each));
      await backend.put(each, stored, await sha256(stored));
      onProgress({ id, sent: (sent += 1), of: wanted.length });
    }
    const moved = await backend.swap(id, expected, {
      manifest: name,
      name: manifest.name,
      device,
    });
    if (moved.ok) state.set(id, manifest.content);
    return moved.ok;
  }

  /** Writes the account's project here. false: it changed here meanwhile. */
  async function pull(id, theirs, mine) {
    const { doc, takes } = await rebuild(theirs, get);
    if (!(await local.write(doc, takes, mine))) return false;
    state.set(id, theirs.content);
    return true;
  }

  /** One look and one move; null when something changed under it and it is to look again. */
  async function step(id) {
    const [mine, head] = await Promise.all([local.read(id), backend.head(id)]);
    const base = state.get(id);
    const theirs = head && (await manifestOf(head));
    if (theirs && readable(await docShell(theirs)) === 'newer') return { outcome: 'newer' };
    if (!mine) {
      if (!theirs) return { outcome: 'none' };
      // Deleted here and untouched since: it stays deleted. Changed since: their work comes back.
      if (base?.content === theirs.content) return { outcome: 'deleted-here' };
      return unlessOpen(id, async () =>
        (await pull(id, theirs, null)) ? { outcome: 'pulled' } : null
      );
    }
    if (mine.lost.length) return { outcome: 'damaged-here' };
    const described = await describe(mine, theirs);
    const { content } = described.manifest;
    const missing = described.missing.length ? { missing: described.missing } : {};
    if (!theirs) {
      if (base?.content === content) return { outcome: 'only-here' };
      return (await push(id, described, null)) ? { outcome: 'pushed', ...missing } : null;
    }
    if (theirs.content === content) {
      state.set(id, content);
      return { outcome: 'same', ...missing };
    }
    if (base?.content === theirs.content)
      return (await push(id, described, head.rev)) ? { outcome: 'pushed', ...missing } : null;
    if (base?.content === content)
      return unlessOpen(id, async () =>
        (await pull(id, theirs, mine)) ? { outcome: 'pulled' } : null
      );
    // Read again inside, so that what the tab last saved is in the copy.
    return unlessOpen(id, async () => {
      const latest = await local.read(id);
      if ((await describe(latest, theirs)).manifest.content !== content) return null;
      return keepBoth(id, latest, theirs, content);
    });
  }

  async function keepBoth(id, mine, theirs, content) {
    // Named from what it holds, so that a second go after a stop makes no second copy.
    const copyId = `copy-${(await sha256(textBytes([id, content]))).slice(0, 32)}`;
    const name = `${mine.doc.name} (from ${device})`;
    let copy = await local.read(copyId);
    if (!copy) {
      await local.write({ ...mine.doc, id: copyId, name }, present(mine.takes), null);
      copy = await local.read(copyId);
    }
    const there = await backend.head(copyId);
    if (!there) {
      const described = await describe(copy, theirs);
      if (!(await push(copyId, described, null))) return null;
    }
    if (!(await pull(id, theirs, mine))) return null;
    return { outcome: 'both-kept', copy: { id: copyId, name: copy.doc.name } };
  }

  const present = (takes) => new Map([...takes].filter(([, take]) => take));

  /** Enough of a document to ask whether this version of the studio can read it. */
  async function docShell(manifest) {
    const meta = bytesText(await fetched(get, manifest.parts.meta));
    const make = { tracks: [{}] };
    return { ...meta, make };
  }

  async function one(id) {
    for (let i = 0; i < TRIES; i += 1) {
      const done = await step(id);
      if (done) return done;
    }
    throw new Error('The project kept changing while it was being saved.');
  }

  return {
    project: (id) => alone(() => one(id)),
    all: () =>
      alone(async () => {
        const ids = new Set([...(await local.ids()), ...(await backend.heads()).map((h) => h.id)]);
        const out = [];
        for (const id of ids) out.push({ id, ...(await one(id)) });
        return out;
      }),
    /** Out of the account; this device keeps it. */
    removeFromAccount: (id) =>
      alone(async () => {
        const mine = await local.read(id);
        await backend.remove(id);
        if (mine) state.set(id, (await describe(mine)).manifest.content);
        else state.drop(id);
      }),
    /** Everything the account holds, gone; this device keeps its projects. */
    eraseAccount: () =>
      alone(async () => {
        const heads = await backend.heads();
        await backend.erase();
        for (const { id } of heads) state.drop(id);
      }),
  };
}
