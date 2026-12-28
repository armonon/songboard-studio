/* global console, window, document, indexedDB, localStorage, setTimeout, fetch -- some of it runs in the page */
/* eslint-disable no-console */
// Record in the studio build, served with its headers, in Chrome with its fake microphone
// (muted): a take over the beat, a reload in the middle of it, two more, parts chosen,
// Undo, a reload, playback, the timing check. Build first:
//   npx vite build --config vite.config.studio.js
//   node src/studio-next/record/tools/run.mjs <folder for screenshots>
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

const PORT = Number(process.env.STUDIO_PORT) || 4411 + (Number(process.env.STUDIO_PORT_SHIFT) || 0);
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
  args: [
    '--mute-audio',
    '--autoplay-policy=no-user-gesture-required',
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
  ],
});
console.log(
  `${os.cpus()[0].model}, Chrome ${browser.version()}, load ${os.loadavg().map((n) => n.toFixed(1))}`
);
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.grantPermissions(['microphone']);
  // This run is of the fallback: the instruments over Web Audio and the browser recorder.
  // engineRun.mjs is the engine's.
  await context.addInitScript(() => localStorage.setItem('songboard.sound', 'web'));
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', (e) => problems.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
  const button = (name) => page.getByRole('button', { name, exact: true });
  const status = (text) =>
    page.waitForFunction(
      (want) => document.querySelector('.sb-status strong')?.textContent === want,
      text,
      { timeout: 20000 }
    );
  /** What the project and the recordings hold on disk. */
  const disk = () =>
    page.evaluate(async () => {
      const open = (name) =>
        new Promise((done) => {
          indexedDB.open(name).onsuccess = (e) => done(e.target.result);
        });
      const all = (db, store) =>
        new Promise((done) => {
          db.transaction(store).objectStore(store).getAll().onsuccess = (e) =>
            done(e.target.result);
        });
      const [projects, recordings, chunks] = await Promise.all([
        all(await open('songboard-projects'), 'projects'),
        all(await open('songboard-recordings'), 'recordings'),
        all(await open('songboard-recordings'), 'chunks'),
      ]);
      const track = projects[0].doc.record.tracks[0];
      return {
        version: projects[0].doc.version,
        takes: (track?.takes || []).map((t) => ({ n: t.n, from: t.from, to: t.to })),
        pick: track?.pick || [],
        recordings: recordings.map((r) => ({
          done: r.done,
          rate: r.rate,
          seconds:
            chunks.filter((c) => c.rec === r.id).reduce((n, c) => n + c.data.length, 0) / r.rate,
          loudest: Math.max(
            0,
            ...chunks
              .filter((c) => c.rec === r.id)
              .map((c) => c.data.reduce((m, v) => Math.max(m, Math.abs(v)), 0))
          ),
        })),
      };
    });
  const ready = () =>
    page.waitForFunction(() => {
      const record = document.querySelector('.sb-record');
      return record && !record.disabled;
    });

  await page.goto(base, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: /Make a beat/ }).click();
  await status('Your beat is playing');
  await page.getByRole('tab', { name: 'Record' }).click();
  await ready();
  check(await page.evaluate(() => window.crossOriginIsolated), 'isolated, microphone ready');
  const sound = await page.evaluate(() => document.documentElement.dataset.sound ?? 'web');
  check(sound === 'web', 'the fallback is what plays', sound);
  await page.screenshot({ path: path.join(out, 'run_record.png') });

  await button('Record').click();
  await status('Count-in');
  await page.screenshot({ path: path.join(out, 'run_count.png') });
  await status('Recording take 1');
  await page.waitForTimeout(4000);
  await page.screenshot({ path: path.join(out, 'run_recording.png') });
  await page.reload({ waitUntil: 'networkidle' });
  await ready();
  await page.waitForTimeout(800);
  let now = await disk();
  check(
    now.takes.length === 1 && now.recordings[0].done,
    'a reload mid-take keeps the take',
    `${now.recordings[0].seconds.toFixed(2)} s of about 4 s on disk, loudest ${now.recordings[0].loudest.toFixed(2)}`
  );
  check(
    now.recordings[0].seconds > 3 && now.recordings[0].seconds < 5,
    'at most the last half second is lost'
  );

  for (const n of [2, 3]) {
    await button('Back to the start').click();
    await button('Record').click();
    await status(`Recording take ${n}`);
    await page.waitForTimeout(5500);
    await button('Stop recording').click();
    await ready();
    await page.waitForTimeout(500);
  }
  now = await disk();
  check(
    now.takes.length === 3,
    'two more takes',
    JSON.stringify(now.takes.map((t) => +t.to.toFixed(2)))
  );
  check(
    now.pick.every((n) => n === 3),
    'the newest take is picked',
    now.pick.join()
  );

  const part = page.getByRole('button', { name: /^Use take 2 for bars 1 to/ });
  await part.waitFor();
  await part.click();
  await page.waitForTimeout(300);
  check((await disk()).pick[0] === 2, 'a part of take 2 chosen');
  await button('Undo').click();
  await page.waitForTimeout(300);
  check((await disk()).pick[0] === 3, 'Undo puts it back');
  await button('Redo').click();
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(out, 'run_takes.png') });
  const before = await disk();

  await page.reload({ waitUntil: 'networkidle' });
  await ready();
  await page.getByRole('button', { name: /^Use take 2 for bars 1 to/ }).waitFor();
  const after = await disk();
  check(
    after.pick[0] === 2 && JSON.stringify(after.takes) === JSON.stringify(before.takes),
    'after a reload the takes and the choice are still there'
  );
  check(after.version === 3, 'the project is version 3');

  await button('Back to the start').click();
  await button('Play').click();
  await status('Playing');
  await page.waitForTimeout(1500);
  const at = await page.locator('.sb-position strong').textContent();
  check(at !== '1.1', 'the takes play back with the beat', `position ${at}`);
  await button('Pause').click();

  await button('Hide takes').click();
  await button('Timing check').click();
  await button('Start the check').click();
  await status('Listening for the clicks');
  await page.waitForTimeout(5500);
  await page.screenshot({ path: path.join(out, 'run_timing.png') });
  const said = await page.locator('.sb-timing-main').textContent();
  check(
    said.includes('The check went wrong') || /\d+\s*ms/.test(said),
    'the timing check ends with a number or says it failed (the fake microphone cannot hear)',
    said.includes('The check went wrong') ? 'it said it failed' : 'it gave a number'
  );
  check(problems.length === 0, 'no page errors', problems.join('; '));
} finally {
  await browser.close();
  server.kill();
}
console.log(failed ? `${failed} failed` : 'all passed');
process.exitCode = failed ? 1 : 0;
