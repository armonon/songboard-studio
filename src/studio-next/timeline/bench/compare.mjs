/* global console, process, document, window, Image, OffscreenCanvas, Buffer -- a command-line tool; some of it runs in the page */
/* eslint-disable no-console */
// The Arrange screen against its approved pictures, pixel by pixel. Writes
// <name>_<size>.png (ours) and <name>_<size>_both.png (reference, ours, and the
// pixels that differ in pink) to the folder named.
//   node src/studio-next/timeline/bench/compare.mjs <folder>
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { start } from './serve.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const reference = path.join(root, 'docs/web-daw/design/reference');
const out = process.argv[2];
if (!out) throw new Error('name a folder for the pictures');
await mkdir(out, { recursive: true });

const both = (helper, a, b) =>
  helper.evaluate(
    async ([one, two]) => {
      const load = async (data) => {
        const image = new Image();
        image.src = `data:image/png;base64,${data}`;
        await image.decode();
        return image;
      };
      const [x, y] = await Promise.all([load(one), load(two)]);
      const w = x.width;
      const h = x.height;
      const pixels = (image) => {
        const c = new OffscreenCanvas(w, h).getContext('2d');
        c.drawImage(image, 0, 0);
        return c.getImageData(0, 0, w, h);
      };
      const p = pixels(x);
      const q = pixels(y);
      const d = pixels(y);
      let count = 0;
      for (let i = 0; i < p.data.length; i += 4) {
        const far =
          Math.abs(p.data[i] - q.data[i]) +
            Math.abs(p.data[i + 1] - q.data[i + 1]) +
            Math.abs(p.data[i + 2] - q.data[i + 2]) >
          24;
        if (far) {
          count += 1;
          d.data.set([255, 0, 200, 255], i);
        } else for (let k = 0; k < 3; k += 1) d.data[i + k] = 255 - (255 - d.data[i + k]) / 4;
      }
      const sheet = document.createElement('canvas');
      sheet.width = w;
      sheet.height = h * 3 + 16;
      const c = sheet.getContext('2d');
      c.fillStyle = '#f0f';
      c.fillRect(0, 0, w, sheet.height);
      c.drawImage(x, 0, 0);
      c.drawImage(y, 0, h + 8);
      c.putImageData(d, 0, 2 * h + 16);
      return { percent: (100 * count) / (w * h), sheet: sheet.toDataURL().split(',')[1] };
    },
    [a.toString('base64'), b.toString('base64')]
  );

const bench = await start();
const helper = await bench.browser.newPage();
for (const [width, height] of [
  [1440, 900],
  [1024, 640],
]) {
  const tag = `arrange_${width}x${height}`;
  const page = await bench.browser.newPage({ viewport: { width, height } });
  const problems = [];
  page.on('pageerror', (e) => problems.push(e.message));
  await page.goto(`${bench.url}?scene=arrange`);
  await page.waitForFunction(() => window.bench?.api.current?.stats().peaks?.waiting === 0);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(300);
  const ours = await page.screenshot({ animations: 'disabled', caret: 'hide' });
  await writeFile(path.join(out, `${tag}.png`), ours);
  const theirs = await readFile(path.join(reference, `${tag}.png`));
  const { percent, sheet } = await both(helper, theirs, ours);
  await writeFile(path.join(out, `${tag}_both.png`), Buffer.from(sheet, 'base64'));
  console.log(`${tag}: ${percent.toFixed(2)}% of pixels differ`, problems.join('; '));
  await page.close();
}
await bench.close();
