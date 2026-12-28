/* global console, process, fetch, setTimeout, indexedDB, document, window -- a command-line tool; some functions run in the page */
/* eslint-disable no-console */
// The Arrange place in the built app, from an empty browser profile: the shell's
// project, its playhead and its Undo. Build first:
//   npx vite build --config vite.config.studio.js
//   node src/studio-next/timeline/bench/app.mjs [screens]
import { spawn } from 'node:child_process';
import path from 'node:path';
import { chromium } from 'playwright';

const port = Number(process.env.STUDIO_PORT) || 4415 + (Number(process.env.STUDIO_PORT_SHIFT) || 0);
const origin = `http://127.0.0.1:${port}`;
const out = process.argv[2];
let failures = 0;
const check = (name, ok, got) => {
  console.log(ok ? 'PASS' : 'FAIL', name, ok ? '' : JSON.stringify(got));
  if (!ok) failures += 1;
};

const server = spawn(
  process.execPath,
  ['node_modules/vite/bin/vite.js', 'preview', '--config', 'vite.config.studio.js'],
  { stdio: 'ignore', env: { ...process.env, STUDIO_PORT: String(port) } }
);
let browser;
try {
  for (let tries = 0; ; tries += 1) {
    try {
      if ((await fetch(origin)).ok) break;
    } catch {
      /* not up yet */
    }
    if (tries > 100) throw new Error('The studio preview did not start.');
    await new Promise((done) => setTimeout(done, 100));
  }
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE || undefined,
    args: [
      '--mute-audio',
      '--autoplay-policy=no-user-gesture-required',
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
    ],
  });
  const page = await (
    await browser.newContext({ viewport: { width: 1440, height: 900 } })
  ).newPage();
  page.on('pageerror', (e) => check(`page error: ${e.message}`, false));
  page.on('console', (m) => m.type() === 'error' && check(`console: ${m.text()}`, false));

  // The project as it is kept on the device. Not from the earlier versions, which are old states.
  const saved = () =>
    page.evaluate(async () => {
      const ask = (request) =>
        new Promise((done, fail) => {
          request.onsuccess = () => done(request.result);
          request.onerror = () => fail(request.error);
        });
      let found = null;
      for (const { name } of await indexedDB.databases()) {
        const db = await ask(indexedDB.open(name));
        for (const store of [...db.objectStoreNames].filter((n) => n === 'projects')) {
          for (const value of await ask(db.transaction(store).objectStore(store).getAll())) {
            const doc = typeof value === 'string' ? null : (value?.doc ?? value);
            if (doc?.format === 'songboard-project') found = doc;
          }
        }
        db.close();
      }
      return found;
    });
  const position = () => page.locator('.sb-position').innerText();
  const settle = () => page.waitForTimeout(900);
  /** The stored project once `is` holds for it, or as it stands after 8 s. Says how long it took. */
  const savedWhen = async (is) => {
    const from = Date.now();
    let project = await saved();
    while (!is(project) && Date.now() - from < 8000) {
      await page.waitForTimeout(100);
      project = await saved();
    }
    console.log(`     stored ${((Date.now() - from) / 1000).toFixed(1)} s after the look began`);
    return project;
  };
  const shot = (name) => out && page.screenshot({ path: path.join(out, `${name}.png`) });

  await page.goto(`${origin}/studio/next`);
  await page.getByRole('button', { name: /Make a beat/ }).click();
  await page.waitForURL('**/make');
  for (const step of [0, 4, 8, 12]) await page.locator('.sb-step').nth(step).click();
  await settle();

  await page.getByRole('tab', { name: 'Arrange', exact: true }).click();
  await page.waitForURL('**/arrange');
  await page.locator('.sbt-canvas').waitFor();
  await settle();
  check(
    'the Arrange tab leads to /studio/next/arrange',
    page.url().endsWith('/arrange'),
    page.url()
  );
  const names = await page.locator('.sbt-head').allInnerTexts();
  check('it shows the Make tracks', names.length >= 3, names);
  check('nothing is stored before an edit', (await saved())?.arrangement === null, await saved());
  await shot('app-arrange');

  // Choose the beat's block and cut it shorter with the end handle.
  const stage = await page.locator('.sbt-stage').boundingBox();
  await page.mouse.click(stage.x + 80, stage.y + 50 + 28);
  const handle = await page.locator('.sb-handle-trim.is-end').boundingBox();
  const mid = [handle.x + handle.width / 2, handle.y + handle.height / 2];
  await page.mouse.move(...mid);
  await page.mouse.down();
  // The beat is drawn as long as it is exported, 4 bars; the stage shows 16. Drag 2 bars off.
  await page.mouse.move(mid[0] - stage.width / 8, mid[1], { steps: 8 });
  await page.mouse.up();
  const beatBlocks = (project) => project?.arrangement?.songboard?.tracks?.beat?.blocks;
  // The drag stores as it goes: wait for where it was let go.
  const trimmed = beatBlocks(await savedWhen((project) => beatBlocks(project)?.[0]?.length === 8));
  check('a trim is saved in the project', trimmed?.[0]?.length === 8, trimmed);
  const play = page.locator('button[aria-label="Play"], button[aria-label="Pause"]');
  check('Play can act after a Make block has changed', !(await play.isDisabled()), '');

  // Play the edited song: the engine says where it is and what is sounding.
  const heard = () => page.locator('.sb[data-player]').getAttribute('data-sounding');
  await page.locator('button[aria-label="Back to the start"]').click();
  await play.click();
  await page.waitForFunction(() => document.querySelector('.sb[data-sounding*="beat"]'), null, {
    timeout: 20000,
  });
  check('the engine plays it', (await page.locator('.sb[data-player="engine"]').count()) === 1, '');
  const first = await position();
  await page.waitForTimeout(2500);
  const second = await position();
  check('the playhead moves', first !== second, [first, second]);
  check(
    'the engine reports the beat block sounding',
    /\bbeat\b/.test(await heard()),
    await heard()
  );
  await shot('app-engine');
  // The trimmed block ends at bar 9 (beat 32, 21 s at 92): past it, nothing sounds.
  const ruler = await page.locator('.sbt-stage').boundingBox();
  const { width } = ruler;
  await page.mouse.click(ruler.x + width * (13 / 16), ruler.y + 36);
  await page.waitForTimeout(1500);
  check(
    'past the end of the last block the song stops',
    (await page.locator('button[aria-label="Play"]').count()) === 1,
    await position()
  );
  await page.locator('button[aria-label="Back to the start"]').click();
  await shot('app-trimmed');

  const undo = page.getByRole('button', { name: 'Undo', exact: true });
  const redo = page.getByRole('button', { name: 'Redo', exact: true });
  await undo.click();
  const undone = (await savedWhen((project) => !beatBlocks(project)))?.arrangement;
  check('Undo on the bar takes it back', !undone?.songboard?.tracks?.beat?.blocks, undone);
  await redo.click();
  const redone = beatBlocks(await savedWhen((project) => beatBlocks(project)?.[0]?.length === 8));
  check('Redo on the bar brings it again', redone?.[0]?.length === 8, redone);
  await page.keyboard.press('Meta+z');
  const again = await savedWhen((project) => !beatBlocks(project));
  check('and Cmd+Z still takes it back', !beatBlocks(again), again?.arrangement);
  check('and Play can still act', !(await play.isDisabled()), '');

  await play.click();
  const at = await position();
  await page.waitForTimeout(3000);
  const later = await position();
  check('Play moves the playhead', at !== later, [at, later]);
  await shot('app-playing');
  await page.locator('button[aria-label="Pause"]').click();
  await settle();

  await page.locator('.sbt-stage').click({ position: { x: 5, y: 12 } });
  await page.mouse.dblclick(stage.x + 40, stage.y + 36);
  const sections = (project) => project?.arrangement?.markers?.length;
  const marked = await savedWhen(sections);
  check('a section added on the ruler is saved', sections(marked) === 1, marked?.arrangement);
  await page.reload();
  await page.locator('.sbt-canvas').waitFor();
  await settle();
  check(
    'and is there after a reload',
    (await saved())?.arrangement?.markers?.length === 1,
    (await saved())?.arrangement
  );
  await page.setViewportSize({ width: 1024, height: 640 });
  await settle();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth
  );
  check('nothing runs past the screen at 1024', overflow <= 0, overflow);
  await shot('app-1024');

  // A song that starts with singing: no Make rows, and the take is a block.
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.grantPermissions(['microphone'], { origin });
  const sing = await context.newPage();
  sing.on('pageerror', (e) => check(`page error: ${e.message}`, false));
  sing.on('console', (m) => m.type() === 'error' && check(`console: ${m.text()}`, false));
  const button = (name) => sing.getByRole('button', { name, exact: true });
  await sing.goto(`${origin}/studio/next`);
  await sing.getByRole('button', { name: /Sing or play/ }).click();
  await sing.waitForURL('**/record');
  await button('Record').click();
  await sing.waitForTimeout(9000);
  await button('Stop recording').click();
  await sing.waitForTimeout(1500);
  await sing.getByRole('tab', { name: 'Arrange', exact: true }).click();
  await sing.locator('.sbt-canvas').waitFor();
  await sing.waitForTimeout(900);
  const heads = await sing.locator('.sbt-head').allInnerTexts();
  check('a sung song shows its voice and no Make rows', heads.length === 1, heads);
  const listed = await sing.locator('.sbt-mirror').innerText();
  check('the take is there as a block', /bar/i.test(listed), listed.slice(0, 400));
  const playSung = sing.locator('button[aria-label="Play"]');
  await playSung.click();
  const takeHeard = await sing
    .waitForFunction(() => document.querySelector('.sb[data-sounding*="voice-1"]'), null, {
      timeout: 20000,
    })
    .then(
      () => true,
      () => false
    );
  check('Play sounds the take', takeHeard, '');
  if (out) await sing.screenshot({ path: path.join(out, 'app-sung.png') });
} finally {
  await browser?.close();
  server.kill();
}
console.log(failures ? `FAIL: ${failures}` : 'all passed');
process.exitCode = failures ? 1 : 0;
