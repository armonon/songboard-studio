/* global console, window, document, indexedDB, setTimeout, fetch, File, DataTransfer, DragEvent, localStorage -- some of it runs in the page */
/* eslint-disable no-console */
// The studio build in Chrome (muted, a fake microphone): every way in from the first screen, a
// dropped file followed to the file Finish exports, and the project menu's Save a copy, Open a
// file, Earlier versions, Find missing files and Free up space; then Record's loop, levels,
// mute and solo, and the key from the first take. Build first:
//   npx vite build --config vite.config.studio.js
//   node src/studio-next/shell/tools/files.mjs <folder>        (`web` after it: the fallback)
import { Buffer } from 'node:buffer';
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { chromium } from 'playwright';
import { chromePath, repoRoot } from '../../mock/tools/browser.mjs';

const out = process.argv[2];
const web = process.argv[3] === 'web';
if (!out) throw new Error('name a folder');
await mkdir(out, { recursive: true });
const failures = [];
const check = (ok, what, detail = '') => {
  if (!ok) failures.push(`${what}${detail ? `: ${detail}` : ''}`);
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${what}${detail ? `: ${detail}` : ''}`);
};

/** A 16-bit WAV. `at(t, c)`: channel c's sample at `t` seconds. */
function wav(seconds, at, channels = 2, rate = 44100) {
  const frames = Math.round(seconds * rate);
  const buffer = Buffer.alloc(44 + frames * channels * 2);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(buffer.length - 8, 4);
  buffer.write('WAVEfmt ', 8);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(channels, 22);
  buffer.writeUInt32LE(rate, 24);
  buffer.writeUInt32LE(rate * channels * 2, 28);
  buffer.writeUInt16LE(channels * 2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(frames * channels * 2, 40);
  for (let i = 0; i < frames; i += 1) {
    for (let c = 0; c < channels; c += 1) {
      const v = Math.round(Math.max(-1, Math.min(1, at(i / rate, c))) * 32000);
      buffer.writeInt16LE(v, 44 + (i * channels + c) * 2);
    }
  }
  return buffer;
}
/** How much of one frequency is in the samples, 0 to about their amplitude. */
function strength(data, rate, hz) {
  let re = 0;
  let im = 0;
  for (let i = 0; i < data.length; i += 1) {
    re += data[i] * Math.cos((2 * Math.PI * hz * i) / rate);
    im += data[i] * Math.sin((2 * Math.PI * hz * i) / rate);
  }
  return (2 * Math.hypot(re, im)) / data.length;
}
/** The left channel of a PCM or float WAV. */
function readWav(bytes) {
  let at = 12;
  let format;
  for (;;) {
    const id = bytes.toString('ascii', at, at + 4);
    const size = bytes.readUInt32LE(at + 4);
    if (id === 'fmt ')
      format = {
        channels: bytes.readUInt16LE(at + 10),
        rate: bytes.readUInt32LE(at + 12),
        bits: bytes.readUInt16LE(at + 22),
      };
    if (id === 'data') {
      const step = (format.bits / 8) * format.channels;
      const data = new Float32Array(Math.floor(size / step));
      for (let i = 0; i < data.length; i += 1) {
        const from = at + 8 + i * step;
        data[i] = format.bits === 32 ? bytes.readFloatLE(from) : bytes.readIntLE(from, 3) / 8388608;
      }
      return { ...format, data };
    }
    at += 8 + size + (size % 2);
  }
}

// Drums: a click on every beat at 120 BPM. "Vocals", stereo: tones in no other file, 987 Hz on
// the left and 1553 Hz on the right.
const drums = wav(8, (t) => (t % 0.5 < 0.03 ? Math.sin(2 * Math.PI * 150 * t) : 0));
const vocals = wav(8, (t, c) => 0.4 * Math.sin(2 * Math.PI * (c ? 1553 : 987) * t));
const long = wav(180, (t) => 0.3 * Math.sin(2 * Math.PI * 330 * t), 1);
await writeFile(path.join(out, 'Harbour - Drums.wav'), drums);
await writeFile(path.join(out, 'Harbour - Vocals.wav'), vocals);
await writeFile(path.join(out, 'Long take.wav'), long);
const file = (name) => path.join(out, name);

const port = Number(process.env.STUDIO_PORT) || 4541 + (Number(process.env.STUDIO_PORT_SHIFT) || 0);
const server = spawn(
  process.execPath,
  [
    'node_modules/vite/bin/vite.js',
    'preview',
    '--config',
    'vite.config.studio.js',
    '--port',
    String(port),
  ],
  { cwd: repoRoot, stdio: 'ignore' }
);
const base = `http://127.0.0.1:${port}/studio/next`;
for (let i = 0; i < 100; i += 1) {
  const up = await fetch(base).then(
    (r) => r.ok,
    () => false
  );
  if (up) break;
  await new Promise((done) => setTimeout(done, 100));
}
const browser = await chromium.launch({
  executablePath: chromePath(),
  args: [
    '--mute-audio',
    '--autoplay-policy=no-user-gesture-required',
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
  ],
});
console.log(
  `${os.cpus()[0].model}, Chrome ${browser.version()}, load ${os.loadavg().map((n) => n.toFixed(1))}, ${web ? 'fallback' : 'engine'}`
);

const problems = [];
async function fresh() {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    acceptDownloads: true,
  });
  await context.grantPermissions(['microphone']);
  await context.addInitScript(() => {
    const taps = [];
    const connect = window.AudioNode.prototype.connect;
    window.AudioNode.prototype.connect = function (to, ...rest) {
      const context = this.context;
      if (to === context.destination) {
        const split = context.createChannelSplitter(2);
        const ears = [0, 1].map((side) => {
          const ear = context.createAnalyser();
          ear.fftSize = 32768;
          ear.smoothingTimeConstant = 0;
          connect.call(split, ear, side);
          return ear;
        });
        connect.call(this, split);
        taps.push(ears);
      }
      return connect.call(this, to, ...rest);
    };
    // For each side, the loudest of any connection at each frequency, in whole dB.
    window.sides = (frequencies) =>
      [0, 1].map((side) =>
        frequencies.map((hz) =>
          Math.round(
            Math.max(
              -200,
              ...taps.map((ears) => {
                const ear = ears[side];
                const bins = new Float32Array(ear.frequencyBinCount);
                ear.getFloatFrequencyData(bins);
                const at = Math.round((hz * ear.fftSize) / ear.context.sampleRate);
                return Math.max(...bins.slice(at - 2, at + 3));
              })
            )
          )
        )
      );
  });
  if (web) await context.addInitScript(() => localStorage.setItem('songboard.sound', 'web'));
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  page.on('pageerror', (e) => problems.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
  await page.goto(base, { waitUntil: 'networkidle' });
  return page;
}
const button = (page, name) => page.getByRole('button', { name, exact: true });
const tab = (page, name) => page.getByRole('tab', { name, exact: true }).first();
const status = (page, text) =>
  page.waitForFunction(
    (want) => document.querySelector('.sb-status strong')?.textContent === want,
    text
  );
