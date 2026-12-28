/* global console, navigator, caches, URL -- some of it runs in the page */
/* eslint-disable no-console */
// The built studio in Chrome, on a server of this Mac only: a normal first visit, with its
// offline worker installed, neither downloads nor saves the files with the amp models.
//   npx vite build --config vite.config.studio.js && node src/studio-next/engine/tools/chrome-precache.mjs
import path from 'node:path';
import process from 'node:process';
import { chromium } from 'playwright';
import { preview } from 'vite';
import { chromePath, repoRoot } from '../../mock/tools/browser.mjs';

const server = await preview({
  configFile: path.join(repoRoot, 'vite.config.studio.js'),
  preview: { host: '127.0.0.1', port: 4472 },
  logLevel: 'error',
});
const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
const browser = await chromium.launch({ executablePath: chromePath(), args: ['--mute-audio'] });
const context = await browser.newContext();
const page = await context.newPage();
const asked = [];
context.on('request', (r) => asked.push(new URL(r.url()).pathname));
await page.goto(`${origin}/studio/next`, { waitUntil: 'networkidle' });
const saved = await page.evaluate(async () => {
  await navigator.serviceWorker.ready;
  const out = [];
  for (const name of await caches.keys())
    for (const request of await (await caches.open(name)).keys())
      out.push(new URL(request.url).pathname);
  return out;
});
await browser.close();
await server.close();

const models = (list) => list.filter((p) => /-models[^/]*\.wasm$/.test(p));
const engines = saved.filter((p) => /sattari-(engine|fx)[^/]*\.wasm$/.test(p));
console.log(`saved for offline: ${saved.length} files; effects and engine: ${engines.join(' ')}`);
console.log(`amp-model files saved: ${models(saved).length}, asked for: ${models(asked).length}`);
const ok = engines.length >= 2 && !models(saved).length && !models(asked).length;
console.log(ok ? 'all passed' : 'FAIL');
process.exit(ok ? 0 : 1);
