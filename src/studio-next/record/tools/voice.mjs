/* global console, document, indexedDB, setTimeout, fetch -- some of it runs in the page */
/* eslint-disable no-console */
// Sound on Record, in the studio build in Chrome with its fake microphone (muted): a take is
// recorded, exported as it comes (Clean vocal), then as Telephone; the two files differ and the
// stored take does not change. Build first:
//   npx vite build --config vite.config.studio.js
//   node src/studio-next/record/tools/voice.mjs <folder>
import { spawn } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
import os from 'node:os';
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

const port = Number(process.env.STUDIO_PORT) || 4542 + (Number(process.env.STUDIO_PORT_SHIFT) || 0);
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
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    acceptDownloads: true,
  });
  await context.grantPermissions(['microphone']);
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', (e) => problems.push(String(e)));
  const button = (name) => page.getByRole('button', { name, exact: true });
  const ready = () =>
    page.waitForFunction(() => {
      const record = document.querySelector('.sb-record');
      return record && !record.disabled;
    });
  /** Every stored piece of every recording, as one number. */
  const stored = () =>
    page.evaluate(async () => {
      const db = await new Promise((done) => {
        indexedDB.open('songboard-recordings').onsuccess = (e) => done(e.target.result);
      });
      const chunks = await new Promise((done) => {
        db.transaction('chunks').objectStore('chunks').getAll().onsuccess = (e) =>
          done(e.target.result);
      });
      let sum = 0;
      let count = 0;
      for (const c of chunks)
        for (const v of c.data) {
          sum = (sum * 31 + Math.round(v * 1e6)) % 2147483647;
          count += 1;
        }
      return `${count}:${sum}`;
    });
  const exported = async (name) => {
    await page.getByRole('tab', { name: 'Mix' }).click();
    await button('Finish').click();
    await page.waitForURL(`${base}/mix/finish`);
    const download = page.waitForEvent('download', { timeout: 120000 });
    await button('Export').click();
    const file = `${out}/${name}.wav`;
    await (await download).saveAs(file);
    return readFile(file);
  };

  await page.goto(base, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: /Sing or play/ }).click();
  await ready();
  await button('Record').click();
  await page.waitForTimeout(6000);
  await button('Stop recording').click();
  await ready();
  await page.waitForTimeout(1000);
  const dry = await stored();
  const clean = await exported('clean');

  await page.goto(`${base}/record`, { waitUntil: 'networkidle' });
  await ready();
  check(
    await page.getByRole('switch', { name: 'Auto Pitch' }).isChecked(),
    'a voice nobody has set has Auto Pitch on'
  );
  check(/Clean vocal/.test(await page.locator('.sb-soundbox').textContent()), 'and is Clean vocal');
  await page.locator('.sb-soundbox').click();
  await page.getByText('Telephone', { exact: true }).click();
  await page.waitForTimeout(800);
  const phone = await exported('telephone');

  let changed = 0;
  for (let i = 44; i < Math.min(clean.length, phone.length); i += 1)
    if (clean[i] !== phone[i]) changed += 1;
  check(
    changed > clean.length / 10,
    'the chosen sound is in the exported file',
    `${changed} of ${clean.length} bytes differ`
  );
  check((await stored()) === dry, 'the stored take is unchanged', dry);
  check(!problems.length, 'no errors on the page', problems.join('; '));
} finally {
  await browser.close();
  server.kill();
}
console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exitCode = failed ? 1 : 0;
