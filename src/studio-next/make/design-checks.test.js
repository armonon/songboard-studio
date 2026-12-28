// @vitest-environment node
// The design lock's browser checks (overlap, clipping, contrast, target size, names, words,
// keyboard reach, focus ring) on the real Make screen at both approved sizes. Skipped where
// there is no Chrome.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { focusedNow, inspectPage, reachable } from '../mock/tools/checks.mjs';
import { barWords, wordPatterns } from '../mock/words.js';
import { SIZES, chromePath, openMake } from './tools/browser.mjs';
import { PENDING } from '../shell/words.js';

const SCREENS = [
  'make_pads',
  'make_how-hard',
  'make_empty',
  'make_notes',
  'make_no-midi',
  'make_chop',
];

describe.skipIf(!chromePath())('design checks on the Make screen', () => {
  let make;
  beforeAll(async () => {
    make = await openMake();
  }, 120000);
  afterAll(async () => {
    await make?.close();
  }, 120000);

  it('every state at both sizes passes every check', async () => {
    const patternSources = [
      ...wordPatterns().map((p) => p.source),
      ...Object.values(PENDING).map(
        (w) => `^${w.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replaceAll('{}', '.+')}$`
      ),
    ];
    const lines = [];
    const totals = { pictures: 0, controls: 0, texts: 0, tabStops: 0 };
    for (const name of SCREENS)
      for (const size of SIZES) {
        const { page, problems, close } = await make.show(`?picture=${name}`, size);
        const { counts, failures } = await page.evaluate(inspectPage, {
          phone: false,
          patternSources,
          said: barWords(),
        });
        const must = await page.evaluate(reachable);
        const visited = new Set();
        const groups = new Set();
        for (let presses = 0; presses < 400; presses += 1) {
          await page.keyboard.press('Tab');
          const now = await page.evaluate(focusedNow);
          if (!now || (now.id !== null && visited.has(now.id))) break;
          if (now.id === null) continue;
          visited.add(now.id);
          const entry = must.find((item) => item.id === now.id);
          if (entry && entry.group >= 0) groups.add(entry.group);
          if (!now.ring) failures.push({ check: 'focus ring', what: now.what });
        }
        // The mock marks its roving groups; here a group is a box with arrow keys.
        const roving = await page.evaluate(() => {
          const boxes = [
            ...document.querySelectorAll(
              '.sb-pads, .sb-steps, .sb-onesteps, .sb-hard, .sb-rollrows, .sb-rollarea'
            ),
          ];
          return Object.fromEntries(
            [...document.querySelectorAll('[data-check]')].map((el) => [
              el.dataset.check,
              boxes.findIndex((box) => box.contains(el)),
            ])
          );
        });
        const reached = new Set([...visited].map((id) => roving[id]).filter((g) => g >= 0));
        for (const item of must)
          if (!visited.has(item.id) && !reached.has(roving[item.id]))
            failures.push({ check: 'keyboard', what: item.what });
        await close();
        totals.pictures += 1;
        totals.controls += counts.controls;
        totals.texts += counts.texts;
        totals.tabStops += visited.size;
        for (const f of failures) lines.push(`${name} ${size.width}  ${f.check}: ${f.what}`);
        for (const p of problems) lines.push(`${name} ${size.width}  page error: ${p}`);
      }
    // eslint-disable-next-line no-console -- the counts are the report
    console.log(`make design checks: ${JSON.stringify(totals)}, failures ${lines.length}`);
    expect(lines).toEqual([]);
  }, 600000);
});
