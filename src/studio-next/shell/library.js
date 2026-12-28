// What the Library shows of a project, and what it may do to one (Library.jsx draws it).
import { openLock } from '../cloud/locks.js';
import { toMix } from '../mix/shellProject.js';
import { fromShell } from '../timeline/shellProject.js';
import { takeAudioIds, deleteRecordings } from './archive.js';
import { migrate } from './document.js';
import { keyNameOf } from './keyMenu.jsx';
import { W } from './words.js';

const LEFT_OVER = 10 * 60 * 1000; // ms after which a deletion nobody can undo is erased

const clock = (seconds) => {
  const all = Math.round(seconds);
  return `${Math.floor(all / 60)}:${String(all % 60).padStart(2, '0')}`;
};

const dayOf = (when, now) => {
  const date = new Date(when);
  const today = new Date(now);
  if (date.toDateString() === today.toDateString()) return W.today;
  const year = date.getFullYear() === today.getFullYear() ? undefined : 'numeric';
  // Day before month, as the approved pictures have it.
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year });
};

/** One row: the colours of its tracks, tempo, key, how long the song is, and its date. A
 * project that cannot be read by this version keeps its name and date. */
export function rowOf(doc, now = Date.now()) {
  const row = { id: doc.id, name: doc.name, date: dayOf(doc.updatedAt, now), stems: [] };
  try {
    const whole = migrate(doc);
    const bpm = whole.tempoMap[0].bpm;
    const stems = toMix(whole).tracks.map((t) => t.stem);
    return {
      ...row,
      stems: [...new Set(stems)],
      tempo: bpm,
      key: keyNameOf(whole.key.tonic, whole.key.mode),
      length: clock((fromShell(whole).songBeats * 60) / bpm),
    };
  } catch {
    return row;
  }
}

/** The ids some other tab has open. `mine`: the one this tab holds itself. */
export async function openElsewhere(mine, locks = globalThis.navigator?.locks) {
  const held = (await locks?.query?.())?.held ?? [];
  const count = new Map();
  for (const { name } of held) count.set(name, (count.get(name) ?? 0) + 1);
  const own = mine ? openLock(mine) : null;
  const prefix = openLock('');
  return new Set(
    [...count]
      .filter(([name, n]) => name.startsWith(prefix) && n > (name === own ? 1 : 0))
      .map(([name]) => name.slice(prefix.length))
  );
}

/** Erases deleted projects, and the recordings nothing else uses. One opened again meanwhile
 * is brought back instead. */
export async function erase(session, ids, { locks, recordings } = {}) {
  if (!ids.length) return;
  const open = await openElsewhere(null, locks);
  const audio = new Set();
  for (const id of ids) {
    if (open.has(id) || session.state.history?.now.id === id) session.restore(id);
    else for (const doc of await session.erase(id)) takeAudioIds(doc).forEach((a) => audio.add(a));
  }
  if (!audio.size) return;
  const used = await session.references();
  await deleteRecordings(
    [...audio].filter((id) => !used.includes(id)),
    recordings ? { store: recordings } : undefined
  );
}

export const leftOver = (session, now = Date.now()) =>
  Object.entries(session.deleted())
    .filter(([, when]) => now - when > LEFT_OVER)
    .map(([id]) => id);
