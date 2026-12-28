/* global console, process, window -- a command-line tool; some functions run in the page */
/* eslint-disable no-console */
// Real gestures in Chrome, mouse and touch, each checked against the project.
//   node src/studio-next/timeline/bench/drive.mjs [out-dir]
import path from 'node:path';
import { start } from './serve.mjs';

const out = process.argv[2];
const bench = await start();
let failures = 0;
const check = (name, ok, got) => {
  console.log(ok ? 'PASS' : 'FAIL', name, ok ? '' : JSON.stringify(got));
  if (!ok) failures += 1;
};

const open = async (scene, more = {}) => {
  const context = await bench.browser.newContext({
    viewport: { width: 1440, height: 900 },
    ...more,
  });
  const page = await context.newPage();
  page.on('pageerror', (e) => check(`page error: ${e.message}`, false));
  await page.goto(`${bench.url}?scene=${scene}`);
  await page.waitForFunction(() => window.bench?.api.current?.stats().peaks?.waiting === 0);
  await page.waitForTimeout(200);
  const stage = await page.locator('.sbt-stage').boundingBox();
  const view = () => page.evaluate(() => window.bench.api.current.getView());
  const project = () => page.evaluate(() => window.bench.project());
  // The point on screen at a beat, `down` pixels into the stage.
  const at = async (beat, down) => {
    const v = await view();
    return [stage.x + (beat - v.scrollBeat) * v.pxPerBeat, stage.y + down];
  };
  return { context, page, stage, view, project, at };
};
const rowY = (i) => 50 + i * 60 + 28;
const find = (p, id) => p.tracks.flatMap((t) => t.blocks).find((b) => b.id === id);
const drag = async (page, from, to) => {
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(...to, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(60);
};
const steps = (page) => page.evaluate(() => window.bench.steps());

{
  const t = await open('reference');
  const { page } = t;
  await drag(page, await t.at(40, rowY(3)), await t.at(36, rowY(3)));
  check(
    'drag moves a block by whole bars',
    find(await t.project(), 'bass-5').start === 12,
    find(await t.project(), 'bass-5')
  );
  check('a drag is one undo step', (await steps(page)) === 1, await steps(page));
  await page.keyboard.press('Meta+z');
  check('undo puts it back', find(await t.project(), 'bass-5').start === 16);

  await drag(page, await t.at(40, rowY(3)), await t.at(40, rowY(4)));
  check(
    'drag moves a block to another track',
    (await t.project()).tracks[4].blocks.some((b) => b.id === 'bass-5')
  );
  await page.keyboard.press('Meta+z');

  await page.mouse.click(...(await t.at(40, rowY(0))));
  const end = await page.locator('.sb-handle-trim.is-end').boundingBox();
  const mid = [end.x + end.width / 2, end.y + end.height / 2];
  await drag(page, mid, [mid[0] - 4 * (await t.view()).pxPerBeat, mid[1]]);
  check(
    'the end handle trims',
    find(await t.project(), 'vocal-9').length === 12,
    find(await t.project(), 'vocal-9')
  );

  const fade = await page.locator('.sb-handle-fade.is-in').boundingBox();
  const corner = [fade.x + fade.width / 2, fade.y + fade.height / 2];
  await drag(page, corner, [corner[0] + 2 * (await t.view()).pxPerBeat, corner[1]]);
  check(
    'the corner handle fades',
    find(await t.project(), 'vocal-9').fadeIn === 6,
    find(await t.project(), 'vocal-9')
  );

  await drag(page, await t.at(64, rowY(2)), await t.at(48, rowY(2)));
  check(
    'the round handle repeats fewer times',
    find(await t.project(), 'beat-9').length === 16,
    find(await t.project(), 'beat-9')
  );

  await drag(page, await t.at(16, 40), await t.at(48, 40));
  const loop = (await t.project()).loop;
  check('a drag along the ruler sets the loop', loop?.start === 16 && loop?.end === 48, loop);
  if (out) await page.screenshot({ path: path.join(out, 'edited_1440x900.png') });

  await page.mouse.click(...(await t.at(8, rowY(0))));
  await page.keyboard.down('Shift');
  await page.mouse.click(...(await t.at(20, rowY(0))));
  await page.mouse.click(...(await t.at(20, rowY(1))));
  await page.keyboard.up('Shift');
  const pressed = () => page.locator('[data-block][aria-pressed="true"]').count();
  check('shift-click chooses several', (await pressed()) === 2, await pressed());
  await page.mouse.click(...(await t.at(2, rowY(0))));
  await drag(page, await t.at(2, rowY(3)), await t.at(30, rowY(4)));
  check('a box on empty track chooses what it touches', (await pressed()) >= 1, await pressed());

  const before = await t.view();
  await page.mouse.move(...(await t.at(32, rowY(1))));
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -200);
  await page.keyboard.up('Control');
  await page.waitForTimeout(100);
  const zoomed = await t.view();
  check('control-wheel zooms in', zoomed.pxPerBeat > before.pxPerBeat * 2, zoomed);
  await page.mouse.wheel(300, 0);
  await page.waitForTimeout(100);
  check(
    'wheel scrolls along the song',
    (await t.view()).scrollBeat > zoomed.scrollBeat,
    await t.view()
  );

  await page.keyboard.press('0');
  await page.waitForTimeout(80);
  await page.locator('[data-block="guitar-1"]').focus();
  await page.waitForTimeout(80);
  if (out) await page.screenshot({ path: path.join(out, 'focus_1440x900.png') });
  await t.context.close();
}