const trackNames = (page) => page.locator('.sb-track-name').allInnerTexts();
const position = async (page) => Number(await page.locator('.sb-position strong').textContent());
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const menu = async (page, item) => {
  await page.locator('.sb-projectbtn').click();
  await page.getByRole('menuitem', { name: item }).click();
};
/** A drop of files on the page, as the browser would give it. */
const drop = (page, files) =>
  page.evaluate(
    async (list) => {
      const transfer = new DataTransfer();
      for (const { name, data } of list) {
        const bytes = await (await fetch(`data:audio/wav;base64,${data}`)).arrayBuffer();
        transfer.items.add(new File([bytes], name, { type: 'audio/wav' }));
      }
      window.dispatchEvent(
        new DragEvent('drop', { dataTransfer: transfer, bubbles: true, cancelable: true })
      );
    },
    files.map(([name, bytes]) => ({ name, data: bytes.toString('base64') }))
  );
const save = async (page, click, name) => {
  const [got] = await Promise.all([page.waitForEvent('download', { timeout: 90000 }), click()]);
  await got.saveAs(file(name));
  return readFile(file(name));
};

try {
  // ------------------------------------------------------------ a dropped song, to Finish
  let page = await fresh();
  await page.screenshot({ path: file('first-run.png') });
  // ------------------------------------------------- a database from before earlier versions
  const older = await fresh();
  await older.evaluate(
    () =>
      new Promise((done) => {
        const made = indexedDB.open('songboard-projects', 1);
        made.onupgradeneeded = () => {
          made.result.createObjectStore('projects', { keyPath: 'id' });
          made.result.createObjectStore('history', { keyPath: 'id' });
          made.result
            .createObjectStore('assets', { keyPath: 'id' })
            .createIndex('project', 'project');
        };
        made.onsuccess = () => {
          const doc = {
            id: 'old',
            name: 'From before',
            updatedAt: 1,
            tempoMap: [{ beat: 0, bpm: 101 }],
            key: { tonic: 0, mode: 'major' },
          };
          const tx = made.result.transaction('projects', 'readwrite');
          tx.objectStore('projects').put({ id: 'old', seq: 1, writer: 'x', doc });
          tx.oncomplete = () => {
            made.result.close();
            done();
          };
        };
      })
  );
  await button(older, 'Open a project').click();
  await older.getByRole('dialog', { name: 'Library' }).getByText('From before').waitFor();
  check(true, 'a version 1 database is upgraded and its project listed');
  await older.context().close();
  await drop(page, [
    ['Harbour - Drums.wav', drums],
    ['Harbour - Vocals.wav', vocals],
  ]);
  await page.waitForURL(`${base}/bring-in`);
  await page.locator('.sb-bring-files li').nth(1).waitFor();
  await page.waitForFunction(() => /BPM/.test(document.querySelector('.sb-status')?.textContent));
  const found = await page.locator('.sb-bring-files .sb-strong').textContent();
  check(/120 BPM/.test(found), 'the drop opens Bring in a song, which finds 120 BPM', found);
  await page.screenshot({ path: file('bring-in.png') });
  await button(page, 'Make the project').click();
  await page.waitForURL(`${base}/record`);
  await page.locator('.sb-track').nth(2).waitFor();
  const names = await trackNames(page);
  check(
    names.length === 3 && /Drums/.test(names[1]) && /Music/.test(names[2]),
    'Record has a voice track and one music track per file',
    names.join(' | ').replaceAll('\n', ' ')
  );
  await page.screenshot({ path: file('record-brought.png') });
  await status(page, 'Ready');
  await button(page, 'Play').click();
  await status(page, 'Playing');
  await pause(1200);
  check((await position(page)) > 1.2, 'it plays', String(await position(page)));
  const heard = await page.evaluate(() => window.sides([987, 1553]));
  check(
    heard[0][0] - heard[0][1] > 30 && heard[1][1] - heard[1][0] > 30,
    'the stereo file is heard with its two sides apart',
    `dB at 987 and 1553 Hz: left ${heard[0].join(' ')}, right ${heard[1].join(' ')}`
  );
  await button(page, 'Pause').click();
  await tab(page, 'Arrange').click();
  await page.waitForURL(`${base}/arrange`);
  await pause(800);
  await page.screenshot({ path: file('arrange-brought.png') });
  await tab(page, 'Mix').click();
  await page.waitForURL(`${base}/mix`);
  await page.getByText('Vocals', { exact: true }).first().waitFor();
  check(true, 'Mix has a strip for each file');
  await page.screenshot({ path: file('mix-brought.png') });
  await button(page, 'Finish').click();
  await page.waitForURL(`${base}/mix/finish`);
  const exported = readWav(await save(page, () => button(page, 'Export').click(), 'export.wav'));
  const there = strength(exported.data, exported.rate, 987);
  check(
    there > 0.05 && Math.abs(exported.data.length / exported.rate - 8) < 0.5,
    'the dropped file is in the exported song',
    `987 Hz at ${there.toFixed(3)}, ${(exported.data.length / exported.rate).toFixed(2)} s`
  );

  // ------------------------------------------------------------ Save a copy, and open it
  await tab(page, 'Record').click();
  await page.waitForURL(`${base}/record`);
  await status(page, 'Ready');
  const copy = await save(page, () => menu(page, /Save a copy/), 'copy.songboard.zip');
  check(copy.length > 500000, 'Save a copy gives a file with the audio', `${copy.length} bytes`);
  const second = await fresh();
  await button(second, 'Open a project').click();
  const [chooser] = await Promise.all([
    second.waitForEvent('filechooser'),
    second.getByRole('button', { name: 'Open a file' }).click(),
  ]);
  await chooser.setFiles(file('copy.songboard.zip'));
  await second.waitForURL(`${base}/record`);
  await second.locator('.sb-track').nth(2).waitFor();
  check(
    (await trackNames(second)).join().includes('Vocals') &&
      (await second.locator('.sb-block.is-missing').count()) === 0,
    'the file opens on another profile with its audio'
  );

  const stored = (of) =>
    of.evaluate(async () => {
      const db = await new Promise((done) => {
        indexedDB.open('songboard-recordings').onsuccess = (e) => done(e.target.result);
      });
      const all = (name) =>
        new Promise((done) => {
          db.transaction(name).objectStore(name).getAll().onsuccess = (e) => done(e.target.result);
        });
      const two = (await all('recordings')).filter((r) => r.channels === 2);
      const apart = (await all('chunks')).filter((c) => c.right?.some((v, i) => v !== c.data[i]));
      return { two: two.length, apart: new Set(apart.map((c) => c.rec)).size };
    });
  const there2 = await stored(second);
  check(there2.two === 2 && there2.apart === 1, 'and the stereo file is still stereo there');
  await second.context().close();

  // ------------------------------------------------------------ Earlier versions
  await button(page, 'Tempo up').click();
  await button(page, 'Tempo up').click();
  await page.reload({ waitUntil: 'networkidle' }); // opening keeps a version
  await status(page, 'Ready');
  await menu(page, /Earlier versions/);
  const versions = page.getByRole('menu', { name: 'Earlier versions' }).getByRole('menuitem');
  await versions.first().waitFor();
  const count = await versions.count();
  await page.screenshot({ path: file('versions.png') });
  await versions.last().click();
  await page.waitForFunction(() =>
    /\(copy\)/.test(document.querySelector('.sb-projectbtn')?.textContent)
  );
  const tempo = await page.locator('.sb-tempo strong').textContent();
  check(
    count >= 2 && tempo === '120',
    'an earlier version opens as a copy',
    `${count} kept, ${tempo} BPM`
  );

  // ------------------------------------------------------------ Find missing files
  await page.evaluate(async () => {
    const db = await new Promise((done) => {
      indexedDB.open('songboard-recordings').onsuccess = (e) => done(e.target.result);
    });
    const records = await new Promise((done) => {
      db.transaction('recordings').objectStore('recordings').getAll().onsuccess = (e) =>
        done(e.target.result);
    });
    const chunks = db.transaction('chunks', 'readwrite').objectStore('chunks');
    await new Promise((done) => {
      chunks.delete(
        window.IDBKeyRange.bound([records[0].id, 0], [records[0].id, Number.MAX_SAFE_INTEGER])
      ).onsuccess = done;
    });
  });
  await page.reload({ waitUntil: 'networkidle' });
  await button(page, 'Find missing files').waitFor();
  await page.locator('.sb-block.is-missing').first().waitFor();
  check(true, 'a lost recording is shown as missing');
  await page.screenshot({ path: file('missing.png') });
  await button(page, 'Find missing files').click();
  const row = page.getByRole('dialog').locator('.sb-row').first();
  const which = await row.textContent();
  const [pick] = await Promise.all([
    page.waitForEvent('filechooser'),
    row.getByRole('button', { name: 'Choose a file' }).click(),
  ]);
  await pick.setFiles(file(/Drums/.test(which) ? 'Harbour - Drums.wav' : 'Harbour - Vocals.wav'));
  await page.waitForFunction(() => !document.querySelector('.sb-block.is-missing'));
  check(true, 'choosing the file puts it back', which);
  await page.getByRole('button', { name: 'Close' }).click();

  // ------------------------------------------------------------ Free up space
  await button(page, 'Add music').waitFor();
  const [adding] = await Promise.all([
    page.waitForEvent('filechooser'),
    button(page, 'Add music').click(),
  ]);
  await adding.setFiles(file('Long take.wav'));
  await page.locator('.sb-track').nth(3).waitFor({ timeout: 60000 });
  check(true, 'Add music takes a three-minute file as another track');
  await status(page, 'Ready');
  await button(page, 'Play').click();
  await status(page, 'Playing');
  await pause(1500);
  check((await position(page)) > 1.2, 'and it plays', String(await position(page)));
  await button(page, 'Pause').click();
  await button(page, 'Undo').click();
  await page.waitForFunction(() => document.querySelectorAll('.sb-track').length === 3);
  await menu(page, /Free up space/);
  const box = page.getByRole('dialog');
  await box.getByRole('button', { name: /Forget Undo/ }).click();
  await box.getByRole('button', { name: 'Delete for good' }).click();
  await page.waitForFunction(() =>
    document.querySelector('[role=dialog]')?.textContent.includes('nothing to delete')
  );
  const left = await page.evaluate(async () => {
    const db = await new Promise((done) => {
      indexedDB.open('songboard-recordings').onsuccess = (e) => done(e.target.result);
    });
    return new Promise((done) => {
      db.transaction('recordings').objectStore('recordings').count().onsuccess = (e) =>
        done(e.target.result);
    });
  });
  check(left === 2, 'Free up space deletes only what nothing uses', `${left} recordings left`);
  await page.screenshot({ path: file('free-space.png') });
  await box.getByRole('button', { name: 'Close' }).click();

  // ------------------------------------------------------------ Sing: loop, levels, key
  page = await fresh();
  await page.getByRole('button', { name: /Sing or play/ }).click();
  await page.waitForURL(`${base}/record`);
  await status(page, 'Ready');
  await button(page, 'Record').click();
  await status(page, 'Recording take 1');
  await pause(2500);
  await button(page, 'Stop recording').click();
  await status(page, 'Ready');
  await page.locator('.sb-keyread').click();
  await page.getByRole('menuitemradio', { name: /Find it from my first take/ }).click();
  await page
    .getByText(/Found the key|No key could be found/)
    .first()
    .waitFor();
  const said = await page
    .getByText(/Found the key|No key could be found/)
    .first()
    .textContent();
  check(true, 'the key is looked for in the first take', said);
  // Loop: four bars, then dragged to bars 2 to 3.
  await page.locator('.sb-loop').click();
  const ruler = await page.locator('.sb-ruler').boundingBox();
  const bar = ruler.width / 16;
  await page.mouse.move(ruler.x + bar * 1.5, ruler.y + ruler.height / 2);
  await page.mouse.down();
  await page.mouse.move(ruler.x + bar * 2.5, ruler.y + ruler.height / 2);
  await page.mouse.up();
  const label = await page.locator('.sb-loop').textContent();
  check(/Bars 2 to 3/.test(label), 'a drag on the ruler sets the loop', label);
  await button(page, 'Play').click();
  await status(page, 'Playing');
  const seen = [];
  for (let i = 0; i < 30; i += 1) {
    await pause(250);
    seen.push(await position(page));
  }
  const rounds = seen.filter((p, i) => i && p < seen[i - 1]).length;
  check(
    seen.every((p) => p >= 2 && p < 4) && rounds >= 1,
    'play goes round the loop',
    `bars ${Math.min(...seen)} to ${Math.max(...seen)}, ${rounds} times round in 7.5 s`
  );
  await button(page, 'Pause').click();
  await button(page, 'Record').click();
  await status(page, 'Recording take 2');
  await pause(11000); // a count-in bar and two times round, at 92 BPM
  await button(page, 'Stop recording').click();
  await status(page, 'Ready');
  await page.locator('.sb-take').nth(2).waitFor();
  const takes = await page.locator('.sb-take:not(.is-pick)').count();
  check(takes >= 3, 'each time round is kept as a take', `${takes} takes`);
  await page.screenshot({ path: file('loop-takes.png') });

  // ------------------------------------------------------------ a beat: levels, mute, solo
  page = await fresh();
  await page.getByRole('button', { name: /Play a song/ }).click();
  await page.waitForURL(`${base}/play/demo`);
  await page.locator('.lv footer strong').filter({ hasText: 'Playing' }).waitFor();
  check((await page.locator('.lv-wave').count()) === 8, 'both demo songs have four parts');
  await page.screenshot({ path: file('live-demo.png') });
  page = await fresh();
  await page.getByRole('button', { name: /Make a beat/ }).click();
  await page.waitForURL(`${base}/make`);
  await status(page, 'Playing');
  check(true, 'the starter beat opens playing');
  await page.screenshot({ path: file('demo.png') });
  await tab(page, 'Record').click();
  await page.waitForURL(`${base}/record`);
  await status(page, 'Ready');
  check((await page.locator('.sb-track').count()) === 4, 'voice, beat, bass and keys rows');
  const fader = (name) => page.getByRole('slider', { name: `Level, ${name}` });
  if (web) {
    check((await fader('Click').count()) === 0, 'the fallback shows no level faders');
  } else {
    await fader('The music').press('Home');
    await fader('Click').press('End');
    check(
      (await fader('The music').getAttribute('aria-valuenow')) === '0' &&
        (await fader('Click').getAttribute('aria-valuenow')) === '100',
      'the music and click levels move'
    );
    const flip = (name) => page.getByRole('switch', { name, exact: true });
    await flip('Hear myself').click();
    await flip('Reverb in my ears only').click();
    check(
      (await flip('Reverb in my ears only').getAttribute('aria-checked')) === 'true',
      'reverb in the ears switches on'
    );
  }
  await page.screenshot({ path: file('record-beat.png') });
  await page.getByRole('switch', { name: 'Mute Bass', exact: true }).click();
  await page.getByRole('switch', { name: 'Solo Keys', exact: true }).click();
  await tab(page, 'Mix').click();
  await page.waitForURL(`${base}/mix`);
  await page.getByRole('slider').first().waitFor();
  await page.screenshot({ path: file('mix-muted.png') });
  const kept = await page.evaluate(
    () =>
      new Promise((done) => {
        indexedDB.open('songboard-projects').onsuccess = (e) => {
          e.target.result.transaction('projects').objectStore('projects').getAll().onsuccess = (
            g
          ) => done(g.target.result.map((r) => r.doc.mix?.tracks).find(Boolean));
        };
      })
  );
  check(
    kept?.bass?.mute === true && kept?.keys?.solo === true,
    'Mix holds the mute and solo set on Record',
    JSON.stringify(kept)
  );
  check(problems.length === 0, 'no errors on the page', problems.slice(0, 5).join(' / '));
} catch (error) {
  failures.push(error.message.split('\n').slice(0, 4).join(' '));
  console.log(`FAIL  the run stopped: ${error.message}`);
  if (problems.length) console.log(problems.slice(0, 8).join('\n'));
} finally {
  await browser.close();
  server.kill();
}
console.log(
  failures.length ? `\n${failures.length} failed:\n${failures.join('\n')}` : '\nall passed'
);
process.exitCode = failures.length ? 1 : 0;
