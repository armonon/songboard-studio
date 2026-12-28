/* global document -- functions passed to the page run there */
// "Load your own amp" in Mix's Amp card, in the installed Chrome: a picture of each state at
// 1440 and 1024 wide, for the owner to look at (there is no approved picture of it yet), and
// the design checks of the reference pictures run on each.
//   node src/studio-next/guitar/tools/ownAmp.mjs <out-folder> [model.nam]
// With no model file a tiny network with made-up weights is written to a temporary file; a
// model file given by path is test input and is not in the repository.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { chromium } from 'playwright';
import { chromePath } from '../../mock/tools/browser.mjs';
import { inspectPage } from '../../mock/tools/checks.mjs';
import { barWords, wordPatterns } from '../../mock/words.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const out = path.resolve(process.argv[2] ?? 'own-amp-pictures');
mkdirSync(out, { recursive: true });
const say = (line) => process.stdout.write(`${line}\n`);

const scratch = mkdtempSync(path.join(tmpdir(), 'own-amp-'));
let seed = 5;
const next = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296 - 0.5) / 2;
const tiny = {
  version: '0.5.4',
  architecture: 'LSTM',
  config: { input_size: 1, hidden_size: 3, num_layers: 1 },
  sample_rate: 48000,
  metadata: { loudness: -17.5 },
  weights: Array.from({ length: 70 }, next),
};
const good = process.argv[3]
  ? path.resolve(process.argv[3])
  : path.join(scratch, 'Tweed combo.nam');
if (!process.argv[3]) writeFileSync(good, JSON.stringify(tiny));
const bad = path.join(scratch, 'Cut short.nam');
writeFileSync(bad, JSON.stringify({ ...tiny, weights: tiny.weights.slice(0, 40) }));
const other = path.join(scratch, 'Old rate.nam');
writeFileSync(
  other,
  JSON.stringify({ ...tiny, sample_rate: 44100, weights: tiny.weights.map((w) => -w) })
);

const server = await createServer({
  configFile: false,
  root,
  plugins: [react()],
  logLevel: 'error',
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
  worker: { format: 'es' },
  optimizeDeps: { entries: ['src/studio-next/mix/index.html'] },
});
await server.listen();
const url = `http://127.0.0.1:${server.httpServer.address().port}/src/studio-next/mix/index.html`;
const browser = await chromium.launch({
  headless: true,
  executablePath: chromePath() || undefined,
  args: [
    '--mute-audio',
    '--autoplay-policy=no-user-gesture-required',
    '--font-render-hinting=none',
    '--disable-lcd-text',
  ],
});
const warm = await browser.newPage();
await warm.goto(url, { waitUntil: 'networkidle' });
await warm.waitForTimeout(3000);
await warm.close();

const button = (page, name) => page.getByRole('button', { name, exact: true });
const patternSources = wordPatterns().map((p) => p.source);
let failed = 0;

for (const [width, height] of [
  [1440, 900],
  [1024, 640],
]) {
  const context = await browser.newContext({
    viewport: { width, height },
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  page.setDefaultTimeout(60000);
  const problems = [];
  page.on('pageerror', (e) => problems.push(String(e)));
  page.on(
    'console',
    (m) => m.type() === 'error' && !/404/.test(m.text()) && problems.push(m.text())
  );
  await page.goto(url, { waitUntil: 'networkidle' });
  await page.waitForSelector('.sb');
  await page.evaluate(() => document.fonts.ready);
  await page.waitForFunction(() => /\d LUFS/.test(document.body.textContent));

  const shot = async (state) => {
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(out, `${state}_${width}x${height}.png`) });
    const amp = page.locator('.sb-effect', { has: page.getByRole('switch', { name: /Amp/ }) });
    await amp.first().screenshot({ path: path.join(out, `${state}_${width}x${height}_card.png`) });
    const { failures } = await page.evaluate(inspectPage, {
      phone: false,
      patternSources,
      said: barWords(),
    });
    for (const f of failures) say(`  ${state} ${width}: ${f.check}: ${f.what}`);
    say(`${state} ${width}x${height}: ${failures.length} design-check findings`);
  };
  const load = (file) => page.locator('.sb-effect input[type=file]').setInputFiles(file);

  await page.getByRole('button', { name: /^Nylon guitar,/ }).click();
  await button(page, 'Add an effect to Nylon guitar').click();
  await page.getByRole('menuitem', { name: /^Amp/ }).first().click();
  await button(page, 'Load your own amp').waitFor();
  await shot('1_built_in');

  await load(good);
  await button(page, 'Built-in amp').waitFor();
  await shot('2_own_amp');

  // While the song plays: the first own amp waits for the next Play, and the card says so.
  await button(page, 'Built-in amp').click();
  await button(page, 'Play').click();
  await page.waitForTimeout(1500);
  await load(good);
  await button(page, 'Built-in amp').waitFor();
  const told = await page
    .getByText('You will hear it from the next time you press Play.')
    .waitFor({ timeout: 5000 })
    .then(
      () => true,
      () => false
    );
  say(
    `${width}: while playing, the card says the amp comes at the next Play: ${told ? 'yes' : 'NO'}`
  );
  if (!told) failed += 1;
  await shot('3_own_amp_while_playing');
  await page.keyboard.press('Space');
  await page.waitForTimeout(800);

  await load(other);
  await page.getByText(/^Made for 44.1 kHz/).waitFor();
  await shot('4_made_for_another_rate');

  await button(page, 'Built-in amp').click();
  await load(bad);
  await page.getByRole('alert').waitFor();
  say(`${width}: a damaged file: "${await page.getByRole('alert').textContent()}"`);
  await shot('5_file_refused');

  for (const problem of problems) say(`  ${width}: page problem: ${problem}`);
  failed += problems.length;
  await context.close();
}
await browser.close();
await server.close();
rmSync(scratch, { recursive: true, force: true });
say(failed ? `FAIL: ${failed}` : `Pictures are in ${out}`);
process.exit(failed ? 1 : 0);
