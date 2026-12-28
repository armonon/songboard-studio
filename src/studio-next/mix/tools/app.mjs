/* global document, fetch, setTimeout, indexedDB -- some of it runs in the page */
// Mix inside the studio build's app, driven in Chrome (muted). Build first:
//   npx vite build --config vite.config.studio.js
//   node src/studio-next/mix/tools/app.mjs [folder for screenshots]
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { chromium } from 'playwright';
import { chromePath, repoRoot } from '../../mock/tools/browser.mjs';
import { readWav } from '../../export/wav.js';
import { checkFormats } from '../../export/tools/formats.mjs';
import { resample } from '../songSources.js';

const PORT = Number(process.env.STUDIO_PORT) || 4414 + (Number(process.env.STUDIO_PORT_SHIFT) || 0);
const out = process.argv[2];
if (out) mkdirSync(out, { recursive: true });
const say = (line) => process.stdout.write(`${line}\n`);
const results = [];
const check = (ok, what, detail = '') => {
  results.push(ok);
  say(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail ? `: ${detail}` : ''}`);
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
let browser;
try {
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
  page.setDefaultTimeout(60000);
  const problems = [];
  page.on('pageerror', (e) => problems.push(String(e)));
  page.on('console', (m) => {
    // "The engine did not start" or "could not render" means the screens fell back.
    const fell = m.type() === 'warning' && /engine/i.test(m.text());
    if (m.type() === 'error' || fell) problems.push(m.text());
  });
  const button = (name) => page.getByRole('button', { name, exact: true });
  const shot = (name) => out && page.screenshot({ path: path.join(out, `${name}.png`) });
  const master = () => page.locator('.sb-strip-master small').textContent();
  const loudness = async (was) => {
    await page.waitForFunction((old) => {
      const text = document.querySelector('.sb-strip-master small')?.textContent ?? '';
      return /\d LUFS/.test(text) && text !== old;
    }, was ?? '');
    return master();
  };

  /** A take on the Record screen from the fake microphone (a beep a second). */
  const record = async () => {
    await page.getByRole('tab', { name: 'Record' }).first().click();
    await page.waitForFunction(() => {
      const found = document.querySelector('.sb-record');
      return found && !found.disabled;
    });
    await button('Record').click();
    await page.waitForFunction(
      () => document.querySelector('.sb-status strong')?.textContent === 'Recording take 1'
    );
    await page.waitForTimeout(4000);
    await button('Stop recording').click();
    await page.waitForTimeout(800);
  };
  /**
   * The recording made since `before` was read: ids are random, so "the last one" in the store
   * may be another project's.
   */
  const recordingIds = () =>
    page.evaluate(async () => {
      const db = await new Promise((done) => {
        const opening = indexedDB.open('songboard-recordings');
        opening.onsuccess = (e) => done(e.target.result);
      });
      if (!db.objectStoreNames.contains('recordings')) return [];
      return new Promise((done) => {
        db.transaction('recordings').objectStore('recordings').getAllKeys().onsuccess = (e) =>
          done(e.target.result);
      });
    });
  const recording = (before) =>
    page.evaluate(async (old) => {
      const db = await new Promise((done) => {
        indexedDB.open('songboard-recordings').onsuccess = (e) => done(e.target.result);
      });
      const all = (store) =>
        new Promise((done) => {
          db.transaction(store).objectStore(store).getAll().onsuccess = (e) =>
            done(e.target.result);
        });
      const [infos, chunks] = [await all('recordings'), await all('chunks')];
      const made = infos.filter((r) => !old.includes(r.id));
      if (made.length !== 1) throw new Error(`${made.length} new recordings, not one.`);
      const [info] = made;
      const data = chunks
        .filter((c) => c.rec === info.id)
        .sort((a, b) => a.i - b.i)
        .flatMap((c) => Array.from(c.data));
      return { id: info.id, rate: info.rate, data };
    }, before);
  const seconds = (take) => (take.data.length / take.rate).toFixed(2);
  /** Turns off every effect of a track in Mix. */
  const effectsOff = async (name) => {
    await page.getByRole('tab', { name: 'Mix' }).first().click();
    await page.locator('.sb-strip-name', { hasText: name }).click();
    const on = page.locator('.sb-effect-head .sb-fx[aria-checked="true"]');
    for (let left = await on.count(); left > 0; left -= 1) await on.first().click();
    await page.waitForTimeout(300);
  };
  const exportFile = async () => {
    await button('Finish').click();
    await page.waitForSelector('.sb-loudbar');
    const download = page.waitForEvent('download', { timeout: 120000 });
    await button('Export').click();
    const file = readWav(new Uint8Array(readFileSync(await (await download).path())));
    await page.waitForSelector('.sb-done');
    await button('Back to Mix').click();
    await page.waitForSelector('.sb-strips');
    return file;
  };
  /** How alike the file and the recording are (1 = the same shape), at the best small shift. */
  const alike = (file, take) => {
    const data = resample(Float32Array.from(take.data), take.rate, file.rate);
    const n = Math.min(data.length, file.l.length) - 4800;
    let best = 0;
    for (let lag = -2400; lag <= 2400; lag += 1) {
      let ab = 0;
      let aa = 0;
      let bb = 0;
      for (let i = 2400; i < n; i += 1) {
        const a = data[i + lag];
        const b = file.l[i];
        ab += a * b;
        aa += a * a;
        bb += b * b;
      }
      best = Math.max(best, ab / Math.sqrt(aa * bb || 1));
    }
    return best;
  };

  await page.goto(base, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: /Make a beat/ }).click();
  await page.waitForSelector('.sb-steps');
  await page.getByRole('tab', { name: 'Mix' }).click();
  const first = await loudness();
  const strips = await page.locator('.sb-strip-name').allTextContents();
  check(strips.length === 4, 'Make’s tracks are the strips', strips.join(' | '));
  check(page.url().endsWith('/studio/next/mix'), 'at /studio/next/mix');
  await shot('app_mix');

  await button('Play').click();
  await page.waitForTimeout(2500);
  const meter = Number(
    await page.getByRole('meter', { name: 'Loudness, Beat' }).getAttribute('aria-valuenow')
  );
  const at = await page.locator('.sb-position strong').textContent();
  check(at !== '1.1', 'Make’s pattern plays in Mix', `bar ${at}, beat meter ${meter}`);
  await page.waitForTimeout(5000);
  check((await button('Pause').count()) === 1, 'and loops');
  await button('Pause').click();

  const level = page.getByRole('slider', { name: 'Level, Beat' });
  await level.focus();
  for (let i = 0; i < 12; i += 1) await page.keyboard.press('ArrowDown');
  const lower = await loudness(first);
  check(
    (await level.getAttribute('aria-valuenow')) === '-6',
    'a level moves',
    `${first} to ${lower}`
  );
  await button('Add an effect to Beat').click();
  await page.getByRole('menuitem', { name: 'Reverb' }).click();
  check((await page.locator('.sb-effect').count()) === 1, 'an effect is added');

  await page.reload({ waitUntil: 'networkidle' });
  await loudness();
  check(
    (await level.getAttribute('aria-valuenow')) === '-6' &&
      (await page.locator('.sb-effect').count()) === 1,
    'a reload keeps the mix'
  );
  await button('Undo').click();
  check((await page.locator('.sb-effect').count()) === 0, 'Undo takes the effect back');
  await button('Undo').click();
  check((await level.getAttribute('aria-valuenow')) === '0', 'and then the level, as one step');
  await button('Redo').click();

  await page.getByRole('tab', { name: 'Make' }).click();
  await page.waitForSelector('.sb-steps');
  await page.getByRole('tab', { name: 'Mix' }).click();
  await loudness();
  check((await level.getAttribute('aria-valuenow')) === '-6', 'the mix survives a visit to Make');

  await button('Tempo up').click();
  await loudness();
  check(
    (await page.locator('.sb-tempo strong').textContent()) === '93',
    'the header’s tempo works in Mix'
  );

  await button('Mix help').click();
  await page.waitForSelector('.sb-heard');
  const heard = await page.locator('.sb-heard p').textContent();
  check(/drums/.test(heard), 'Mix help listens to the project', heard);
  await button('Undo all').click();

  await button('Finish').click();
  await page.waitForSelector('.sb-loudbar');
  check(page.url().endsWith('/studio/next/mix/finish'), 'Finish at /studio/next/mix/finish');
  await shot('app_finish');
  const download = page.waitForEvent('download', { timeout: 120000 });
  await button('Export').click();
  const file = readWav(new Uint8Array(readFileSync(await (await download).path())));
  await page.waitForSelector('.sb-done');
  const poster = await page.locator('.sb-done .sb-poster strong').textContent();
  check(
    poster === '−14.0' && file.bits === 24,
    'Export downloads the song',
    `${(file.l.length / file.rate).toFixed(2)} s, ${file.bits} bit, page says ${poster} LUFS`
  );
  await shot('app_done');
  await checkFormats({ page, button, check, say, shot });
  await button('Back to Mix').click();
  await page.waitForSelector('.sb-strips');
  check(page.url().endsWith('/studio/next/mix'), 'Back to Mix');

  // The other places, and back.
  await page.getByRole('tab', { name: 'Arrange' }).first().click();
  await page.waitForSelector('.tl-head, canvas');
  check(page.url().endsWith('/studio/next/arrange'), 'Arrange opens from Mix');
  await page.getByRole('tab', { name: 'Record' }).first().click();
  await page.locator('.sb-record-place').waitFor();
  check(true, 'Record opens');
  await page.getByRole('tab', { name: 'Mix' }).first().click();
  await loudness();
  check((await level.getAttribute('aria-valuenow')) === '-6', 'and Mix is as it was');

  // A take over the beat.
  let before = await recordingIds();
  await record();
  const sung = await recording(before);
  await page.getByRole('tab', { name: 'Mix' }).first().click();
  await loudness();
  const withVoice = await page.locator('.sb-strip-name').allTextContents();
  check(withVoice.length === 5, 'the take is a strip', withVoice.join(' | '));
  await shot('app_mix_voice');
  const whole = await exportFile();
  await page.getByRole('switch', { name: 'Solo Voice' }).click();
  // A new voice take wears Clean vocal with Auto Pitch, so the file is not the raw take; with every
  // effect off it is.
  const dressed = await exportFile();
  await effectsOff('Voice');
  const alone = await exportFile();
  const match = alike(alone, sung);
  check(alike(dressed, sung) < match, 'a new take is exported with its sound on');
  check(
    match > 0.9 && alike(whole, sung) < match,
    'the recorded take is in the exported file',
    `voice alone matches the ${seconds(sung)} s recording ${match.toFixed(3)}, ${(alone.l.length / alone.rate).toFixed(2)} s`
  );
  await page.getByRole('switch', { name: 'Solo Voice' }).click();
  await page.getByRole('switch', { name: 'Mute Voice' }).click();
  const without = await exportFile();
  check(
    without.l.some((v, i) => Math.abs(v - whole.l[i]) > 1e-3),
    'muting the voice takes it out of the file'
  );

  // "Sing or play": a project with no beat has nothing of Make's to mix.
  await page.goto(base, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: /Sing or play/ }).click();
  await page.locator('.sb-record-place').waitFor();
  await page.getByRole('tab', { name: 'Mix' }).first().click();
  await page.waitForSelector('.sb-strips');
  const bare = await page.locator('.sb-strip-name').allTextContents();
  check(bare.length === 1, 'a project with no beat has only the master', bare.join(' | '));
  before = await recordingIds();
  await record();
  const solo = await recording(before);
  await page.getByRole('tab', { name: 'Mix' }).first().click();
  await loudness();
  const voiceOnly = await page.locator('.sb-strip-name').allTextContents();
  await effectsOff('Voice');
  const only = await exportFile();
  const same = alike(only, solo);
  check(
    voiceOnly.length === 2 && same > 0.9,
    'a sung song with no beat exports its voice',
    `${voiceOnly.join(' | ')}; matches the ${seconds(solo)} s recording ${same.toFixed(3)}`
  );

  // The voice tools on that take.
  await page.getByRole('switch', { name: 'Solo Voice' }).count();
  await page.locator('.sb-strip-name', { hasText: 'Voice' }).click();
  await page.locator('.sb-side .sb-choice').first().click();
  await shot('app_mix_sounds');
  await page.getByText('Clean vocal', { exact: true }).click();
  const chain = await page.locator('.sb-effect .sb-switch, .sb-effect [role="switch"]').count();
  const names = await page.locator('.sb-effect').allTextContents();
  check(
    names.length === 5 && /Auto Pitch/.test(names[1]),
    'Sound: Clean vocal puts its five effects on the voice',
    `${names.length} effects, ${chain} switches`
  );
  // Auto Pitch was turned off above, and choosing a sound leaves that as the singer set it.
  const pitch = page.locator('.sb-effect-head .sb-fx', { hasText: 'Auto Pitch' });
  check(
    (await pitch.getAttribute('aria-checked')) === 'false',
    'Auto Pitch stays off as it was set'
  );
  await pitch.click();
  await loudness();
  await shot('app_mix_autopitch');
  const tuned = await exportFile();
  check(
    tuned.l.length >= only.l.length && tuned.l.some((v, i) => Math.abs(v - only.l[i]) > 1e-3),
    'and they reach the exported file'
  );
  await page
    .getByRole('slider', { name: /Amount.*Auto Pitch|Auto Pitch/ })
    .first()
    .focus();
  await page.keyboard.press('Home');
  await page.reload({ waitUntil: 'networkidle' });
  await loudness();
  await page.locator('.sb-strip-name', { hasText: 'Voice' }).click();
  check(
    (await page.locator('.sb-side .sb-choice').first().textContent()).includes('Clean vocal'),
    'a reload keeps the sound'
  );
  await button('Play').click();
  await page.waitForTimeout(2000);
  check(
    (await page.locator('.sb-position strong').textContent()) !== '1.1',
    'the voice with Auto Pitch plays'
  );
  await button('Pause').click();

  await page.setViewportSize({ width: 1024, height: 640 });
  await shot('app_mix_voice_1024');
  await page.setViewportSize({ width: 390, height: 844 });
  const wide = await page.evaluate(() => document.documentElement.scrollWidth);
  check(wide <= 390, 'no sideways overflow at 390', `${wide} px`);
  check(problems.length === 0, 'no page errors', problems.slice(0, 3).join(' | '));
} finally {
  say(`${results.filter(Boolean).length} of ${results.length} passed`);
  await browser?.close();
  server.kill();
}
process.exitCode = results.every(Boolean) ? 0 : 1;
