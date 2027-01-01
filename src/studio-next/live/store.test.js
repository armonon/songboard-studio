// @vitest-environment node
// store.js against a real browser's IndexedDB. Skipped where there is no Chrome.
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromePath } from '../make/tools/browser.mjs';

describe.skipIf(!chromePath())('saved sets on disk', () => {
  let browser, page, server;
  beforeAll(async () => {
    const code = await readFile(new URL('./store.js', import.meta.url));
    server = createServer((req, res) => {
      const js = req.url === '/store.js';
      res.setHeader('Content-Type', js ? 'text/javascript' : 'text/html');
      res.end(
        js
          ? code
          : "<!doctype html><script type=module>import * as s from '/store.js'; globalThis.saved = s</script>"
      );
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { chromium } = await import('playwright');
    browser = await chromium.launch({ executablePath: chromePath() });
    page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
  }, 60000);
  afterAll(async () => {
    await browser?.close();
    server?.close();
  });

  it('opens version 1 sets, shares songs, and deletes only what nothing uses', async () => {
    const got = await page.evaluate(async () => {
      const old = await new Promise((resolve) => {
        const q = indexedDB.open('songboard-live', 1);
        q.onupgradeneeded = () => {
          q.result.createObjectStore('sources');
          q.result.createObjectStore('sets');
        };
        q.onsuccess = () => resolve(q.result);
      });
      const set = (made, ...hashes) => ({
        set: {
          made,
          sampleRate: 48000,
          songs: hashes.map((hash) => ({ hash, name: hash })),
          events: [{ at: 96000 }],
        },
      });
      await new Promise((resolve) => {
        const tx = old.transaction(['sources', 'sets'], 'readwrite');
        tx.objectStore('sources').put([[new Float32Array([1, 2])], null], 'v1');
        tx.objectStore('sets').put(set('1', 'v1'), '1');
        tx.oncomplete = resolve;
      });
      old.close();
      const s = globalThis.saved;
      const plain = (parts) => parts?.map((p) => p && p.map((c) => Array.from(c)));
      const out = { v1: plain(await s.read('v1', 'sources')) };
      const song = (hash) => ({
        meta: { hash },
        parts: [[new Float32Array([3]), new Float32Array([4])], null, [new Float32Array([5])]],
      });
      await s.saveSource(song('shared'));
      await s.saveSource(song('alone'));
      await s.saveSource(song('taken'));
      out.v2 = plain(await s.read('shared', 'sources'));
      out.none = await s.read('nothing', 'sources');
      await s.save(set('2', 'shared', 'alone', 'taken'));
      await s.save(set('3', 'shared'));
      const head = { ...set('4', 'taken'), start: 0, end: 1 };
      await s.writeTake(head, 0, [{ n: 0 }, { n: 1 }]);
      await s.writeTake(head, 1, []);
      await s.writeTake({ ...head, end: 9 }, 2, [{ n: 2 }]);
      out.take = await s.readTake('4');
      out.list = await s.savedSets();
      await s.deleteSet('2');
      out.after = [];
      for (const h of ['shared', 'alone', 'taken']) out.after.push(await s.hasSource(h));
      await s.dropTake('4');
      out.dropped = [await s.hasSource('taken'), await s.readTake('4')];
      await s.writeTake({ ...set('3', 'shared'), start: 0, end: 1 }, 0, [{ n: 0 }]);
      await s.save(set('3', 'shared'));
      out.finished = await s.read(null, 'takes');
      await s.deleteSet('3');
      await s.deleteSet('1');
      out.empty = [];
      for (const name of ['sources', 'sets', 'channels', 'takes', 'moves'])
        out.empty.push((await s.read(null, name)).length);
      return out;
    });
    expect(got.v1).toEqual([[[1, 2]], null]);
    expect(got.v2).toEqual([[[3], [4]], null, [[5]]]);
    expect(got.none).toBeUndefined();
    expect(got.take).toMatchObject({ end: 9, events: [{ n: 0 }, { n: 1 }, { n: 2 }] });
    expect(got.list.map((r) => [r.made, r.seconds])).toEqual([
      ['3', 2],
      ['2', 2],
      ['1', 2],
    ]);
    expect(got.after).toEqual([true, false, true]);
    expect(got.dropped).toEqual([false, undefined]);
    expect(got.finished).toEqual([]);
    expect(got.empty).toEqual([0, 0, 0, 0, 0]);
  }, 60000);
});
