/* global console, Image, OffscreenCanvas -- a command-line tool; the picture compare runs inside the page */
/* eslint-disable no-console */
// Draws every reference picture from the mock screens.
//
//   node src/studio-next/mock/tools/render.mjs            write the pictures
//   node src/studio-next/mock/tools/render.mjs --check    draw again and report any that differ
//   node src/studio-next/mock/tools/render.mjs name ...   only scenes whose name starts so
//
// A picture that is no longer in the scene list is removed, so the folder and
// the list always agree.
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { openMock, pictureList, pictureName, referenceDir } from './browser.mjs';

const args = process.argv.slice(2);
const check = args.includes('--check');
const only = args.filter((arg) => !arg.startsWith('--'));

// How many pixels of two PNGs differ, and where, counted in the browser (no image library here).
async function pixelsThatDiffer(browser, before, after) {
  const page = await browser.newPage();
  try {
    return await page.evaluate(
      async ([a, b]) => {
        const load = async (data) => {
          const image = new Image();
          image.src = `data:image/png;base64,${data}`;
          await image.decode();
          const canvas = new OffscreenCanvas(image.width, image.height);
          const context = canvas.getContext('2d');
          context.drawImage(image, 0, 0);
          return context.getImageData(0, 0, image.width, image.height);
        };
        const [one, two] = await Promise.all([load(a), load(b)]);
        if (one.width !== two.width || one.height !== two.height) return { count: -1 };
        let count = 0;
        const box = [one.width, one.height, 0, 0];
        for (let i = 0; i < one.data.length; i += 4) {
          if (
            one.data[i] !== two.data[i] ||
            one.data[i + 1] !== two.data[i + 1] ||
            one.data[i + 2] !== two.data[i + 2]
          ) {
            count++;
            const x = (i / 4) % one.width;
            const y = Math.floor(i / 4 / one.width);
            box[0] = Math.min(box[0], x);
            box[1] = Math.min(box[1], y);
            box[2] = Math.max(box[2], x);
            box[3] = Math.max(box[3], y);
          }
        }
        return { count, box };
      },
      [before.toString('base64'), after.toString('base64')]
    );
  } finally {
    await page.close();
  }
}

const pictures = (await pictureList()).filter(
  (picture) => !only.length || only.some((prefix) => picture.scene.startsWith(prefix))
);
await mkdir(referenceDir, { recursive: true });
const mock = await openMock();
const differ = [];
// Chrome does not antialias a rounded corner under a see-through layer the same
// way on every run: up to a few dozen pixels change with nothing changed. Those
// are listed as noise, not hidden. A moved or reworded control changes far more.
const NOISE = 250;
const noise = [];
let bytes = 0;
try {
  for (const picture of pictures) {
    const file = path.join(referenceDir, pictureName(picture));
    const { page, close } = await mock.show(picture.scene, picture.size);
    const image = await page.screenshot({ type: 'png', animations: 'disabled', caret: 'hide' });
    await close();
    bytes += image.length;
    if (!check) {
      await writeFile(file, image);
      continue;
    }
    const kept = await readFile(file).catch(() => null);
    if (!kept) differ.push(`${pictureName(picture)}: not in the folder`);
    else if (!kept.equals(image)) {
      const { count, box } = await pixelsThatDiffer(mock.browser, kept, image);
      if (count > 0 && count <= NOISE)
        noise.push(
          `${pictureName(picture)}: ${count} pixels, between ${box[0]},${box[1]} and ${box[2]},${box[3]}`
        );
      else if (count !== 0)
        differ.push(
          `${pictureName(picture)}: ${count < 0 ? 'another size' : `${count} pixels differ, between ${box[0]},${box[1]} and ${box[2]},${box[3]}`}`
        );
    }
  }
} finally {
  await mock.close();
}

if (!only.length) {
  const wanted = new Set(pictures.map(pictureName));
  for (const file of await readdir(referenceDir)) {
    if (!file.endsWith('.png') || wanted.has(file)) continue;
    if (check) differ.push(`${file}: no scene draws it`);
    else await rm(path.join(referenceDir, file));
  }
}

console.log(
  `${pictures.length} pictures ${check ? 'checked' : 'written'}, ${(bytes / 1048576).toFixed(1)} MB`
);
if (noise.length) {
  console.log(`${noise.length} within rendering noise (${NOISE} pixels or fewer):`);
  for (const line of noise) console.log(`  ${line}`);
}
if (differ.length) {
  console.log(`${differ.length} differ:`);
  for (const line of differ) console.log(`  ${line}`);
  process.exit(1);
} else if (check) console.log('0 differ');
