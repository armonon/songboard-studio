/* global console, document, fetch, indexedDB, performance, setTimeout, structuredClone, window */
/* eslint-disable no-console */
// The Library in the studio build, in Chrome: how fast it opens with 200 projects, delete and
// undo, a project open in another tab, and pictures at the two approved laptop sizes. Build first:
//   npx vite build --config vite.config.studio.js
//   node src/studio-next/shell/tools/library.mjs <folder for pictures>
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { cpus, loadavg } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { chromium } from 'playwright';
import { chromePath, repoRoot } from '../../mock/tools/browser.mjs';

let failed = 0;
const check = (ok, what, detail = '') => {
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${what}${detail ? `: ${detail}` : ''}`);
};
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const out = path.resolve(process.argv[2] || '.local-data/library-shots');
mkdirSync(out, { recursive: true });
const port = Number(process.env.STUDIO_PORT) || 4545 + (Number(process.env.STUDIO_PORT_SHIFT) || 0);
const server = spawn(
  process.execPath,
  [
    'node_modules/vite/bin/vite.js',
    'preview',
    '--config',
    'vite.config.studio.js',
    '--port',
    String(port),
  ],
  { cwd: repoRoot, stdio: 'ignore' }
);
const base = `http://127.0.0.1:${port}/studio/next`;
for (let i = 0; i < 100; i += 1) {
  const up = await fetch(base).then(
    (r) => r.ok,
    () => false
  );
  if (up) break;
  await pause(100);
}
const browser = await chromium.launch({ executablePath: chromePath(), args: ['--mute-audio'] });
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const drawer = page.getByRole('dialog', { name: 'Library' });
  const rows = drawer.locator('.sb-projectrow');
  const open = async (p = page) => {
    await p.getByRole('button', { name: 'Library', exact: true }).first().click();
  };
  await page.goto(base, { waitUntil: 'networkidle' });
  await open();
  await drawer.getByText('No projects yet').waitFor();
  await page.screenshot({ path: path.join(out, 'library_empty_1440x900.png') });
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /Make a beat/ }).click();
  await page.getByRole('button', { name: /^Project:/ }).waitFor();
  await pause(1000);

  // 200 projects, copies of the one just made with names, tempos, keys and dates of their own.
  await page.evaluate(
    () =>
      new Promise((done, fail) => {
        const made = indexedDB.open('songboard-projects');
        made.onsuccess = () => {
          const tx = made.result.transaction('projects', 'readwrite');
          const store = tx.objectStore('projects');
          store.getAll().onsuccess = (event) => {
            const [one] = event.target.result;
            for (let n = 1; n < 200; n += 1) {
              const doc = structuredClone(one.doc);
              doc.id = `made-${n}`;
              doc.name = `Song ${String(n).padStart(3, '0')}`;
              doc.tempoMap[0].bpm = 80 + (n % 60);
              doc.key.tonic = n % 12;
              doc.updatedAt -= n * 3600000;
              doc.record.tracks = ['voice', 'guitar'].slice(0, n % 3).map((kind, i) => ({
                id: `${kind}-${i}`,
                name: kind,
                kind,
                mute: false,
                solo: false,
                takes: [],
                edges: [],
                pick: [],
              }));
              store.put({ id: doc.id, seq: 1, writer: 'check', doc });
            }
          };
          tx.oncomplete = () => done(made.result.close());
          tx.onerror = () => fail(tx.error);
        };
      })
  );
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByRole('button', { name: /^Project:/ }).waitFor();
  const times = [];
  for (let go = 0; go < 5; go += 1) {
    // From the press to the frame in which all 200 rows are drawn.
    times.push(
      await page.evaluate(
        () =>
          new Promise((done) => {
            const press = [...document.querySelectorAll('button')].find(
              (b) => b.textContent === 'Library' && b.offsetParent
            );
            const from = performance.now();
            press.click();
            const look = () => {
              if (document.querySelectorAll('.sb-projectrow').length === 200)
                window.requestAnimationFrame(() =>
                  window.setTimeout(() => done(performance.now() - from), 0)
                );
              else window.requestAnimationFrame(look);
            };
            look();
          })
      )
    );
    await page.keyboard.press('Escape');
    await drawer.waitFor({ state: 'detached' });
    await pause(300);
  }
  const worst = Math.max(...times);
  console.log(
    `      ${cpus()[0].model}, Chrome ${browser.version()}, load ${loadavg().map((v) => v.toFixed(1))}`
  );
  check(
    worst < 500,
    '200 projects are drawn in under half a second',
    `${times.map((t) => Math.round(t)).join(', ')} ms`
  );

  await open();
  await rows.first().waitFor();
  const full = await drawer.locator('.sb-projectrow small').count();
  check(full === 200, 'every row says tempo, key and length', `${full} of 200`);
  await page.screenshot({ path: path.join(out, 'library_1440x900.png') });
  await page.setViewportSize({ width: 1024, height: 640 });
  await pause(300);
  await page.screenshot({ path: path.join(out, 'library_1024x640.png') });
  await drawer.getByRole('tab', { name: 'Loops' }).click();
  await page.screenshot({ path: path.join(out, 'library_loops_1024x640.png') });
  await page.setViewportSize({ width: 1440, height: 900 });
  await pause(300);
  await page.screenshot({ path: path.join(out, 'library_loops_1440x900.png') });
  await drawer.getByRole('tab', { name: 'Projects' }).click();

  const more = async (item) => {
    await drawer.getByRole('button', { name: 'More' }).click();
    await page.getByRole('menuitem', { name: item }).click();
  };
  await drawer.getByRole('searchbox').fill('Song 007');
  check((await rows.count()) === 1, 'search finds one by name');
  await more('Delete');
  await drawer.getByText('Song 007 deleted.').waitFor();
  await rows
    .first()
    .waitFor({ state: 'detached', timeout: 5000 })
    .catch(() => {});
  check((await rows.count()) === 0, 'a deleted project leaves the list');
  await page.screenshot({ path: path.join(out, 'library_deleted_1440x900.png') });
  await drawer.getByRole('button', { name: 'Undo' }).click();
  await rows.first().waitFor();
  check((await rows.count()) === 1, 'Undo brings it back');
  await more('Delete');
  await page.keyboard.press('Escape');
  await pause(800);
  const left = await page.evaluate(
    () =>
      new Promise((done) => {
        const made = indexedDB.open('songboard-projects');
        made.onsuccess = () => {
          const get = made.result.transaction('projects').objectStore('projects').count('made-7');
          get.onsuccess = () => done(get.result);
        };
      })
  );
  check(left === 0, 'closing the Library erases it', `${left} left`);

  // A second tab with another project open.
  const other = await context.newPage();
  await other.goto(base, { waitUntil: 'networkidle' });
  await open(other);
  const there = other.getByRole('dialog', { name: 'Library' });
  await there.getByRole('searchbox').fill('Song 003');
  await there.locator('.sb-projectrow').dblclick();
  await other.getByRole('button', { name: 'Project: Song 003' }).waitFor();
  await page.bringToFront();
  await open();
  await drawer.getByRole('searchbox').fill('Song 003');
  await rows.getByText('Open in another tab').waitFor();
  await drawer.getByRole('button', { name: 'More' }).click();
  const off = await page.getByRole('menuitem', { name: /^Delete/ }).isDisabled();
  check(off, 'a project open in another tab says so and cannot be deleted');
  await page.screenshot({ path: path.join(out, 'library_open_elsewhere_1440x900.png') });
  check(!errors.length, 'no errors on the page', errors.join('; '));
} finally {
  await browser.close();
  server.kill();
}
console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exitCode = failed ? 1 : 0;
