/* global document, window, Event, requestAnimationFrame -- the functions passed to the page run there */
// Serves the mock screens with Vite and opens them in the installed Chrome.
// Nothing is downloaded: Playwright drives the browser named by
// CHROMIUM_EXECUTABLE, or Google Chrome where macOS keeps it.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import process from 'node:process';

const here = path.dirname(fileURLToPath(import.meta.url));
export const repoRoot = path.resolve(here, '../../../..');
export const referenceDir = path.join(repoRoot, 'docs/web-daw/design/reference');
const MAC_CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

export function chromePath() {
  const named = process.env.CHROMIUM_EXECUTABLE;
  if (named) return named;
  return existsSync(MAC_CHROME) ? MAC_CHROME : null;
}

export async function openMock() {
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
    server: {
      host: '127.0.0.1',
      port: 0,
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
  const browser = await chromium.launch({
    headless: true,
    executablePath: chromePath() || undefined,
    args: ['--mute-audio', '--font-render-hinting=none', '--disable-lcd-text'],
  });
  const base = `http://127.0.0.1:${port}/index.html`;
  return {
    browser,
    // A fresh page showing one scene at one size, fonts loaded, nothing moving.
    async show(scene, size) {
      const context = await browser.newContext({
        viewport: { width: size.width, height: size.height },
        deviceScaleFactor: 1,
        reducedMotion: 'reduce',
        hasTouch: size.width < 700 || size.height < 500,
      });
      const page = await context.newPage();
      const problems = [];
      page.on('pageerror', (error) => problems.push(String(error)));
      page.on('console', (message) => {
        if (message.type() === 'error') problems.push(message.text());
      });
      await page.goto(`${base}?scene=${scene}`, { waitUntil: 'networkidle' });
      await page.waitForSelector('.sb');
      await page.evaluate(async () => {
        await Promise.all([
          document.fonts.load('800 16px Sora'),
          document.fonts.load('400 14px Inter'),
          document.fonts.load('700 14px Inter'),
        ]);
        await document.fonts.ready;
        // The page marks where there is more to scroll to once the fonts are in.
        while (document.documentElement.dataset.settled !== 'yes')
          await new Promise((done) => requestAnimationFrame(done));
        // Every weight the screen uses must be in before anything is measured:
        // a late font moves a line break, and the picture with it.
        const frame = () => new Promise((done) => requestAnimationFrame(done));
        for (let calm = 0; calm < 3; ) {
          await frame();
          if (document.fonts.status === 'loaded') calm++;
          else {
            calm = 0;
            await document.fonts.ready;
          }
        }
        window.dispatchEvent(new Event('resize'));
        // Two frames, so the last paint (a scrim over the screen, a late tile) has landed.
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      });
      if (problems.length) throw new Error(`${scene}: ${problems.join('; ')}`);
      return { page, close: () => context.close() };
    },
    async close() {
      await browser.close();
      await server.close();
    },
  };
}

// Every picture to draw: each scene at the three sizes, and the marked ones on a phone's side.
export async function pictureList() {
  const server = await (
    await import('vite')
  ).createServer({
    configFile: false,
    root: repoRoot,
    logLevel: 'error',
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { entries: [], noDiscovery: true },
    appType: 'custom',
    plugins: [(await import('@vitejs/plugin-react')).default()],
  });
  try {
    const { SCENES, SIZES, LANDSCAPE } = await server.ssrLoadModule(
      '/src/studio-next/mock/scenes.jsx'
    );
    const list = [];
    for (const item of SCENES) {
      // A scene may name the sizes it is drawn at (a menu that only a phone has).
      for (const size of SIZES)
        if (!item.sizes || item.sizes.includes(size.name))
          list.push({ scene: item.name, node: item.node, size });
      if (item.landscape) list.push({ scene: item.name, node: item.node, size: LANDSCAPE });
    }
    return list;
  } finally {
    await server.close();
  }
}

export function pictureName({ scene, size }) {
  return `${scene}_${size.width}x${size.height}.png`;
}
