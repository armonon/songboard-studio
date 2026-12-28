// @vitest-environment node
// The design lock's browser checks on the shell's screens at both approved sizes. Skipped
// where there is no Chrome.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { focusedNow, inspectPage, reachable } from '../mock/tools/checks.mjs';
import { barWords, wordPatterns } from '../mock/words.js';
import { SIZES, chromePath, openMake } from '../make/tools/browser.mjs';
import { PENDING } from './words.js';

const SCREENS = ['first-run', 'first-run_real', 'bring-in', 'bring-in_files', 'mix'];
SCREENS.push('menu_project', 'library', 'library_empty', 'library_loops', 'rename', 'newer');

describe.skipIf(!chromePath())('design checks on the shell', () => {
  let shell;
  beforeAll(async () => {
    shell = await openMake({ bench: 'shell' });
  }, 120000);
  afterAll(async () => {
    await shell?.close();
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
        const { page, problems, close } = await shell.show(`?picture=${name}`, size);
        if (name === 'menu_project') await page.click('.sb-projectbtn');
        if (name.startsWith('library')) await page.waitForSelector('.sb-paidrow');
        if (name === 'library') await page.waitForSelector('.sb-projectrow');
        if (name === 'library_loops') await page.getByRole('tab', { name: 'Loops' }).click();
        if (name === 'bring-in_files') await page.waitForSelector('.sb-bring-files li >> nth=4');
        const { counts, failures } = await page.evaluate(inspectPage, {
          phone: false,
          patternSources,
          said: barWords(),
        });
        // Tab goes through a page's controls; a menu is walked with arrows, a box holds them.
        if (!/^(menu_project|library|rename|newer)/.test(name)) {
          const must = await page.evaluate(reachable);
          const visited = new Set();
          for (let presses = 0; presses < 100; presses += 1) {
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
    console.log(`shell design checks: ${JSON.stringify(totals)}, failures ${lines.length}`);
    expect(lines).toEqual([]);
  }, 600000);
});
