/* global document, window, fetch, setTimeout, indexedDB, DataTransfer, File, DragEvent */
// What is changed in Arrange is what Mix plays and Finish exports, checked in the studio
// build in Chrome (muted, fake microphone). Build first:
//   npx vite build --config vite.config.studio.js
//   node src/studio-next/timeline/tools/arranged.mjs [folder for screenshots]
// STUDIO_BEFORE=<an older build's folder>: the beat and the take are made and exported in
// that build first, and this build's export of the untouched project must be the same, byte
// for byte. The files are brought in afterwards, which an old build may not be able to do.
import { Buffer } from 'node:buffer';
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { unzipSync } from 'fflate';
import { chromium } from 'playwright';
import { chromePath, repoRoot } from '../../mock/tools/browser.mjs';
import { readWav, writeWav } from '../../export/wav.js';

const PORT = Number(process.env.STUDIO_PORT) || 4416 + (Number(process.env.STUDIO_PORT_SHIFT) || 0);
const BEFORE = process.env.STUDIO_BEFORE;
const RATE = 48000;
const BEAT = 30000; // at 96 BPM
const BAR = 4 * BEAT;
const out = process.argv[2];
if (out) mkdirSync(out, { recursive: true });
const say = (line) => process.stdout.write(`${line}\n`);
const results = [];
const check = (ok, what, detail = '') => {
  results.push(ok);
  say(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail ? `: ${detail}` : ''}`);
};
const began = Date.now();
let at = 'start';
/** Printed as it is reached, so that a run that waits somewhere says where. */
const step = (what) => {
  at = what;
  say(`     ${((Date.now() - began) / 1000).toFixed(0)} s: ${what}`);
};
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const base = `http://127.0.0.1:${PORT}/studio/next`;

async function serve(outDir) {
  const child = spawn(
    process.execPath,
    [
      'node_modules/vite/bin/vite.js',
      'preview',
      '--config',
      'vite.config.studio.js',
      '--port',
      String(PORT),
      '--strictPort',
      ...(outDir ? ['--outDir', outDir] : []),
    ],
    { cwd: repoRoot, stdio: 'ignore' }
  );
  for (let i = 0; i < 300; i += 1) {
    const up = await fetch(base).then(
      (r) => r.ok,
      () => false
    );
    if (up) return child;
    await pause(100);
  }
  child.kill();
  throw new Error('The preview server did not start.');
}
const closed = (child) =>
  new Promise((done) => {
    child.on('exit', done);
    child.kill();
  });

/** A stereo WAV: `seconds` long, a tone from 0.5 s for 0.2 s. */
function tone(hz, seconds = 1) {
  const l = new Float32Array(seconds * RATE);
  for (let i = 0; i < 0.2 * RATE; i += 1)
    l[RATE / 2 + i] = 0.5 * Math.sin((2 * Math.PI * hz * i) / RATE);
  return Buffer.from(writeWav({ l, r: l }, RATE, { bits: 24 }));
}

const loudest = (file, from, to) => {
  let found = 0;
  for (let i = from; i < Math.min(to, file.l.length); i += 1)
    found = Math.max(found, Math.abs(file.l[i]), Math.abs(file.r[i]));
  return found;
};
/** The largest difference between `now` from `at` on and `was` from `from` on, `frames` long. */
function apart(now, at, was, from, frames) {
  let most = 0;
  for (let i = 0; i < frames; i += 1) {
    for (const side of ['l', 'r']) {
      most = Math.max(most, Math.abs((now[side][at + i] ?? 0) - (was[side][from + i] ?? 0)));
    }
  }
  return most;
}

let server;
let browser;
// Some waits have no limit of their own (a script in the page, the database), so the whole
// run has one.
setTimeout(
  () => {
    check(false, 'the run ends in 12 minutes', `still at: ${at}`);
    server?.kill();
    browser?.close();
    setTimeout(() => process.exit(1), 5000);
  },
  12 * 60 * 1000
);
try {
  step('preview server');
  server = await serve(BEFORE);
  step('Chrome');
  browser = await chromium.launch({
    executablePath: chromePath(),
    args: [
      '--mute-audio',
      '--autoplay-policy=no-user-gesture-required',
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
    ],
  });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    acceptDownloads: true,
  });
  await context.grantPermissions(['microphone']);
  const page = await context.newPage();
  page.setDefaultTimeout(120000);
  const problems = [];
  page.on('pageerror', (e) => problems.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
  const button = (name) => page.getByRole('button', { name, exact: true });
  const tab = (name) => page.getByRole('tab', { name, exact: true }).first().click();
  const status = (text) =>
    page.waitForFunction(
      (want) => document.querySelector('.sb-status strong')?.textContent === want,
      text
    );
  /**
   * Waits until the project kept on the device passes `test`: a save comes when it comes, and
   * a page opened before it would not have the change.
   */
  const stored = async (test, what) => {
    step(`waiting for the save of ${what}`);
    const until = Date.now() + 120000;
    for (;;) {
      const doc = await page.evaluate(async () => {
        const db = await new Promise((done) => {
          indexedDB.open('songboard-projects').onsuccess = (e) => done(e.target.result);
        });
        const all = await new Promise((done) => {
          db.transaction('projects').objectStore('projects').getAll().onsuccess = (e) =>
            done(e.target.result);
        });
        db.close();
        return all.at(-1)?.doc;
      });
      if (doc && test(doc)) return;
      if (Date.now() > until) throw new Error(`Not saved: ${what}.`);
      await pause(200);
    }
  };
  const shot = (name) => out && page.screenshot({ path: path.join(out, `${name}.png`) });

  /** Finish's export of `what`, read: { name: wav }. */
  const exported = async (what) => {
    step(`export ${what}`);
    await tab('Mix');
    await button('Finish').click();
    await page.waitForSelector('.sb-loudbar');
    await page.getByRole('radio', { name: what }).click();
    const download = page.waitForEvent('download', { timeout: 300000 });
    await button('Export').click();
    const got = await download;
    const bytes = new Uint8Array(readFileSync(await got.path()));
    const files = got.suggestedFilename().endsWith('.zip')
      ? unzipSync(bytes)
      : { [got.suggestedFilename()]: bytes };
    await page.waitForSelector('.sb-done');
    await button('Back to Mix').click();
    await page.waitForSelector('.sb-strips');
    return files;
  };
  const read = (files) =>
    Object.fromEntries(
      Object.entries(files).map(([name, bytes]) => [name.replace('.wav', ''), readWav(bytes)])
    );

  // ------------------------------------------ a beat and a take over it
  step('make a beat');
  await page.goto(base, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: /Make a beat/ }).click();
  await status('Your beat is playing');
  for (let i = 0; i < 4; i += 1) await page.locator('.sb-tempo .sb-nudge').nth(1).click();
  step('record a take');
  await tab('Record');
  await page.waitForFunction(() => {
    const found = document.querySelector('.sb-record');
    return found && !found.disabled;
  });
  await button('Record').click();
  await status('Recording take 1');
  await pause(4000);
  await button('Stop recording').click();
  await stored((doc) => doc.record?.tracks?.[0]?.takes?.length === 1, 'the take');
  // ------------------------------------------------------- untouched, old build and new
  if (BEFORE) {
    const song = await exported(/Every track/);
    const whole = await exported(/The song|Song/);
    await closed(server);
    server = await serve();
    await page.goto(`${base}/mix`, { waitUntil: 'networkidle' });
    await page.waitForSelector('.sb-strips');
    const tracksNow = await exported(/Every track/);
    const wholeNow = await exported(/The song|Song/);
    const differ = (a, b) =>
      [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(
        (name) => !a[name] || !b[name] || !Buffer.from(a[name]).equals(Buffer.from(b[name]))
      );
    const different = [...differ(song, tracksNow), ...differ(whole, wholeNow)];
    check(
      different.length === 0,
      'an untouched project exports the same bytes as before the change',
      different.length
        ? `differ: ${different.join(', ')}`
        : `${Object.keys(tracksNow).join(', ')}; ${Object.keys(wholeNow).join()}`
    );
  }

  // ----------------------------------------------------------------------- two files
  step('bring in two files');
  await tab('Record');
  await page.evaluate(
    async (list) => {
      const transfer = new DataTransfer();
      for (const { name, data } of list) {
        const bytes = await (await fetch(`data:audio/wav;base64,${data}`)).arrayBuffer();
        transfer.items.add(new File([bytes], name, { type: 'audio/wav' }));
      }
      window.dispatchEvent(
        new DragEvent('drop', { dataTransfer: transfer, bubbles: true, cancelable: true })
      );
    },
    [
      { name: 'Click.wav', data: tone(987).toString('base64') },
      { name: 'Gone.wav', data: tone(1553).toString('base64') },
    ]
  );
  await stored((doc) => doc.record?.tracks?.length === 3, 'the two files');

  // ------------------------------------------------------------ before any change
  // The take is compared to the sample with its effects off: an effect that moves or listens
  // (Auto Pitch, the compressor) need not do the same thing at another place in the song.
  await tab('Mix');
  await page.locator('.sb-strip-name', { hasText: 'Voice' }).click();
  const on = page.locator('.sb-effect-head .sb-fx[aria-checked="true"]');
  for (let left = await on.count(); left > 0; left -= 1) await on.first().click();
  await pause(300);
  const song = await exported(/Every track/);
  const was = read(song);
  const names = Object.keys(was);
  const stem = (word) => names.find((n) => n.startsWith(word));
  const [beat, voice, click, gone] = ['Beat', 'Voice', 'Click', 'Gone'].map(stem);
  check(
    [beat, voice, click, gone].every((n) => n && loudest(was[n], 0, was[n].l.length) > 0.01),
    'the beat, the take and both files are in the export',
    names.join(', ')
  );

  // ------------------------------------------------- move one of each, delete one
  step('move and delete in Arrange');
  await tab('Arrange');
  await page.waitForURL('**/arrange');
  await page.locator('[data-block]').first().waitFor({ state: 'attached' });
  const ids = await page
    .locator('[data-block]')
    .evaluateAll((all) => all.map((b) => b.dataset.block));
  const nameOf = (id) => id.split(':')[1];
  const block = (id) => page.locator(`[data-block="${id}"]`);
  const beatBlock = ids.find((id) => id.startsWith('make:beat:'));
  const takeBlock = ids.find((id) => id.startsWith('record:voice'));
  const fileBlocks = ids.filter((id) => id.startsWith('record:music'));
  check(
    beatBlock && takeBlock && fileBlocks.length === 2,
    'Arrange draws the beat, the take and the two files',
    ids.join(' ')
  );
  const move = async (id, bars) => {
    await block(id).focus();
    for (let i = 0; i < bars; i += 1) await page.keyboard.press('Alt+ArrowRight');
  };
  await move(beatBlock, 1);
  await move(takeBlock, 2);
  await move(fileBlocks[0], 1);
  await block(fileBlocks[1]).focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Delete');
  await stored(
    (doc) => Object.keys(doc.arrangement?.songboard?.takes ?? {}).length === 3,
    'the moves and the deletion'
  );
  await shot('arranged');

  // ------------------------------------------------------------ what Arrange plays
  /** The strips heard, each with the first bar (from 1) it was heard in. */
  const listen = async (seconds) => {
    step('play in Arrange');
    await button('Back to the start').click();
    await button('Play').click();
    const first = {};
    const started = Date.now();
    while (Date.now() - started < seconds * 1000) {
      const { at, heard } = await page.evaluate(() => ({
        at: document.querySelector('.sb-position strong')?.textContent ?? '1.1',
        heard: document.querySelector('.sb')?.dataset.sounding ?? '',
      }));
      for (const id of heard.split(' ').filter(Boolean)) first[id] ??= Number(at.split('.')[0]);
      await pause(40);
    }
    await button('Pause')
      .click({ timeout: 2000 })
      .catch(() => {});
    return first;
  };
  const played = await listen(9);
  const voiceId = nameOf(takeBlock);
  const clickId = nameOf(fileBlocks[0]);
  const goneId = nameOf(fileBlocks[1]);
  check(
    played.beat === 2 && played[voiceId] === 3 && played[clickId] === 2 && !(goneId in played),
    'Arrange plays each at its new bar, and not the deleted one',
    JSON.stringify(played)
  );

  // ------------------------------------------------------------------- what is exported
  const after = read(await exported(/Every track/));
  const all = (file) => file.l.length;
  // The beat's later bars are the loop's later bars, a bar late.
  const loops = all(was[beat]) - BAR;
  check(
    loudest(after[beat], 0, BAR) === 0 && apart(after[beat], 2 * BAR, was[beat], BAR, loops) < 2e-6,
    'the beat is a bar later, to the sample, and its old first bar is silent',
    `largest difference ${apart(after[beat], 2 * BAR, was[beat], BAR, loops)}`
  );
  const moved = (name, bars, what) => {
    const shift = bars * BAR;
    const difference = apart(after[name], shift, was[name], 0, all(was[name]));
    check(
      loudest(after[name], 0, shift) === 0 &&
        difference < 2e-6 &&
        loudest(after[name], shift + all(was[name]), all(after[name])) === 0,
      `${what} is ${bars} bar(s) later, to the sample, and nowhere else`,
      `largest difference ${difference}`
    );
  };
  moved(voice, 2, 'the take');
  moved(click, 1, 'the file');
  check(
    loudest(after[gone], 0, all(after[gone])) === 0,
    'the deleted file is silent from end to end'
  );
  const [song2] = Object.values(read(await exported(/The song|Song/)));
  check(
    loudest(song2, 0, BAR - 1) === 0 && loudest(song2, BAR, 2 * BAR) > 0.01,
    'the exported song is silent in its first bar, where everything was, and sounds after',
    `bar 1 ${loudest(song2, 0, BAR - 1)}, bar 2 ${loudest(song2, BAR, 2 * BAR).toFixed(3)}`
  );

  // ------------------------------------------------------------------- what Mix plays
  step('play in Mix');
  await button('Play').click();
  const meter = (name) => page.getByRole('meter', { name: new RegExp(`^Loudness, ${name}`) });
  const peaks = {};
  const started = Date.now();
  while (Date.now() - started < 9000) {
    for (const name of ['Click', 'Gone']) {
      const value = Number(await meter(name).getAttribute('aria-valuenow'));
      const low = Number(await meter(name).getAttribute('aria-valuemin'));
      peaks[name] = Math.max(peaks[name] ?? low, value);
    }
    await pause(40);
  }
  const floor = Number(await meter('Gone').getAttribute('aria-valuemin'));
  check(
    peaks.Click > floor && peaks.Gone === floor,
    'Mix plays the moved file and not the deleted one',
    JSON.stringify({ ...peaks, floor })
  );
  await shot('arranged-mix');
  check(problems.length === 0, 'no errors in the page', problems.slice(0, 5).join(' | '));
} catch (error) {
  check(false, 'the run finished', error.stack);
} finally {
  await browser?.close();
  server?.kill();
}
process.exit(results.every(Boolean) && results.length ? 0 : 1);
