/* global console, document, getComputedStyle, requestAnimationFrame -- the functions passed to the page run there */
/* eslint-disable no-console */
// Draws the live mixing pictures (brief E1) in the installed Chrome.
//
//   node src/studio-next/mock/tools/live-render.mjs [name-prefix ...]
//
// It also runs the design lock's own checks (tools/checks.mjs: overlap, contrast, target
// size, names, words, keyboard order, focus ring and the rest) on every picture, with the
// proposed words counted as known, and writes what it found to
// docs/web-daw/design/reference-live/checks.json. A failed check does not stop the pictures.
//
// They go to docs/web-daw/design/reference-live/, so the design lock's own
// render, which removes pictures it does not know, leaves them alone.
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { chromePath, repoRoot } from './browser.mjs';
import { focusedNow, inspectPage, reachable } from './checks.mjs';

const only = process.argv.slice(2);
const outDir = path.join(repoRoot, 'docs/web-daw/design/reference-live');
const { createServer } = await import('vite');
const { default: react } = await import('@vitejs/plugin-react');
const { chromium } = await import('playwright');
const server = await createServer({
  configFile: false,
  root: path.join(repoRoot, 'src/studio-next/mock'),
  publicDir: path.join(repoRoot, 'public'),
  plugins: [react()],
  logLevel: 'error',
  appType: 'mpa',
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null, fs: { allow: [repoRoot] } },
  optimizeDeps: {
    entries: [],
    noDiscovery: true,
    include: ['react', 'react-dom/client', 'react/jsx-dev-runtime', 'react/jsx-runtime'],
  },
});
await server.listen();
const { port } = server.httpServer.address();
const { LIVE_SCENES, LIVE_SIZES } = await server.ssrLoadModule('/live-scenes.jsx');
const { ALL } = await server.ssrLoadModule('/liveWords.js');
const { barWords } = await server.ssrLoadModule('/words.js');
const patternSources = Object.values(ALL).map((phrase) => {
  const body = phrase
    .split('{}')
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('.+?');
  return `^${body}$`;
});
const totals = { pictures: 0, controls: 0, texts: 0, tabStops: 0 };
const failedChecks = {};
const checkLines = [];
const browser = await chromium.launch({
  headless: true,
  executablePath: chromePath() || undefined,
  args: ['--mute-audio', '--font-render-hinting=none', '--disable-lcd-text'],
});
await mkdir(outDir, { recursive: true });
let count = 0;
const problems = [];
try {
  for (const scene of LIVE_SCENES) {
    if (only.length && !only.some((prefix) => scene.name.startsWith(prefix))) continue;
    for (const size of LIVE_SIZES) {
      const context = await browser.newContext({
        viewport: { width: size.width, height: size.height },
        deviceScaleFactor: 1,
        reducedMotion: 'reduce',
      });
      const page = await context.newPage();
      page.on('pageerror', (error) => problems.push(`${scene.name}: ${error}`));
      page.on('console', (message) => {
        if (message.type() === 'error') problems.push(`${scene.name}: ${message.text()}`);
      });
      await page.goto(`http://127.0.0.1:${port}/live.html?scene=${scene.name}`, {
        waitUntil: 'networkidle',
      });
      await page.waitForSelector('.sb');
      await page.evaluate(async () => {
        await Promise.all([
          document.fonts.load('800 16px Sora'),
          document.fonts.load('400 14px Inter'),
          document.fonts.load('700 14px Inter'),
        ]);
        await document.fonts.ready;
        while (document.documentElement.dataset.settled !== 'yes')
          await new Promise((done) => requestAnimationFrame(done));
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      });
      // What a picture must never have: something wider or taller than its box.
      const spills = await page.evaluate(() =>
        [...document.querySelectorAll('.lv-page *, .sb-bar *')]
          .filter(
            (el) =>
              el.scrollWidth > el.clientWidth + 1 &&
              getComputedStyle(el).overflow !== 'visible' &&
              !el.closest('svg') &&
              !el.closest('.sb-meter')
          )
          .map((el) => `${el.className}: ${el.textContent.slice(0, 40)}`)
      );
      for (const spill of spills) problems.push(`${scene.name} ${size.width}: cut off: ${spill}`);
      const file = path.join(outDir, `${scene.name}_${size.width}x${size.height}.png`);
      await writeFile(
        file,
        await page.screenshot({ type: 'png', animations: 'disabled', caret: 'hide' })
      );
      count++;
      // The design checks, as design-checks.test.js runs them.
      const { counts, failures } = await page.evaluate(inspectPage, {
        phone: false,
        patternSources,
        said: barWords(),
      });
      const must = await page.evaluate(reachable);
      const visited = new Set();
      const groups = new Set();
      for (let presses = 0; presses < 400; presses++) {
        await page.keyboard.press('Tab');
        const now = await page.evaluate(focusedNow);
        if (!now || (now.id !== null && visited.has(now.id))) break;
        if (now.id === null) continue;
        visited.add(now.id);
        const entry = must.find((item) => item.id === now.id);
        if (entry && entry.group >= 0) groups.add(entry.group);
        if (!now.ring) failures.push({ check: 'focus ring', what: now.what });
      }
      for (const item of must)
        if (!visited.has(item.id) && !groups.has(item.group))
          failures.push({ check: 'keyboard', what: item.what });
      totals.pictures++;
      totals.controls += counts.controls;
      totals.texts += counts.texts;
      totals.tabStops += visited.size;
      for (const failure of failures) {
        failedChecks[failure.check] = (failedChecks[failure.check] ?? 0) + 1;
        checkLines.push(
          `${scene.name}_${size.width}x${size.height}  ${failure.check}: ${failure.what}`
        );
      }
      await context.close();
    }
  }
} finally {
  await browser.close();
  await server.close();
}
console.log(`${count} pictures written to ${outDir}`);
if (!only.length)
  await writeFile(
    path.join(outDir, 'checks.json'),
    `${JSON.stringify({ ...totals, failed: failedChecks, failures: checkLines }, null, 2)}\n`
  );
console.log(
  `design checks: ${totals.pictures} pictures, ${totals.controls} controls, ${totals.texts} pieces of text, ${totals.tabStops} Tab stops; ${checkLines.length} failures`
);
for (const line of checkLines) console.log(`  ${line}`);
if (problems.length) {
  console.log(`${problems.length} problems:`);
  for (const line of problems) console.log(`  ${line}`);
  process.exit(1);
}
