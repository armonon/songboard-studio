/* global document, window, Event, requestAnimationFrame -- the functions passed to the page run there */
// Serves Make's bench page with Vite and opens it in the installed Chrome (as the design
// lock's tools/browser.mjs does for the mock).
import { rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { clearTimeout, setTimeout } from 'node:timers';
import { chromePath, repoRoot } from '../../mock/tools/browser.mjs';

export { chromePath, repoRoot };
export const SIZES = [
  { width: 1440, height: 900 },
  { width: 1024, height: 640 },
];

/** Waits for `promise`, but no longer than `ms`; then `else_` is done instead. */
async function within(ms, promise, else_) {
  let timer;
  const late = new Promise((resolve) => (timer = setTimeout(() => resolve('late'), ms)));
  const first = await Promise.race([promise.catch(() => 'late'), late]);
  clearTimeout(timer);
  if (first === 'late') await else_?.();
}

export async function openMake({ args = [], bench = 'make' } = {}) {
  const { createServer } = await import('vite');
  const { default: react } = await import('@vitejs/plugin-react');
  const { chromium } = await import('playwright');
  // Each bench has its own port (4500 to 4549 are this stream's) and its own Vite cache: two
  // servers writing one cache at once can hand the page a half-written dependency.
  const cacheDir = path.join(os.tmpdir(), `songboard-vite-${bench}-${process.pid}`);
  const server = await createServer({
    configFile: false,
    cacheDir,
    root: repoRoot,
    publicDir: path.join(repoRoot, 'public'),
    plugins: [react()],
    logLevel: 'error',
    appType: 'mpa',
    server: {
      host: '127.0.0.1',
      port: { make: 4500, shell: 4510, record: 4520 }[bench] ?? 4500,
      hmr: false,
      watch: null,
      fs: { allow: [repoRoot] },
    },
    optimizeDeps: {
      entries: [],
      noDiscovery: true,
      include: ['react', 'react-dom/client', 'react/jsx-dev-runtime', 'react/jsx-runtime'],
    },
  });
  await server.listen();
  const { port } = server.httpServer.address();
  // Launched as a server so that its process is ours to end if closing it hangs.
  const launched = await chromium.launchServer({
    headless: true,
    executablePath: chromePath() || undefined,
    args: ['--mute-audio', '--font-render-hinting=none', '--disable-lcd-text', ...args],
  });
  const browser = await chromium.connect(launched.wsEndpoint());
  const url = `http://127.0.0.1:${port}/src/studio-next/${bench}/bench.html`;
  return {
    browser,
    async show(query, size, options = {}) {
      const context = await browser.newContext({
        viewport: size,
        deviceScaleFactor: 1,
        reducedMotion: 'reduce',
        ...options,
      });
      const page = await context.newPage();
      const problems = [];
      page.on('pageerror', (error) => problems.push(String(error)));
      page.on('console', (message) => {
        if (message.type() === 'error') problems.push(message.text());
      });
      await page.goto(`${url}${query}`, { waitUntil: 'networkidle' });
      await page.waitForSelector('.sb');
      await page.evaluate(async () => {
        await Promise.all([
          document.fonts.load('800 16px Sora'),
          document.fonts.load('400 14px Inter'),
          document.fonts.load('700 14px Inter'),
        ]);
        await document.fonts.ready;
        window.dispatchEvent(new Event('resize'));
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      });
      return { page, problems, close: () => context.close() };
    },
    async close() {
      // On a loaded machine either close can take longer than a test hook allows.
      await within(10000, launched.close(), () => launched.kill());
      await within(5000, server.close());
      await rm(cacheDir, { recursive: true, force: true });
    },
  };
}
