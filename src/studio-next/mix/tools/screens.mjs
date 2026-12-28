/* global document -- functions passed to the page run there */
// The real Mix and Finish screens in the installed Chrome: a picture of each state the
// reference draws, the mock's own design checks on it at three sizes, and one real export.
//   node src/studio-next/mix/tools/screens.mjs [out-folder]
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { chromium } from 'playwright';
import { chromePath, referenceDir } from '../../mock/tools/browser.mjs';
import { focusedNow, inspectPage, reachable } from '../../mock/tools/checks.mjs';
import { barWords, wordPatterns } from '../../mock/words.js';
import { readWav } from '../../export/wav.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const out = path.resolve(process.argv[2] ?? 'mix-screens');
mkdirSync(out, { recursive: true });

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
  args: ['--mute-audio', '--font-render-hinting=none', '--disable-lcd-text'],
});

const button = (page, name) => page.getByRole('button', { name, exact: true });
const finish = async (page) => {
  await button(page, 'Finish').click();
  await page.waitForSelector('.sb-loudbar');
};
const STATES = {
  mix_levels: async (page) => {
    await button(page, 'More for Tone').click();
  },
  mix_help: async (page) => {
    await button(page, 'Mix help').click();
    await page.waitForSelector('.sb-changes');
    await page.waitForTimeout(1500);
  },
  menu_effect: async (page) => {
    await button(page, 'Add an effect to Lead vocal').click();
    await page.getByRole('searchbox').fill('comp');
  },
  finish,
  finish_more: async (page) => {
    await finish(page);
    await page.getByRole('radio', { name: /^Stems/ }).click();
    await button(page, 'More for File type').click();
  },
  finish_exporting: async (page) => {
    await finish(page);
    await button(page, 'Export').click();
  },
  finish_done: async (page) => {
    await finish(page);
    const download = page.waitForEvent('download', { timeout: 180000 });
    await button(page, 'Export').click();
    const file = await (await download).path();
    await page.waitForSelector('.sb-done');
    return readWav(new Uint8Array(readFileSync(file)));
  },
};
const SIZES = [
  [1440, 900],
  [1024, 640],
  [390, 844],
];

const say = (line) => process.stdout.write(`${line}\n`);
const totals = {};
// Vite reloads a first visit while it prepares the packages: take that before measuring.
const warm = await browser.newPage();
await warm.goto(url, { waitUntil: 'networkidle' });
await warm.waitForTimeout(3000);
await warm.close();
const patternSources = wordPatterns().map((p) => p.source);
const only = process.env.STATES?.split(',');
for (const [state, open] of Object.entries(STATES)) {
  if (only && !only.includes(state)) continue;
  for (const [width, height] of SIZES) {
    const phone = width < 700;
    const context = await browser.newContext({
      viewport: { width, height },
      reducedMotion: 'reduce',
      acceptDownloads: true,
    });
    const page = await context.newPage();
    page.setDefaultTimeout(120000);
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
    try {
      const file = await open(page);
      if (file) {
        say(
          `  downloaded WAV: ${file.bits} bit, ${file.rate} Hz, ${(file.l.length / file.rate).toFixed(2)} s, tags ${JSON.stringify(file.tags)}`
        );
      }
      await page.waitForTimeout(700);
      await page.screenshot({ path: path.join(out, `${state}_${width}x${height}.png`) });
      if (!phone) {
        const { failures } = await page.evaluate(inspectPage, {
          phone,
          patternSources,
          said: barWords(),
        });
        const must = await page.evaluate(reachable);
        for (const f of failures) {
          totals[f.check] = (totals[f.check] ?? 0) + 1;
          say(`  ${state} ${width}: ${f.check}: ${f.what}`);
        }
        // Keyboard: every control is met by Tab (a menu moves by arrows), with a visible ring.
        // Start the keyboard from the top of the page.
        if (state !== 'menu_effect') await page.mouse.click(5, 5);
        const met = new Set();
        const groups = new Set();
        const rings = [];
        for (let i = 0; i < 400; i += 1) {
          await page.keyboard.press(state === 'menu_effect' ? 'ArrowDown' : 'Tab');
          const now = await page.evaluate(focusedNow);
          if (!now || met.has(now.id)) break;
          if (now.id === null) continue;
          met.add(now.id);
          const entry = must.find((m) => m.id === now.id);
          if (entry && entry.group >= 0) groups.add(entry.group);
          if (!now.ring) rings.push(now.what);
        }
        const missed = must.filter((m) => !met.has(m.id) && !groups.has(m.group));
        for (const m of missed) say(`  ${state} ${width}: keyboard: ${m.what}`);
        for (const r of rings) say(`  ${state} ${width}: focus ring: ${r}`);
        totals.keyboard = (totals.keyboard ?? 0) + missed.length;
        totals.ring = (totals.ring ?? 0) + rings.length;
      } else {
        const wide = await page.evaluate(() => document.documentElement.scrollWidth);
        say(`  ${state} 390: page is ${wide} px wide`);
      }
    } catch (error) {
      say(`  ${state} ${width}: FAILED ${String(error).split('\n')[0]}`);
      totals.failed = (totals.failed ?? 0) + 1;
      await page.screenshot({ path: path.join(out, `${state}_${width}x${height}_failed.png`) });
    }
    if (problems.length)
      say(`  ${state} ${width}: page errors: ${problems.slice(0, 3).join(' | ')}`);
    await context.close();
  }
}
say(`design checks: ${JSON.stringify(totals)}; reference: ${referenceDir}`);
await browser.close();
await server.close();
