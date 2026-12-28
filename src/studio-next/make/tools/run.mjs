/* global console, document, window, performance, setTimeout, Buffer, structuredClone -- some of it runs in the page */
/* eslint-disable no-console */
// Drives the real screen in Chrome (muted, nothing is listened to): a four-bar beat from
// empty, played and exported; recording with the computer keys; notes; chopping a generated
// file; 390 px wide. node .../run.mjs <folder for the WAV and pictures>
import { mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { openMake } from './browser.mjs';

const out = process.argv[2];
if (!out) throw new Error('name a folder');
await mkdir(out, { recursive: true });
let failed = 0;
const check = (ok, what, detail = '') => {
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${what}${detail ? `: ${detail}` : ''}`);
};
const wait = (page, ms) => page.waitForTimeout(ms);
const project = (page) => page.evaluate(() => window.sattariProject);
const hitsOf = (p, id, v = 0) =>
  p.tracks
    .find((t) => t.id === id)
    .variations[v].cells.flatMap((row, pad) => row.flatMap((c, s) => (c ? [[pad, s, c]] : [])));

/** A second of state messages from the instruments: the loudest peak and the hits counted. */
const listen = (page, ms) =>
  page.evaluate(
    (time) =>
      new Promise((done) => {
        let peak = 0;
        let hits = 0;
        const off = window.sattariSound.subscribe((m) => {
          if (m.type !== 'state') return;
          peak = Math.max(peak, m.peak);
          hits = m.hits;
        });
        setTimeout(() => {
          off();
          done({ peak, hits });
        }, time);
      }),
    ms
  );

const make = await openMake({
  args: [
    '--autoplay-policy=no-user-gesture-required',
    '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream',
  ],
});
console.log(
  `${os.cpus()[0].model}, Chrome ${make.browser.version()}, load average ${os.loadavg().map((n) => n.toFixed(1))}`
);
try {
  const { page, problems } = await make.show('', { width: 1440, height: 900 });
  await page.waitForFunction(() => window.sattariSound, null, { timeout: 30000 });
  const started = Date.now();

  // ---- a four-bar beat from empty
  await page.getByRole('button', { name: 'Clear', exact: true }).click();
  await page.getByRole('button', { name: 'Length: 2 bars' }).click();
  await page.getByRole('menuitemradio', { name: '4 bars' }).click();
  for (let bar = 1; bar <= 4; bar += 1) {
    await page.getByRole('tab', { name: `Bar ${bar}` }).click();
    for (const [sound, steps] of [
      ['Kick', [1, 9]],
      ['Snare', [5, 13]],
    ])
      for (const step of steps)
        await page
          .locator('.sb-steps')
          .getByRole('button', { name: `${sound}, step ${step}, off` })
          .click();
  }
  let p = await project(page);
  check(hitsOf(p, 'beat').length === 16, 'sixteen hits put into four bars by pressing steps');
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  const heard = await listen(page, 1500);
  check(
    heard.peak > 0.02 && heard.hits >= 2,
    'it plays',
    `peak ${heard.peak.toFixed(3)}, ${heard.hits} hits`
  );
  await page.screenshot({ path: path.join(out, 'run_beat.png') });

  const wav = Buffer.from(
    await page.evaluate(() => window.sattariExport(window.sattariProject)),
    'base64'
  );
  await writeFile(path.join(out, 'four_bar_beat.wav'), wav);
  const seconds = (wav.length - 44) / 6 / 48000;
  const expected = (16 * 60) / p.tempo + 1;
  check(
    Math.abs(seconds - expected) < 0.001,
    'exported as 24-bit WAV',
    `${seconds.toFixed(3)} s for four bars at ${p.tempo} BPM and 1 s of ring`
  );
  // Every hit where its step is. Each sound is exported on its own (a kick's tail hides a
  // snare's start): its loudness jumps on its beats and nowhere else.
  const onsets = (file) => {
    const left = (i) => file.readIntLE(44 + i * 6, 3) / 8388607;
    const loudest = (from, to) => {
      let top = 0;
      for (let i = Math.max(0, from); i < to; i += 1) top = Math.max(top, Math.abs(left(i)));
      return top;
    };
    const found = [];
    for (let i = 0, last = -1e9; i + 64 <= (file.length - 44) / 6; i += 64) {
      const now = loudest(i, i + 64);
      if (now > 0.02 && now > 2 * loudest(i - 512, i) && i - last > 2400) {
        found.push(i);
        last = i;
      }
    }
    return found;
  };
  const beat = (60 * 48000) / p.tempo;
  for (const [pad, name, first] of [
    [0, 'kick', 0],
    [1, 'snare', 1],
  ]) {
    const alone = await page.evaluate((keep) => {
      const own = structuredClone(window.sattariProject);
      own.tracks[0].variations[0].cells.forEach((row, i) => i !== keep && row.fill(null));
      return window.sattariExport(own);
    }, pad);
    const found = onsets(Buffer.from(alone, 'base64'));
    const worst = Math.max(...found.map((at, n) => Math.abs(at - (2 * n + first) * beat)));
    check(
      found.length === 8 && worst <= 128,
      `the exported ${name} is on its eight beats`,
      `${found.length} hits, worst ${worst.toFixed(0)} samples from its step (detector steps of 64)`
    );
  }
  console.log(
    `      scripted time from empty to file: ${((Date.now() - started) / 1000).toFixed(1)} s (a script, not a person)`
  );

  // ---- press to sound, the part that can be timed here
  const trips = await page.evaluate(async () => {
    const sound = window.sattariSound;
    const track = window.sattariProject.tracks[0];
    const times = [];
    for (let i = 0; i < 40; i += 1) {
      const t = performance.now();
      await new Promise((done) => {
        const off = sound.subscribe((m) => {
          if (m.type === 'played') {
            off();
            done();
          }
        });
        sound.press(track, 36, 0.01);
      });
      times.push(performance.now() - t);
      await new Promise((done) => setTimeout(done, 30));
    }
    times.sort((a, b) => a - b);
    return {
      median: times[20],
      worst: times[39],
      latency: sound.latency,
      base: sound.context.baseLatency,
      output: sound.context.outputLatency,
      rate: sound.context.sampleRate,
    };
  });
  console.log(
    `      press to audio thread and back (page timer): median ${trips.median.toFixed(1)} ms, worst ${trips.worst.toFixed(1)} ms; instrument delay ${trips.latency} samples at ${trips.rate} Hz; browser says base ${(trips.base * 1000).toFixed(1)} ms, output ${(trips.output * 1000).toFixed(1)} ms (not measured)`
  );

  // ---- record with the computer keys
  await page.getByRole('button', { name: 'Clear', exact: true }).click();
  await page.getByRole('button', { name: 'Record', exact: true }).click();
  await wait(page, 300);
  check(
    (await page.locator('.sb-status strong').textContent()) === 'Count-in',
    'Record counts in first'
  );
  await page.waitForFunction(
    () => document.querySelector('.sb-status strong').textContent === 'Recording',
    null,
    { timeout: 8000 }
  );
  for (let i = 0; i < 4; i += 1) {
    await wait(page, 410);
    await page.keyboard.press('z');
  }
  await wait(page, 300);
  await page.getByRole('button', { name: 'Stop recording' }).click();
  p = await project(page);
  const recorded = hitsOf(p, 'beat');
  check(
    recorded.length === 4 &&
      recorded.every(([pad, , c]) => pad === 0 && c.played !== undefined && c.off === c.played),
    'four presses of Z became four kick hits that keep the time they were played',
    recorded
      .map(([, s, c]) => `step ${s + 1} ${(c.off * (60000 / p.tempo)).toFixed(0)} ms`)
      .join(', ')
  );
  await page.getByRole('button', { name: 'Tidy timing' }).click();
  p = await project(page);
  check(
    hitsOf(p, 'beat').every(([, , c]) => c.off === 0 && c.played !== undefined),
    'Tidy timing puts them on the grid and remembers'
  );
  await page.getByRole('button', { name: 'Undo' }).click();
  p = await project(page);
  check(
    hitsOf(p, 'beat').some(([, , c]) => c.off !== 0),
    'Undo brings the played timing back'
  );
  await page.getByRole('button', { name: 'Undo' }).click();
  p = await project(page);
  check(hitsOf(p, 'beat').length === 0, 'one more Undo takes the whole take out');

  // ---- keys: a part to start from, a note by pressing the grid, the computer keys
  await page.getByRole('tab', { name: 'Keys' }).click();
  await page.getByRole('button', { name: 'Start from a pattern' }).click();
  check(
    (await project(page)).tracks[2].notes.length === 17,
    'bass and keys start empty and can be started from a pattern'
  );
  const before = (await project(page)).tracks[2].notes.length;
  const area = await page.locator('.sb-rollarea').boundingBox();
  await page.mouse.click(area.x + area.width * 0.9, area.y + 8);
  p = await project(page);
  check(p.tracks[2].notes.length === before + 1, 'a press on the grid adds a note');
  await page.locator('.sb-rollnote[aria-pressed="false"]').first().focus();
  await page.getByRole('button', { name: 'Record', exact: true }).click();
  await page.waitForFunction(
    () => document.querySelector('.sb-status strong').textContent === 'Recording',
    null,
    { timeout: 8000 }
  );
  await wait(page, 300);
  await page.keyboard.down('x');
  await wait(page, 500);
  await page.keyboard.up('x');
  await wait(page, 200);
  await page.getByRole('button', { name: 'Stop recording' }).click();
  p = await project(page);
  const played = p.tracks[2].notes.filter((n) => n.played);
  check(
    played.length === 1 && played[0].length > 0.4,
    'a held computer key became one note with its length',
    played.map((n) => `note ${n.note}, beat ${n.beat}, ${n.length} beats`).join()
  );

  // ---- chop a generated file
  await page.getByRole('tab', { name: 'Beat' }).click();
  await page.getByRole('button', { name: 'Chop a sample' }).click();
  const rate = 48000;
  const data = Buffer.alloc(44 + rate * 4 * 2);
  data.write('RIFF', 0);
  data.writeUInt32LE(data.length - 8, 4);
  data.write('WAVEfmt ', 8);
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20);
  data.writeUInt16LE(1, 22);
  data.writeUInt32LE(rate, 24);
  data.writeUInt32LE(rate * 2, 28);
  data.writeUInt16LE(2, 32);
  data.writeUInt16LE(16, 34);
  data.write('data', 36);
  data.writeUInt32LE(rate * 4 * 2, 40);
  for (let hit = 0; hit < 8; hit += 1)
    for (let i = 0; i < 4000; i += 1)
      data.writeInt16LE(
        Math.round(20000 * Math.sin(i / (3 + hit)) * Math.exp(-i / 800)),
        44 + 2 * (hit * 24000 + 200 + i)
      );
  await page
    .getByTestId('chop-file')
    .setInputFiles({ name: 'clicks.wav', mimeType: 'audio/wav', buffer: data });
  await page.waitForSelector('.sb-cut');
  const cuts = await page.locator('.sb-cut').count();
  check(cuts >= 8 && cuts <= 9, 'eight hits are cut into pads', `${cuts} pieces`);
  await page.getByRole('tab', { name: 'Even parts' }).click();
  check((await page.locator('.sb-cut').count()) === 16, 'even parts: sixteen');
  await page.getByRole('tab', { name: 'Hits' }).click();
  await page.getByRole('button', { name: 'Use these pads' }).click();
  await wait(page, 200);
  p = await project(page);
  check(
    p.tracks.length === 4 && p.tracks[3].slices.length === cuts,
    'the pads are a new beat, the kit beat is left alone'
  );
  const pad = page.locator('.sb-pads .sb-pad', { hasText: /^Z?Pad 1$/ });
  const slice = listen(page, 600);
  await pad.dispatchEvent('pointerdown', { button: 0 });
  const sliced = await slice;
  check(
    sliced.peak > 0.02,
    'a pad of the new beat sounds its piece',
    `peak ${sliced.peak.toFixed(3)}`
  );
  await page.screenshot({ path: path.join(out, 'run_chopped.png') });

  // ---- record a sample from the (fake) microphone
  await page.getByRole('button', { name: 'Chop a sample' }).click();
  await page.getByRole('button', { name: 'Record a sample' }).click();
  await wait(page, 1200);
  await page.getByRole('button', { name: 'Stop recording' }).click();
  await page.waitForFunction(() => document.body.textContent.includes('From: Recording'), null, {
    timeout: 8000,
  });
  check(true, 'a sample recorded from the browser’s stand-in microphone opens for cutting');
  await page.getByRole('button', { name: 'Back to Make' }).click();

  // ---- loop off stops at the end
  await page.getByRole('switch', { name: 'Loop' }).click();
  await page.getByRole('button', { name: 'Back to the start' }).click();
  await page.getByRole('button', { name: /^(Play|Pause)$/ }).click();
  await wait(page, 17000 * (92 / p.tempo));
  check(
    (await page.locator('.sb-status strong').textContent()) === 'Ready',
    'with Loop off it stops at the end'
  );
  check(problems.length === 0, 'no page errors', problems.join('; '));

  // ---- 390 wide: not a phone layout, only not broken
  const phone = await make.show('', { width: 390, height: 844 }, { hasTouch: true });
  await wait(phone.page, 800);
  const wide = await phone.page.evaluate(() => [
    document.documentElement.scrollWidth,
    window.innerWidth,
  ]);
  check(
    wide[0] <= wide[1] && phone.problems.length === 0,
    '390 px: no sideways scroll, no errors',
    `${wide[0]} of ${wide[1]} px`
  );
  await phone.page.screenshot({ path: path.join(out, 'run_390.png') });
} finally {
  await make.close();
}
console.log(failed ? `${failed} failed` : 'all passed');
process.exitCode = failed ? 1 : 0;
