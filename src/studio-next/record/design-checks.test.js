// @vitest-environment node
// The design lock's browser checks on Record's states and on the screen itself, at both
// approved sizes. Skipped where there is no Chrome.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { focusedNow, inspectPage, reachable } from '../mock/tools/checks.mjs';
import { barWords, wordPatterns } from '../mock/words.js';
import { SIZES, chromePath, openMake } from '../make/tools/browser.mjs';
import { PENDING } from '../shell/words.js';
import { OPEN } from '../make/tools/compare.mjs';

const states = (prefix, list) => list.split(' ').map((name) => prefix + name);
const SCREENS = [
  ...states(
    'record_',
    'empty asking blocked no-input over-a-beat counting-in recording too-loud after-take takes ' +
      'many-takes guitar late bluetooth dropouts storage offline missing-file loading newer-version'
  ),
  'timing-check',
  ...states('timing-check_', 'headphones listening quick late bluetooth'),
  ...states('menu_', 'sound count-in track-kind track'),
  ...states('real_', 'empty takes guitar timing blocked'),
];
// A menu or a box is walked with arrows or holds the focus; a count-in has nothing to press.
const NO_WALK = (name) => name.startsWith('menu_') || name === 'record_newer-version';

describe.skipIf(!chromePath())('design checks on Record', () => {
  let bench;
  beforeAll(async () => {
    bench = await openMake({ bench: 'record' });
  }, 120000);
  afterAll(async () => {
    await bench?.close();
  }, 120000);

  it('every state at both sizes passes every check', async () => {
    const patternSources = [
      ...wordPatterns().map((p) => p.source),
      // A `{}` in a pending string stands for whatever fills it.
      ...Object.values(PENDING).map(
        (w) => `^${w.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replaceAll('{}', '.+')}$`
      ),
    ];
    const lines = [];
    const totals = { pictures: 0, controls: 0, texts: 0, tabStops: 0 };
    for (const name of SCREENS)
      for (const size of SIZES) {
        const { page, problems, close } = await bench.show(`?picture=${name}`, size);
        if (OPEN[name]) await page.click(OPEN[name]);
        const { counts, failures } = await page.evaluate(inspectPage, {
          phone: false,
          patternSources,
          said: barWords(),
        });
        // Tab goes through a page's controls.
        if (!NO_WALK(name)) {
          const must = await page.evaluate(reachable);
          const visited = new Set();
          for (let presses = 0; presses < 140; presses += 1) {
            await page.keyboard.press('Tab');
            const now = await page.evaluate(focusedNow);
            if (!now || (now.id !== null && visited.has(now.id))) break;
            if (now.id === null) continue;
            visited.add(now.id);
            if (!now.ring) failures.push({ check: 'focus ring', what: now.what });
          }
          for (const item of must)
            if (!visited.has(item.id)) failures.push({ check: 'keyboard', what: item.what });
          totals.tabStops += visited.size;
        }
        await close();
        totals.pictures += 1;
        totals.controls += counts.controls;
        totals.texts += counts.texts;
        for (const f of failures) lines.push(`${name} ${size.width}  ${f.check}: ${f.what}`);
        for (const p of problems) lines.push(`${name} ${size.width}  page error: ${p}`);
      }
    // eslint-disable-next-line no-console -- the counts are the report
    console.log(`record design checks: ${JSON.stringify(totals)}, failures ${lines.length}`);
    expect(lines).toEqual([]);
  }, 600000);
});
