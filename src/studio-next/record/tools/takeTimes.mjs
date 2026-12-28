/* global console, window, document, indexedDB, setTimeout, fetch, localStorage, AudioContext, IDBObjectStore, MutationObserver -- some of it runs in the page */
/* eslint-disable no-console */
// Is a take ever short? Records many times through the loopback, with a one-bar count-in and
// only the click, and logs on the audio context's clock: the press of Record, when the screen
// first says "Recording", the first stored frame, and the press of Stop. A take is whole when
// it lasts from the count-in's end to the stop and has the click of its first beat. Build
// first (vite.config.studio.js), then:
//   node src/studio-next/record/tools/takeTimes.mjs [takes of each recorder] [engine|web]
import { spawn } from 'node:child_process';
import os from 'node:os';
import process from 'node:process';
import { chromium } from 'playwright';
import { chromePath, repoRoot } from '../../mock/tools/browser.mjs';
import { loopBack } from './loopback.mjs';

const TAKES = Number(process.argv[2] || 20);
const WHICH = process.argv[3] ? [process.argv[3]] : ['engine', 'web'];
const PORT = Number(process.env.STUDIO_PORT) || 4413 + (Number(process.env.STUDIO_PORT_SHIFT) || 0);
const COUNT_IN = (4 * 60) / 92; // one bar at the project's tempo, in seconds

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
const browser = await chromium.launch({
  executablePath: chromePath(),
  args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'],
});
console.log(
  `${os.cpus()[0].model}, Chrome ${browser.version()}, load ${os.loadavg().map((n) => n.toFixed(1))}`
);

/** In the page, before the app: what happens when, on the audio context's clock. */
function watch(sound) {
  if (sound === 'web') localStorage.setItem('songboard.sound', 'web');
  const log = (window.__log = []);
  const held = { context: null };
  window.AudioContext = class extends AudioContext {
    constructor(...args) {
      super(...args);
      held.context = this;
    }
  };
  const note = (what, more) =>
    held.context && log.push({ what, at: held.context.currentTime, ...more });
  window.addEventListener(
    'click',
    (event) => {
      const name = event.target.closest('button')?.textContent || '';
      const record = event.target.closest('.sb-record, button');
      if (record) note('press', { name: record.getAttribute('aria-label') || name });
    },
    true
  );
  const put = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function (value, ...rest) {
    if (this.name === 'chunks')
      note('chunk', { index: value.i, seconds: value.data.length / held.context.sampleRate });
    return put.call(this, value, ...rest);
  };
  let said = '';
  new MutationObserver(() => {
    const now = document.querySelector('.sb-status strong')?.textContent || '';
    if (now !== said) note('status', { text: now });
    said = now;
  }).observe(document, { subtree: true, childList: true, characterData: true });
}

let failed = 0;
try {
  for (const sound of WHICH) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.grantPermissions(['microphone']);
    await context.addInitScript(loopBack, 0.0213);
    await context.addInitScript(watch, sound);
    const page = await context.newPage();
    const button = (name) => page.getByRole('button', { name, exact: true });
    const ready = () =>
      page.waitForFunction(() => {
        const record = document.querySelector('.sb-record');
        return record && !record.disabled;
      });
    await page.goto(base, { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: /Sing or play/ }).click();
    await ready();
    await page.getByRole('switch', { name: 'Click', exact: true }).click();
    const playing = await page.evaluate(() => document.documentElement.dataset.sound || 'web');
    if (playing !== sound) throw new Error(`wanted ${sound}, ${playing} is playing`);

    let early = 0;
    let short = 0;
    const errors = [];
    for (let n = 1; n <= TAKES; n += 1) {
      await button('Back to the start').click();
      await page.evaluate(() => (window.__log.length = 0));
      await button('Record').click();
      await page.waitForFunction(
        () => document.querySelector('.sb-status strong')?.textContent.startsWith('Recording take'),
        null,
        { timeout: 30000 }
      );
      // As a script (or a singer who trusts the screen) would: so long after it says so.
      await page.waitForTimeout(4000);
      await button('Stop recording').click();
      await ready();
      await page.waitForTimeout(300);
      const got = await page.evaluate(async () => {
        const open = (name) =>
          new Promise((done) => {
            indexedDB.open(name).onsuccess = (e) => done(e.target.result);
          });
        const all = (db, store) =>
          new Promise((done) => {
            db.transaction(store).objectStore(store).getAll().onsuccess = (e) =>
              done(e.target.result);
          });
        const projects = await all(await open('songboard-projects'), 'projects');
        const db = await open('songboard-recordings');
        const take = projects[0].doc.record.tracks[0].takes.at(-1);
        const recording = (await all(db, 'recordings')).find((r) => r.id === take.audio);
        const data = (await all(db, 'chunks'))
          .filter((c) => c.rec === take.audio)
          .sort((a, b) => a.i - b.i)
          .flatMap((c) => Array.from(c.data));
        const clicks = [];
        for (let i = 0, quiet = Infinity; i < data.length; i += 1) {
          if (Math.abs(data[i]) > 0.02) {
            if (quiet > recording.rate / 4) clicks.push(i / recording.rate);
            quiet = 0;
          } else quiet += 1;
        }
        return { seconds: data.length / recording.rate, clicks, log: window.__log };
      });
      const presses = got.log.filter((e) => e.what === 'press');
      const pressed = presses[0].at;
      const stopped = presses.at(-1).at;
      const said = got.log.find((e) => e.what === 'status' && e.text.startsWith('Recording'));
      const chunk = got.log.find((e) => e.what === 'chunk' && e.index === 0);
      const end = pressed + COUNT_IN;
      const wanted = stopped - end;
      const error = got.seconds - wanted;
      const gaps = got.clicks.slice(1).map((t, i) => t - got.clicks[i]);
      const whole =
        Math.abs(error) < 0.25 &&
        got.clicks[0] < 0.3 &&
        gaps.every((g) => Math.abs(g - 60 / 92) < 0.02);
      if (said.at < end - 0.2) early += 1;
      if (!whole) short += 1;
      errors.push(error);
      if (!whole || said.at < end - 0.2 || n <= 2)
        console.log(
          `  ${sound} ${n}: says Recording ${(said.at - pressed).toFixed(2)} s after the press (count-in ${COUNT_IN.toFixed(2)}); ` +
            `first stored frame ${chunk ? (chunk.at - chunk.seconds - end).toFixed(2) : '?'} s after the count-in; ` +
            `stop ${(stopped - end).toFixed(2)} s after it; take ${got.seconds.toFixed(2)} s; ` +
            `first click ${got.clicks[0]?.toFixed(3)} s in, ${got.clicks.length} clicks${whole ? '' : '  NOT WHOLE'}`
        );
    }
    const line = `${sound}: ${TAKES} takes, ${short} not whole, ${early} where the screen said Recording during the count-in; take length less (stop - count-in end) ${Math.min(...errors).toFixed(3)} to ${Math.max(...errors).toFixed(3)} s`;
    console.log(line);
    failed += short + early;
    await context.close();
  }
} finally {
  await browser.close();
  server.kill();
}
console.log(`load ${os.loadavg().map((n) => n.toFixed(1))}`);
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exitCode = failed ? 1 : 0;