{
  const t = await open('takes');
  const { page } = t;
  const takeRow = (i) => 50 + 60 + i * 49 + 22;
  const picks = async () =>
    (await t.project()).tracks[0].takes.pick.map((p) => [p.start, p.end, p.takeId]);
  await drag(page, await t.at(17, takeRow(1)), await t.at(30, takeRow(1)));
  check(
    'a drag across a take uses it',
    (await picks())[0].join() === '16,32,take-2',
    await picks()
  );
  const pickY = 50 + 60 + 4 * 49 + 28;
  // Take 4 starts at bar 9, so this join can only move later.
  await drag(page, await t.at(32, pickY), await t.at(36, pickY));
  check('a join drags', (await picks())[0][1] === 36, await picks());
  await t.context.close();
}

{
  const t = await open('reference', { hasTouch: true });
  const { page } = t;
  const cdp = await t.context.newCDPSession(page);
  const touch = (type, ...points) =>
    cdp.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: points.map(([x, y], id) => ({ x, y, id })),
    });
  const swipe = async (from, to, hold = 0) => {
    await touch('touchStart', from);
    if (hold) await page.waitForTimeout(hold);
    for (let i = 1; i <= 8; i += 1) {
      await touch(
        'touchMove',
        from.map((v, a) => v + ((to[a] - v) * i) / 8)
      );
    }
    await touch('touchEnd');
    await page.waitForTimeout(100);
  };

  const before = await t.view();
  const a = await t.at(24, rowY(1));
  const b = await t.at(40, rowY(1));
  await touch('touchStart', a, b);
  for (let i = 1; i <= 8; i += 1) {
    await touch('touchMove', [a[0] - i * 30, a[1]], [b[0] + i * 30, b[1]]);
  }
  await touch('touchEnd');
  await page.waitForTimeout(100);
  const pinched = await t.view();
  check('pinch zooms', pinched.pxPerBeat > before.pxPerBeat * 1.5, [before, pinched]);
  check('pinch edits nothing', (await steps(page)) === 0, await steps(page));

  const middle = await t.at(pinched.scrollBeat + 8, rowY(1));
  await swipe(middle, [middle[0] + 100, middle[1]]);
  const panned = await t.view();
  check(
    'a finger drag over an unchosen block scrolls',
    panned.scrollBeat < pinched.scrollBeat,
    panned
  );
  check('and moves no block', (await steps(page)) === 0);

  await page.keyboard.press('0');
  await page.waitForTimeout(100);
  await swipe(await t.at(40, rowY(3)), await t.at(36, rowY(3)), 650);
  check(
    'a long press picks a block up and moves it',
    find(await t.project(), 'bass-5').start === 12,
    find(await t.project(), 'bass-5')
  );
  await t.context.close();
}

// ── A drag that reaches an edge scrolls ──
{
  const t = await open('long&tracks=12&minutes=10');
  const { page, stage } = t;
  const before = await t.view();
  await page.mouse.move(...(await t.at(before.scrollBeat + 2, 12)));
  await page.mouse.click(...(await t.at(before.scrollBeat + 2, 12))); // loops a section
  const from = await t.at(before.scrollBeat + 2, 40);
  await page.mouse.move(...from); // the ruler
  await page.mouse.down();
  await page.mouse.move(stage.x + stage.width - 4, from[1], { steps: 8 });
  await page.waitForTimeout(700);
  const during = await t.view();
  await page.mouse.up();
  const after = await t.project();
  check('a drag at the right edge scrolls', during.scrollBeat > before.scrollBeat + 4, during);
  check(
    'and what is being dragged goes with it',
    after.loop && after.loop.end > before.scrollBeat + stage.width / before.pxPerBeat + 4,
    after.loop
  );
  const rest = await t.view();
  await page.waitForTimeout(300);
  check('scrolling stops when the drag ends', (await t.view()).scrollBeat === rest.scrollBeat);
  await t.context.close();
}

// ── Sections: add, rename, move ──
{
  const t = await open('reference');
  const { page } = t;
  const names = async () => (await t.project()).sections.map((s) => [s.name, s.start / 4 + 1]);
  await page.mouse.dblclick(...(await t.at(9, 12)));
  await page.locator('.sbt-rename').fill('Bridge');
  await page.keyboard.press('Enter');
  check(
    'double press renames a section',
    (await names()).some((s) => s[0] === 'Bridge'),
    await names()
  );
  await drag(page, await t.at(32, 12), await t.at(36, 12));
  check(
    'dragging a section edge moves where it starts',
    JSON.stringify((await names()).map((s) => s[1])) === '[1,5,10,13]',
    await names()
  );
  await page.keyboard.press('Meta+z');
  check(
    'undo moves it back',
    JSON.stringify((await names()).map((s) => s[1])) === '[1,5,9,13]',
    await names()
  );
  await page.mouse.dblclick(...(await t.at(8.5, 36)));
  check('double press on the ruler adds a section', (await names()).length === 5, await names());
  await t.context.close();
}

// ── A take being recorded draws as it grows ──
{
  const t = await open('reference&record=1');
  const { page } = t;
  const shot = () => page.locator('.sbt-canvas').screenshot();
  await page.waitForTimeout(500);
  const one = await shot();
  const long = await page.evaluate(() => window.benchTake.seconds);
  await page.waitForTimeout(1500);
  const two = await shot();
  const longer = await page.evaluate(() => window.benchTake.seconds);
  check('the take grows', longer > long + 1, [long, longer]);
  check('and the picture changes with it', !one.equals(two));
  if (out) await page.screenshot({ path: path.join(out, 'recording.png') });
  await t.context.close();
}

await bench.close();
console.log(failures ? `${failures} failed` : 'all passed');
process.exit(failures ? 1 : 0);
