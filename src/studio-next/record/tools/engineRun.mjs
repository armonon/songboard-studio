/* global console, document, indexedDB, setTimeout, fetch, localStorage -- some of it runs in the page */
/* eslint-disable no-console */
// Record in the studio build through the engine, with what goes to the speakers wired back
// into the "microphone" through a delay (muted; generated audio only). After the timing check,
// a take of the click alone must have every click on the grid to the sample, and two takes
// over the beat must be the same to the sample. Build first:
//   npx vite build --config vite.config.studio.js
//   node src/studio-next/record/tools/engineRun.mjs
import { spawn } from 'node:child_process';
import os from 'node:os';
import process from 'node:process';
import { chromium } from 'playwright';
import { chromePath, repoRoot } from '../../mock/tools/browser.mjs';
import { loopBack } from './loopback.mjs';

const PORT = Number(process.env.STUDIO_PORT) || 4412 + (Number(process.env.STUDIO_PORT_SHIFT) || 0);
const failed = [];
const check = (ok, what, detail = '') => {
  const line = `${ok ? 'ok  ' : 'FAIL'}  ${what}${detail ? `: ${detail}` : ''}`;
  if (!ok) failed.push(line);
  console.log(line);
};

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
const load = () => os.loadavg().map((n) => n.toFixed(1));
console.log(`${os.cpus()[0].model}, Chrome ${browser.version()}, load ${load()}`);

/** Where each sound in `data` starts: louder than `level` after 50 ms of quiet. */
const onsets = (data, rate, level) => {
  const found = [];
  for (let i = 0, quiet = Infinity; i < data.length; i += 1) {
    if (Math.abs(data[i]) > level) {
      if (quiet > rate / 20) found.push(i);
      quiet = 0;
    } else quiet += 1;
  }
  return found;
};

/** A new browser profile on Record, the loop `delay` seconds long, after its timing check. */
async function session(delay, tile) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.grantPermissions(['microphone']);
  await context.addInitScript(loopBack, delay);
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', (e) => problems.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
  const button = (name) => page.getByRole('button', { name, exact: true });
  const status = (text) =>
    page.waitForFunction(
      (want) => document.querySelector('.sb-status strong')?.textContent === want,
      text,
      { timeout: 30000 }
    );
  const ready = () =>
    page.waitForFunction(() => {
      const record = document.querySelector('.sb-record');
      return record && !record.disabled;
    });
  await page.goto(base, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: tile }).click();
  if (String(tile).includes('beat')) {
    await status('Your beat is playing');
    await page.getByRole('tab', { name: 'Record' }).click();
  }
  await ready();
  const sound = await page.evaluate(() => document.documentElement.dataset.sound);
  check(sound === 'engine', 'the engine is what plays', sound);
  await button('Timing check').click();
  await button('Start the check').click();
  await status('Listening for the clicks');
  await page.waitForFunction(() => {
    const said = document.querySelector('.sb-timing-main')?.textContent || '';
    return /\d+\s*ms|went wrong/.test(said);
  });
  const timing = await page.evaluate(() => {
    const said = document.querySelector('.sb-timing-main').textContent;
    const kept = Object.values(JSON.parse(localStorage.getItem('songboard.timing.exact') || '{}'));
    return { said, kept: kept[0] };
  });
  check(
    Boolean(timing.kept),
    `loop delay ${delay * 1000} ms: the timing check measured`,
    timing.kept ? `${timing.kept.frames} frames, shown as ${timing.kept.ms} ms` : timing.said
  );
  await page.goBack();
  await ready();

  /** A take from the start, about `seconds` long, as the project and the store have it. */
  async function take(n, seconds) {
    await button('Back to the start').click();
    await button('Record').click();
    await status(`Recording take ${n}`);
    await page.waitForTimeout(seconds * 1000);
    await button('Stop recording').click();
    await ready();
    await page.waitForTimeout(500);
    const got = await page.evaluate(async () => {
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
      const { doc } = projects.sort((a, b) => b.doc.createdAt - a.doc.createdAt)[0];
      const last = doc.record.tracks[0].takes.at(-1);
      const recording = recordings.find((r) => r.id === last.audio);
      const data = chunks
        .filter((c) => c.rec === last.audio)
        .sort((a, b) => a.i - b.i)
        .flatMap((c) => Array.from(c.data));
      return {
        data,
        rate: recording.rate,
        shift: last.shift,
        bpm: doc.tempoMap[0].bpm,
      };
    });
    return got;
  }
  return { page, context, button, status, take, problems };
}

