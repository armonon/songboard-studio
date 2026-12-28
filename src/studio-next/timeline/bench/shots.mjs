/* global console, process, document, window -- a command-line tool; some functions run in the page */
/* eslint-disable no-console */
// Pictures of the timeline at the reference sizes, beside the approved ones.
//   node src/studio-next/timeline/bench/shots.mjs <out-dir>
import fs from 'node:fs';
import path from 'node:path';
import { start } from './serve.mjs';
import { inspectPage } from '../../mock/tools/checks.mjs';
import { barWords, wordPatterns } from '../../mock/words.js';

const out = process.argv[2] ?? '.local-data/timeline-shots';
fs.mkdirSync(out, { recursive: true });
const bench = await start();
const SIZES = [
  [1440, 900],
  [1024, 640],
];
let failed = false;
for (const scene of ['reference', 'takes', 'long', 'arrange', 'reference&record=1']) {
  for (const [width, height] of SIZES) {
    const page = await bench.browser.newPage({ viewport: { width, height } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await page.goto(`${bench.url}?scene=${scene}`);
    await page.waitForSelector('.sbt-canvas');
    await page.evaluate(() => document.fonts.ready);
    await page.waitForFunction(
      () => window.bench?.api.current?.stats().peaks?.waiting === 0,
      null,
      {
        timeout: 180000,
      }
    );
    await page.waitForTimeout(300);
    const name = `${scene.replace('&', '_')}_${width}x${height}`;
    await page.screenshot({ path: path.join(out, `${name}.png`) });
    // The mirror is for the keyboard and a screen reader, and is meant to be
    // unseen; the visual checks are run without it.
    await page.addStyleTag({ content: '.sbt-mirror { display: none }' });
    const checked = await page.evaluate(inspectPage, {
      phone: false,
      patternSources: wordPatterns().map((p) => p.source),
      said: barWords(),
    });
    console.log(name, 'errors', errors.length, 'checks failed', checked.failures.length);
    const kinds = {};
    for (const f of checked.failures) kinds[f.check] = (kinds[f.check] ?? 0) + 1;
    console.log('  ', JSON.stringify(kinds));
    for (const e of errors.slice(0, 5)) console.log('  error', e);
    for (const f of checked.failures.slice(0, 20)) console.log('  ', f.check, f.what);
    failed ||= errors.length > 0;
    await page.close();
  }
}
await bench.close();
process.exit(failed ? 1 : 0);
