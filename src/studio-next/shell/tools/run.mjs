/* global console, window, indexedDB, localStorage, setTimeout, fetch -- some of it runs in the page */
/* eslint-disable no-console */
// The studio build, served with its headers, driven in Chrome (muted): first run, Make a
// beat, add hits, reload, Undo and Redo, the other places, a second project. Build first:
//   npx vite build --config vite.config.studio.js
//   node src/studio-next/shell/tools/run.mjs <folder for screenshots>
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { chromium } from 'playwright';
import { chromePath, repoRoot } from '../../mock/tools/browser.mjs';

const out = process.argv[2];
if (!out) throw new Error('name a folder');
await mkdir(out, { recursive: true });
let failed = 0;
const check = (ok, what, detail = '') => {
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${what}${detail ? `: ${detail}` : ''}`);
};

const PORT = Number(process.env.STUDIO_PORT) || 4410 + (Number(process.env.STUDIO_PORT_SHIFT) || 0);
const server = spawn(
  process.execPath,
  [
    'node_modules/vite/bin/vite.js',
    'preview',
    '--config',
    'vite.config.studio.js',
    '--port',
    String(PORT),
    '--strictPort',
  ],
  { cwd: repoRoot, stdio: 'ignore' }
);
const base = `http://127.0.0.1:${PORT}/studio/next`;
for (let i = 0; i < 100; i += 1) {
  if (
    await fetch(base).then(
      (r) => r.ok,
      () => false
    )
  )
    break;
  await new Promise((done) => setTimeout(done, 100));
}
const browser = await chromium.launch({
  executablePath: chromePath(),
  args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'],
});
console.log(
  `${os.cpus()[0].model}, Chrome ${browser.version()}, load ${os.loadavg().map((n) => n.toFixed(1))}`
);
try {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', (e) => problems.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
  const status = () => page.locator('.sb-status strong').textContent();
  const position = () => page.locator('.sb-position strong').textContent();
  // The step grid's squares say what they are: "Snare, step 1, off".
  const step = (sound, n) =>
    page.locator('.sb-steps').getByRole('button', { name: new RegExp(`^${sound}, step ${n},`) });
  const isOn = async (sound, n) =>
    !(await step(sound, n).getAttribute('aria-label')).endsWith(', off');

  await page.goto(base, { waitUntil: 'networkidle' });
  check(await page.evaluate(() => window.crossOriginIsolated), 'the page is cross-origin isolated');
  await page.screenshot({ path: path.join(out, 'run_first.png') });
  await page.getByRole('button', { name: /Make a beat/ }).click();
  await page.waitForURL(`${base}/make`);
  await page.waitForFunction(
    () =>
      window.document.querySelector('.sb-status strong')?.textContent === 'Your beat is playing',
    null,
    { timeout: 20000 }
  );
  const from = await position();
  await page.waitForTimeout(1500);
  check(
    (await position()) !== from,
    'Make a beat opens Make with the starter beat playing',
    `${await status()}, bar ${from} to ${await position()}`
  );
  await page.screenshot({ path: path.join(out, 'run_make.png') });

  for (const n of [1, 3, 7]) await step('Snare', n).click();
  check(
    (await isOn('Snare', 1)) && (await isOn('Snare', 3)) && (await isOn('Snare', 7)),
    'three hits added'
  );
  // Reload straight after the last press, without waiting for any write.
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('.sb-steps');
  check(
    (await isOn('Snare', 1)) && (await isOn('Snare', 3)) && (await isOn('Snare', 7)),
    'after a reload the beat is still there'
  );
  const undo = page.getByRole('button', { name: 'Undo' });
  const redo = page.getByRole('button', { name: 'Redo' });
  await undo.click();
  check(
    (await isOn('Snare', 3)) && !(await isOn('Snare', 7)),
    'Undo takes back the last hit from before the reload'
  );
  await redo.click();
  check(await isOn('Snare', 7), 'Redo brings it back');

  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await page.waitForTimeout(1000);
  check((await position()) !== '1.1', 'Play works after a reload', `at ${await position()}`);

  // Another place and back: undo goes across, the sound stops when Make is left.
  await page.getByRole('tab', { name: 'Mix' }).click();
  await page.getByRole('slider', { name: 'Master level' }).waitFor();
  await page.screenshot({ path: path.join(out, 'run_mix.png') });
  await undo.click();
  await page.getByRole('tab', { name: 'Make' }).click();
  await page.waitForSelector('.sb-steps');
  check(!(await isOn('Snare', 7)), 'Undo pressed on Mix undid the hit made on Make');
  await redo.click();
  await page.getByRole('tab', { name: 'Record' }).click();
  await page.locator('.sb-record-place').waitFor();
  check(true, 'Record and Mix open');
  await page.getByRole('tab', { name: 'Make' }).click();

  // Projects.
  await page.getByRole('button', { name: /^Project:/ }).click();
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  await page.getByRole('textbox').fill('Night Ferry');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Project: Night Ferry' }).click();
  await page.getByRole('menuitem', { name: '+ New project' }).click();
  await page.getByRole('button', { name: 'Project: Project 1' }).waitFor();
  check(!(await isOn('Snare', 7)), 'a new project starts from the starter beat');
  await page.getByRole('button', { name: 'Project: Project 1' }).click();
  await page.getByRole('menuitem', { name: 'Open a project' }).click();
  const drawer = page.getByRole('dialog', { name: 'Library' });
  await drawer.getByRole('button', { name: /Night Ferry/ }).waitFor();
  await page.screenshot({ path: path.join(out, 'run_projects.png') });
  const used = await drawer.locator('.sb-drawer-foot p').last().textContent();
  check(/GB of .* GB used on this device/.test(used), 'the list shows storage used', used);
  await drawer.getByRole('button', { name: /Night Ferry/ }).dblclick();
  await page.getByRole('button', { name: 'Project: Night Ferry' }).waitFor();
  check(await isOn('Snare', 7), 'the first project opens with its hits');
  const size = await page.evaluate(async () => {
    const db = await new Promise((done) => {
      indexedDB.open('songboard-projects').onsuccess = (e) => done(e.target.result);
    });
    const all = await new Promise((done) => {
      db.transaction('history').objectStore('history').getAll().onsuccess = (e) =>
        done(e.target.result);
    });
    return {
      history: all.map((h) => h.past.length),
      journal: Object.values(localStorage).join('').length,
    };
  });
  console.log(
    `      undo steps kept per project ${size.history}; journal characters ${size.journal}`
  );
  check(problems.length === 0, 'no page errors', problems.join('; '));
} finally {
  await browser.close();
  server.kill();
}
console.log(failed ? `${failed} failed` : 'all passed');
process.exitCode = failed ? 1 : 0;