try {
  for (const delay of [0.0213, 0.0873]) {
    const s = await session(delay, /Sing or play/);
    await s.page.getByRole('switch', { name: 'Click', exact: true }).click();
    const t = await s.take(1, 6);
    const at = onsets(t.data, t.rate, 0.1);
    const from = Math.round(t.shift * t.rate);
    const expected = (k) => from + Math.round((k * 60 * t.rate) / t.bpm);
    const off = at.map((frame, k) => frame - expected(k));
    check(
      at.length >= 7 && off.every((n) => n === 0),
      `loop delay ${delay * 1000} ms: every click of a take is on the grid`,
      `${at.length} clicks at ${t.bpm} bpm, frames from the grid ${off.join(' ')}; shift ${from} frames`
    );
    check(s.problems.length === 0, 'no page errors', s.problems.join('; '));
    await s.context.close();
  }

  const s = await session(0.0213, /Make a beat/);
  const one = await s.take(1, 6);
  const two = await s.take(2, 6);
  // From bar 1 on, as the takes are placed: each knows how late its own recording began.
  const placed = (t) => t.data.slice(Math.round(t.shift * t.rate));
  const [a, b] = [placed(one), placed(two)];
  const length = Math.min(a.length, b.length) - one.rate / 2;
  const top = one.data.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  let worst = 0;
  for (let i = 0; i < length; i += 1) worst = Math.max(worst, Math.abs(a[i] - b[i]));
  // Before the beat the loop carries digital silence, so anything at all is its first sample.
  // A threshold on loudness would read the quiet start of the sound as lateness.
  const first = (t) => t.data.findIndex((v) => Math.abs(v) > 1e-5) - Math.round(t.shift * t.rate);
  check(
    top > 0.05 && worst < 1e-3 && first(one) === 0 && first(two) === 0,
    'two takes over the beat are the same, sample for sample, and start on the grid',
    `${(length / one.rate).toFixed(2)} s compared, loudest ${top.toFixed(2)}, largest difference ${worst.toExponential(1)}; first sound ${first(one)} and ${first(two)} frames from the grid`
  );
  await s.button('Back to the start').click();
  await s.button('Play').click();
  await s.status('Playing');
  await s.page.waitForTimeout(2000);
  const at = await s.page.locator('.sb-position strong').textContent();
  check(at !== '1.1', 'the takes play back with the beat', `position ${at}`);
  await s.button('Pause').click();

  // Make on the engine: a hit played after its count-in is written into the beat.
  const rows = () =>
    s.page.evaluate(async () => {
      const db = await new Promise((done) => {
        indexedDB.open('songboard-projects').onsuccess = (e) => done(e.target.result);
      });
      const all = await new Promise((done) => {
        db.transaction('projects').objectStore('projects').getAll().onsuccess = (e) =>
          done(e.target.result);
      });
      return all[0].doc.make.tracks[0].variations[0].cells.map((row) => JSON.stringify(row));
    });
  await s.page.getByRole('tab', { name: 'Make' }).click();
  await s.page.locator('.sb-step').first().waitFor();
  await s.page.waitForTimeout(500);
  const before = await rows();
  await s.page.getByRole('button', { name: 'Record', exact: true }).click();
  await s.page.waitForTimeout(3300);
  const where = await s.page.locator('.sb-position strong').textContent();
  // Pads until one of them lands on a step that was empty.
  for (const pad of [3, 7, 11, 15]) {
    await s.page.locator('.sb-pad').nth(pad).click();
    await s.page.waitForTimeout(370);
  }
  await s.page.waitForTimeout(600);
  const after = await rows();
  const changed = after.flatMap((row, i) => (row !== before[i] ? [i + 1] : []));
  check(
    where !== '1.1' && changed.length > 0,
    'Make counts in, runs, and takes played hits',
    `position ${where} after the count-in; rows changed: ${changed.join(' ') || 'none'}`
  );
  check(s.problems.length === 0, 'no page errors', s.problems.join('; '));
} catch (error) {
  check(false, 'the run stopped part way', String(error.stack || error));
} finally {
  await browser.close();
  server.kill();
}
console.log(`load ${load()}`);
// Last, so that a shortened log still says what failed.
console.log(failed.length ? `${failed.length} failed:\n${failed.join('\n')}` : 'all passed');
process.exitCode = failed.length ? 1 : 0;
