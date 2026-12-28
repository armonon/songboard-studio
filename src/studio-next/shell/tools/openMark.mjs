/* global console, navigator, setTimeout, fetch -- some of it runs in the page */
/* eslint-disable no-console */
// The mark on an open project, in the studio build in Chrome: two tabs, one crashed; its mark
// must go without anyone taking it off. Build first:
//   npx vite build --config vite.config.studio.js
//   node src/studio-next/shell/tools/openMark.mjs
import { spawn } from 'node:child_process';
import process from 'node:process';
import { chromium } from 'playwright';
import { chromePath, repoRoot } from '../../mock/tools/browser.mjs';

let failed = 0;
const check = (ok, what, detail = '') => {
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${what}${detail ? `: ${detail}` : ''}`);
};
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const port = Number(process.env.STUDIO_PORT) || 4544 + (Number(process.env.STUDIO_PORT_SHIFT) || 0);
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
  await pause(100);
}
const browser = await chromium.launch({
  executablePath: chromePath(),
  args: ['--mute-audio'],
});
try {
  const context = await browser.newContext();
  /** How many tabs hold a project open. */
  const marks = (page) =>
    page.evaluate(async () =>
      (await navigator.locks.query()).held
        .filter((l) => l.name.startsWith('songboard-open-'))
        .map((l) => l.name)
    );
  const tab = async () => {
    const page = await context.newPage();
    await page.goto(base, { waitUntil: 'networkidle' });
    return page;
  };
  const first = await tab();
  await first.getByRole('button', { name: /Make a beat/ }).click();
  await pause(1000);
  check((await marks(first)).length === 1, 'the open project is marked');
  const second = await context.newPage();
  await second.goto(`${base}/make`, { waitUntil: 'networkidle' });
  await pause(1000);
  const both = await marks(second);
  check(both.length === 2 && both[0] === both[1], 'two tabs, one project, two marks', `${both}`);
  const session = await context.newCDPSession(first);
  // A crash answers nothing, so it is not waited for.
  session.send('Page.crash').catch(() => {});
  await pause(3000);
  const after = await marks(second);
  check(after.length === 1, 'the crashed tab’s mark has gone by itself', `${after.length} left`);
} finally {
  await browser.close();
  server.kill();
}
console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exitCode = failed ? 1 : 0;
