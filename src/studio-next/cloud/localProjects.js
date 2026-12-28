// The projects on this device, as the sync layer sees them: the studio's own two databases
// (shell/store.js and record/takeStore.js). Nothing is deleted through here.
import { createTakeStore } from '../record/takeStore.js';
import { storeAudio } from '../shell/audioFiles.js';
import { takeAudioIds } from '../shell/archive.js';
import { createStore } from '../shell/store.js';

export function createLocalProjects({ store = createStore(), takes = createTakeStore() } = {}) {
  const complete = async (id) => {
    const [record, sides] = await Promise.all([takes.get(id), takes.channels(id)]);
    return record?.done && sides ? { rate: record.rate, sides } : null;
  };

  return {
    ids: async () => (await store.list()).map((doc) => doc.id),

    async read(id) {
      const found = await store.load(id);
      if (!found) return null;
      const audio = new Map();
      for (const take of takeAudioIds(found.doc)) audio.set(take, await complete(take));
      return { ...found, takes: audio };
    },

    /**
     * The audio first, then the document in one transaction, so a stop in between leaves the
     * old project whole. `previous` is what `read` gave: it is kept as an earlier version and
     * as an Undo step. false: the project changed here meanwhile, and nothing was written.
     */
    async write(doc, audio, previous = null) {
      for (const [id, { rate, sides }] of audio) {
        const have = await complete(id);
        if (have && have.sides[0].length === sides[0].length) continue;
        await takes.remove(id); // what a stopped write left
        await storeAudio(sides.length > 1 ? sides : sides[0], {
          project: doc.id,
          id,
          rate,
          store: takes,
        });
      }
      if (previous) await store.keepVersion(previous.doc);
      return store.save(doc, (previous?.seq ?? 0) + 1, {
        past: previous ? [...previous.past, previous.doc] : [],
        future: [],
      });
    },
  };
}
