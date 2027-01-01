/* global console, process, Buffer */
/* eslint-disable no-console */
import { capture, compare } from './capture.mjs';
import { chromium } from 'playwright';
import { writeWav, readWav } from '../../export/wav.js';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import os from 'node:os';
import { zipSync } from 'fflate';
const base = process.env.LIVE_URL || 'http://127.0.0.1:4300/studio/next/play';
console.log(os.cpus()[0].model, os.loadavg());
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE,
  args: ['--mute-audio'],
});
const context = await browser.newContext({ viewport: { width: 1024, height: 640 } });
let p, clean;
async function visit() {
  p = await context.newPage();
  p.on('pageerror', (e) => console.error(e.message));
  p.on('console', (m) => {
    if (m.type() === 'error') console.log(m.text().slice(0, 220));
  });
  await p.goto(base);
  await p.locator('.lv').waitFor();
}
const click = (text) => p.getByRole('button', { name: text, exact: true }).click();
const ready = async () => {
  await p.locator('.lv > [role=status]').waitFor({ state: 'hidden', timeout: 120000 });
  assert.equal(
    await p
      .locator('[role=alert]')
      .textContent({ timeout: 200 })
      .catch(() => ''),
    ''
  );
};
try {
  if (process.env.CHECK_MIX) clean = await capture(context);
  await visit();
  const files = ['vocals', 'drums', 'bass', 'other'].map((s, j) => {
    const l = Float32Array.from(
      { length: 48000 * 16 },
      (_, i) => 0.05 * Math.sin(i * (j + 1) * 0.03) * (i % 24000 < 12000 ? 1 : 0.2)
    );
    return {
      name: s + '.wav',
      mimeType: 'audio/wav',
      buffer: Buffer.from(writeWav({ l, r: l }, 48000)),
    };
  });
  const SONGS = 3;
  for (let i = 0; i < SONGS; i++) {
    const deck = p.locator('.lv-deck').nth(i);
    await deck.locator('input[accept]').setInputFiles(
      i === 1
        ? [
            {
              name: 'stems.zip',
              mimeType: 'application/zip',
              buffer: Buffer.from(
                zipSync(Object.fromEntries(files.map((f) => ['Set/' + f.name, f.buffer])))
              ),
            },
          ]
        : files
    );
    await ready();
  }
  assert.equal(await p.locator('.lv-blocks button').count(), 4 * SONGS);
  await click('Play all');
  await click('Song 1 Drums');
  await click('Song 1 Drums');
  await click('Drums out in every song');
  assert.equal(await p.locator('.lv-blocks [aria-pressed=false]').count(), SONGS);
  await click('Drums back in every song');
  assert.equal(await p.locator('.lv-blocks [aria-pressed=false]').count(), 0);
  await p.getByRole('slider', { name: /Blend/ }).press('ArrowRight');
  console.log('mix OK');
  for (const [width, height] of [
    [1024, 640],
    [1440, 900],
  ]) {
    await p.setViewportSize({ width, height });
    const bounds = await p.locator('.lv footer').boundingBox();
    assert(
      Math.abs(bounds.y + bounds.height - height) <= 1,
      'Action bar should meet the bottom of the screen'
    );
    if (process.env.SHOTS)
      await p.screenshot({ path: process.env.SHOTS + '/mix' + width + '.png' });
  }
  await click('Stop');
  for (const [i, key] of ['A minor', 'G minor', 'D major'].entries()) {
    const deck = p.locator('.lv-deck').nth(i);
    await deck.getByText('More').click();
    await deck.getByLabel('Key', { exact: true }).fill(key);
    await deck.getByLabel('Key', { exact: true }).press('Tab');
    await deck.getByText('More').click();
  }
  await click('Match songs');
  await ready();
  await p.getByRole('button', { name: 'Songs matched', exact: true }).waitFor();
  if (clean) await p.evaluate(() => Atomics.store(globalThis.capture, 0, 1));
  await click('● Record');
  await ready();
  const first = p.locator('.lv-deck').first();
  await first.getByText('More').click();
  await first.getByLabel('Song 1 loop').selectOption('4');
  await first.getByLabel('Song 1 Low').press('ArrowLeft');
  await first.getByLabel('Song 1 filter').press('ArrowRight');
  await click('Start here');
  if (process.env.SHOTS) await p.screenshot({ path: process.env.SHOTS + '/effects.png' });
  await first.getByText('More').click();
  await p.getByRole('slider', { name: 'Master level' }).press('ArrowLeft');
  await click('Undo');
  assert.equal(await p.getByRole('slider', { name: 'Master level' }).inputValue(), '0');
  await click('Redo');
  assert.equal(await p.getByRole('slider', { name: 'Master level' }).inputValue(), '-1');
  await click('Song 2 Vocals');
  await p.getByRole('slider', { name: /Blend/ }).press('ArrowLeft');
  await click('On the next bar');
  await click('Swap bass');
  await p.waitForTimeout(2300);
  assert.equal(
    await p.getByRole('button', { name: 'Song 1 Bass' }).getAttribute('aria-pressed'),
    'false'
  );
  console.log('loop, cue, EQ, filter, master, undo/redo, bar swap OK');
  await click('Stop recording');
  await ready();
  const rawDownload = p.waitForEvent('download', { timeout: 180000 });
  await click('Save original WAV');
  const original = readWav(new Uint8Array(await readFile(await (await rawDownload).path())));
  assert(original.l.some((x) => Math.abs(x) > 0.0001));
  if (clean) await compare(p, original);
  console.log(clean ? 'Sample-identical WAV' : 'Original WAV', original.l.length);
  await ready();
  await click('Open it in Arrange');
  await p.waitForURL('**/arrange');
  const tracks = () => p.locator('.sbt-mirror ul');
  await tracks()
    .nth(4 * SONGS - 1)
    .waitFor({ state: 'attached' });
  assert.equal(await tracks().count(), 4 * SONGS);
  const select = async (i) =>
    tracks()
      .nth(i)
      .locator('[data-block]')
      .first()
      .evaluate((b) => b.click());
  await select(0);
  await p.getByLabel('Start (beats)').fill('0.25');
  await click('Cut in half');
  await click('Delete');
  await select(2);
  await p.getByLabel('Level (dB)').fill('-6');
  await p.getByLabel('Semitones').fill('-2');
  await p.getByLabel('Low (dB)', { exact: true }).fill('-5');
  await p.getByLabel('Highs cut (%)').fill('32');
  await click('Tempo down');
  console.log('twelve rows, move, split, delete, pitch, gain and tempo OK');
  await p.waitForTimeout(900);
  if (process.env.SHOTS) await p.screenshot({ path: process.env.SHOTS + '/arrange.png' });
  await p.close();
  await visit();
  await p.getByRole('button', { name: /^Saved sets/ }).click();
  await p
    .getByRole('button', { name: /^Open set/ })
    .first()
    .click();
  await p.waitForURL('**/arrange');
  await select(2);
  assert.equal(await p.getByLabel('Semitones').inputValue(), '-2');
  assert.equal(await p.getByLabel('Level (dB)').inputValue(), '-6');
  assert.equal(await p.getByLabel('Low (dB)', { exact: true }).inputValue(), '-5');
  assert.equal(await p.getByLabel('Highs cut (%)').inputValue(), '32');
  console.log('reopened with edited tone and filter');
  await p.getByRole('tab', { name: 'Mix', exact: true }).first().click();
  await click('Finish');
  const download = p.waitForEvent('download', { timeout: 180000 });
  await click('Export');
  const wav = readWav(new Uint8Array(await readFile(await (await download).path())));
  assert(wav.l.some((v) => Math.abs(v) > 0.0001));
  console.log('reopen, edit, WAV OK', wav.l.length);
  await p.goto(base.replace(/play$/, ''));
  await p.getByText('Play a song', { exact: true }).first().click();
  await p.locator('.lv-blocks button').first().waitFor();
  await ready();
  const active = await p
    .locator('.lv-wave')
    .evaluateAll(
      (waves) =>
        waves.filter((w) => Array.from(w.children).some((x) => parseFloat(x.style.height) > 2))
          .length
    );
  assert.equal(active, 8);
  console.log('demo non-silent lanes', active);
} finally {
  if (p && !p.isClosed()) console.log((await p.locator('body').innerText()).slice(0, 690));
  await browser.close();
  await clean?.();
}
