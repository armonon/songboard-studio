/* global console, document, Image, OffscreenCanvas, Buffer -- a command-line tool; some of it runs in the page */
/* eslint-disable no-console */
// Draws Make in the states of the approved pictures and says how far each is from its
// reference. Writes <name>_<size>.png (ours) and <name>_<size>_both.png (reference, ours,
// and the pixels that differ in pink) to the folder named: node .../compare.mjs <folder>
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { SIZES, openMake, repoRoot } from './browser.mjs';

const reference = path.join(repoRoot, 'docs/web-daw/design/reference');
const MAKE = [
  'make_pads',
  'make_how-hard',
  'make_empty',
  'make_notes',
  'make_no-midi',
  'make_chop',
  'menu_key',
  'menu_count-in',
];
export const OPEN = {
  menu_key: '.sb-keyread',
  'menu_count-in': '.sb-countin',
  menu_project: '.sb-projectbtn',
  menu_sound: '.sb-soundbox',
  'menu_track-kind': '.sb-track-add button',
  menu_track: '.sb-trackmenu',
};

async function both(helper, a, b) {
  return helper.evaluate(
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
}

async function crop(helper, png, box) {
  const data = await helper.evaluate(
    async ([one, b]) => {
      const image = new Image();
      image.src = `data:image/png;base64,${one}`;
      await image.decode();
      const c = document.createElement('canvas');
      c.width = Math.round(b.width);
      c.height = Math.round(b.height);
      c.getContext('2d').drawImage(image, -Math.round(b.x), -Math.round(b.y));
      return c.toDataURL().split(',')[1];
    },
    [png.toString('base64'), box]
  );
  return Buffer.from(data, 'base64');
}

/** Draws each name's state from `bench`'s page into `out`; gives one line per picture. */
export async function compare(out, { names = MAKE, bench = 'make' } = {}) {
  await mkdir(out, { recursive: true });
  const make = await openMake({ bench });
  const helper = await make.browser.newPage();

  const report = [];
  try {
    for (const name of names)
      for (const size of SIZES) {
        const tag = `${name}_${size.width}x${size.height}`;
        const { page, problems, close } = await make.show(`?picture=${name}`, size);
        if (OPEN[name]) await page.click(OPEN[name]);
        let ours = await page.screenshot({ animations: 'disabled', caret: 'hide' });
        // The menu pictures are drawn over the Record screen, so only the menu itself compares.
        const box = name.startsWith('menu_') ? await page.locator('.sb-menu').boundingBox() : null;
        if (box) ours = await page.screenshot({ clip: box, animations: 'disabled' });
        await close();
        await writeFile(path.join(out, `${tag}.png`), ours);
        let theirs = await readFile(path.join(reference, `${tag}.png`)).catch(() => null);
        if (theirs && box) theirs = await crop(helper, theirs, box);
        if (!theirs) {
          report.push(`${tag}: no reference picture`);
          continue;
        }
        const { percent, sheet } = await both(helper, theirs, ours);
        await writeFile(path.join(out, `${tag}_both.png`), Buffer.from(sheet, 'base64'));
        report.push(
          `${tag}: ${percent.toFixed(2)}% of pixels differ${problems.length ? ` ERRORS ${problems.join('; ')}` : ''}`
        );
      }
  } finally {
    await make.close();
  }
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.argv[2]) throw new Error('name a folder for the pictures');
  console.log((await compare(process.argv[2])).join('\n'));
}
