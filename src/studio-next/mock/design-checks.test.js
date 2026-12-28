// @vitest-environment node
// The design checks, on every reference picture's scene, in the installed Chrome.
// Model: desktop Songboard's tests/design_checks.cpp.
//
// Needs a browser, so it runs when CHROMIUM_EXECUTABLE is set or Google Chrome is
// where macOS keeps it, and is skipped elsewhere (the words, names and depth
// checks in words.test.jsx need no browser and always run).
// The counts are written to docs/web-daw/design/checks.json.
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromePath, openMock, pictureList, pictureName, repoRoot } from './tools/browser.mjs';
import { focusedNow, inspectPage, reachable } from './tools/checks.mjs';
import { barWords, wordPatterns } from './words.js';

const CHECKS = [
  'overlap',
  'clipped',
  'covered',
  'more',
  'fits',
  'bar',
  'handles',
  'beat',
  'chosen',
  'close',
  'held',
  'where',
  'under',
  'collide',
  'contrast',
  'target',
  'name',
  'words',
  'keyboard',
  'focus ring',
];

describe.skipIf(!chromePath())('design checks in the browser', () => {
  let mock;
  let pictures;
  beforeAll(async () => {
    pictures = await pictureList();
    mock = await openMock();
  }, 600000);
  afterAll(async () => {
    if (mock) await mock.close();
  });

  it('every scene at every size passes every check', async () => {
    const patternSources = wordPatterns().map((pattern) => pattern.source);
    const said = barWords();
    const totals = { pictures: 0, controls: 0, texts: 0, tabStops: 0 };
    const failed = Object.fromEntries(CHECKS.map((check) => [check, 0]));
    const lines = [];
    for (const picture of pictures) {
      const phone = picture.size.width < 700 || picture.size.height < 500;
      const { page, close } = await mock.show(picture.scene, picture.size);
      const { counts, failures } = await page.evaluate(inspectPage, {
        phone,
        patternSources,
        said,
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
      for (const item of must) {
        if (!visited.has(item.id) && !groups.has(item.group))
          failures.push({ check: 'keyboard', what: item.what });
      }
      await close();
      totals.pictures++;
      totals.controls += counts.controls;
      totals.texts += counts.texts;
      totals.tabStops += visited.size;
      for (const failure of failures) {
        failed[failure.check]++;
        lines.push(`${pictureName(picture)}  ${failure.check}: ${failure.what}`);
      }
    }
    const report = { ...totals, failed, failures: lines };
    await writeFile(
      path.join(repoRoot, 'docs/web-daw/design/checks.json'),
      `${JSON.stringify(report, null, 2)}\n`
    );
    // eslint-disable-next-line no-console -- the counts are the report
    console.log(
      `design checks: ${totals.pictures} pictures, ${totals.controls} controls, ${totals.texts} pieces of text, ${totals.tabStops} Tab stops; failed: ${CHECKS.map((check) => `${check} ${failed[check]}`).join(', ')}`
    );
    expect(lines).toEqual([]);
  }, 2700000);
});
