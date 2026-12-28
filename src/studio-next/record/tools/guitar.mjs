/* global console, window, document, indexedDB, setTimeout, fetch -- some of it runs in the page */
/* eslint-disable no-console */
// The guitar card on Record, in the studio build in Chrome, with a steady 220 Hz tone as its
// microphone (muted): with "Hear myself" on, the amp adds overtones to what is heard and
// switching it off takes them away; the stored take holds the tone alone. Build first:
//   npx vite build --config vite.config.studio.js
//   node src/studio-next/record/tools/guitar.mjs <folder>
import { Buffer } from 'node:buffer';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { chromium } from 'playwright';
import { chromePath, repoRoot } from '../../mock/tools/browser.mjs';

const out = process.argv[2];
if (!out) throw new Error('name a folder');
await mkdir(out, { recursive: true });
let failed = 0;
const check = (ok, what, detail = '') => {
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${what}${detail ? `: ${detail}` : ''}`);
};

const port = Number(process.env.STUDIO_PORT) || 4543 + (Number(process.env.STUDIO_PORT_SHIFT) || 0);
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
// Two seconds of tone, a whole number of cycles, which Chrome loops as the microphone.
const tone = path.resolve(out, 'tone.wav');
const samples = 96000;
const wav = Buffer.alloc(44 + samples * 2);
wav.write('RIFF', 0);
wav.writeUInt32LE(36 + samples * 2, 4);
wav.write('WAVEfmt ', 8);
wav.writeUInt32LE(16, 16);
wav.writeUInt16LE(1, 20);
wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(48000, 24);
wav.writeUInt32LE(96000, 28);
wav.writeUInt16LE(2, 32);
wav.writeUInt16LE(16, 34);
wav.write('data', 36);
wav.writeUInt32LE(samples * 2, 40);
for (let i = 0; i < samples; i += 1)
  wav.writeInt16LE(Math.round(8000 * Math.sin((2 * Math.PI * 220 * i) / 48000)), 44 + i * 2);
await writeFile(tone, wav);

const browser = await chromium.launch({
  executablePath: chromePath(),
  args: [
    '--mute-audio',
    '--autoplay-policy=no-user-gesture-required',
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
    `--use-file-for-fake-audio-capture=${tone}`,
  ],
});
console.log(
  `${os.cpus()[0].model}, Chrome ${browser.version()}, load ${os.loadavg().map((n) => n.toFixed(1))}`
);
try {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    // For the listening script below, which the page's own policy would refuse.
    bypassCSP: true,
  });
  await context.grantPermissions(['microphone']);
  // Whatever goes to the speakers is also listened to here.
  await context.addInitScript(() => {
    const ears = [];
    const connect = window.AudioNode.prototype.connect;
    window.AudioNode.prototype.connect = function (to, ...rest) {
      if (to === this.context.destination) {
        const ear = this.context.createAnalyser();
        ear.fftSize = 32768;
        ear.smoothingTimeConstant = 0;
        connect.call(this, ear);
        ears.push(ear);
        // And every sample of it, for clicks.
        const context = this.context;
        context.tap ||= context.audioWorklet
          .addModule(
            window.URL.createObjectURL(
              new window.Blob(
                [
                  "registerProcessor('tap', class extends AudioWorkletProcessor { process(i) { this.port.postMessage(i[0][0] ? i[0][0].slice() : new Float32Array(128)); return true; } });",
                ],
                { type: 'text/javascript' }
              )
            )
          )
          .then(() => {
            const tap = new window.AudioWorkletNode(context, 'tap');
            const id = (window.contexts = (window.contexts || 0) + 1);
            tap.port.onmessage = (e) => window.taken && (window.taken[id] ||= []).push(e.data);
            connect.call(tap, context.destination);
            return tap;
          });
        context.tap.then((tap) => connect.call(this, tap));
      }
      return connect.call(this, to, ...rest);
    };
    window.loudness = (hz) => {
      let best = -200;
      for (const ear of ears) {
        const bins = new Float32Array(ear.frequencyBinCount);
        ear.getFloatFrequencyData(bins);
        const at = Math.round((hz * ear.fftSize) / ear.context.sampleRate);
        for (let i = at - 2; i <= at + 2; i += 1) best = Math.max(best, bins[i]);
      }
      return best;
    };
  });
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', (e) => problems.push(String(e)));
  const button = (name) => page.getByRole('button', { name, exact: true });
  const flip = (name) => page.getByRole('switch', { name, exact: true }).click();
  const ready = () =>
    page.waitForFunction(() => {
      const record = document.querySelector('.sb-record');
      return record && !record.disabled;
    });
  /** The tone and its third overtone in what is heard, after it has settled. */
  const heard = async () => {
    await page.waitForTimeout(1500);
    const [tone, over] = await page.evaluate(() => [window.loudness(220), window.loudness(660)]);
    return { tone, over, ratio: over - tone };
  };
  /** Starts keeping what is heard; the returned call gives it, and where it is in samples. */
  const take = async () => {
    await page.evaluate(() => (window.taken = {}));
    return {
      at: () =>
        page.evaluate(
          () => Math.max(0, ...Object.values(window.taken).map((parts) => parts.length)) * 128
        ),
      stop: async () => {
        const data = await page.evaluate(() => {
          const loud = (parts) => parts.reduce((m, p) => m + p.reduce((a, v) => a + v * v, 0), 0);
          const parts = Object.values(window.taken).sort((a, b) => loud(b) - loud(a))[0] ?? [];
          window.taken = null;
          return parts.flatMap((p) => [...p]);
        });
        return data;
      },
    };
  };
  const pick = async (sound) => {
    await page.locator('.sb-soundbox').click();
    await page.getByRole('menuitemradio', { name: sound, exact: true }).click();
  };
  const SOUNDS = ['Clean', 'Crunch', 'Lead', 'Bass'];
  const HARMONICS = [220, 440, 660, 880, 1100, 1320];
  /** Level and overtones (against the tone) of what is heard now. */
  const measure = async () => {
    await page.waitForTimeout(2000);
    const kept = await take();
    await page.waitForTimeout(1000);
    const data = await kept.stop();
    const level = 10 * Math.log10(data.reduce((a, v) => a + v * v, 0) / data.length + 1e-20);
    const bins = await page.evaluate((hz) => hz.map((f) => window.loudness(f)), HARMONICS);
    return { level, over: bins.slice(1).map((v) => Math.max(-80, v - bins[0])) };
  };
  /** Sounds are changed under the playing; a click is a step or a hole the sounds do not have. */
  const switching = async (what) => {
    const kept = await take();
    const marks = [];
    await page.waitForTimeout(1500);
    for (const sound of ['Crunch', 'Lead', 'Bass', 'Clean']) {
      marks.push(await kept.at());
      await pick(sound);
      await page.waitForTimeout(1500);
    }
    const data = await kept.stop();
    const window10 = 480;
    const stretch = (from, to) => {
      let step = 0;
      let hole = Infinity;
      for (let i = from + 1; i < to; i += 1) step = Math.max(step, Math.abs(data[i] - data[i - 1]));
      for (let i = from; i + window10 <= to; i += window10) {
        let sum = 0;
        for (let k = i; k < i + window10; k += 1) sum += data[k] * data[k];
        hole = Math.min(hole, Math.sqrt(sum / window10));
      }
      return { step, hole };
    };
    const rows = marks.map((mark, n) => {
      const end = marks[n + 1] ?? data.length;
      const before = stretch(mark - 43200, mark - 4800);
      const after = stretch(end - 33600, end - 4800);
      const during = stretch(mark, end - 33600);
      return {
        step: during.step / Math.max(before.step, after.step),
        hole: during.hole / Math.min(before.hole, after.hole),
      };
    });
    check(
      data.length > 200000 && rows.every((r) => r.step < 1.3 && r.hole > 0.5),
      `no click when the sound changes ${what}`,
      rows.map((r) => `step x${r.step.toFixed(2)} quietest x${r.hole.toFixed(2)}`).join(', ')
    );
  };
  const say = (h) => `220 Hz ${h.tone.toFixed(0)} dB, 660 Hz ${h.over.toFixed(0)} dB`;

  await page.goto(base, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: /Sing or play/ }).click();
  await ready();
  await button('Add a track').click();
  await page.getByRole('menuitem', { name: /Guitar/ }).click();
  await ready();
  await flip('Hear myself');
  await page.getByRole('slider', { name: 'Gain' }).press('End');
  const on = await heard();
  check(on.tone > -80, 'the guitar is heard while playing', say(on));
  await flip('Amp');
  const off = await heard();
  check(on.ratio - off.ratio > 10, 'the amp is in what is heard', `${say(on)}; off: ${say(off)}`);
  await flip('Amp');
  const found = {};
  for (const sound of SOUNDS) {
    await pick(sound);
    found[sound] = await measure();
    console.log(
      `      ${sound}: ${found[sound].level.toFixed(1)} dB; overtones 2 to 6: ${found[sound].over.map((v) => v.toFixed(0)).join(' ')} dB`
    );
  }
  const same = SOUNDS.flatMap((a, i) => SOUNDS.slice(i + 1).map((b) => [a, b])).filter(
    ([a, b]) =>
      // Two Sounds may be equally loud; they are the same only if the overtones match too.
      Math.abs(found[a].level - found[b].level) < 1 &&
      found[a].over.every((v, i) => Math.abs(v - found[b].over[i]) < 6)
  );
  check(
    !same.length,
    'each sound differs from the others in level or in overtones',
    same.map((pair) => pair.join(' = ')).join(', ')
  );
  await pick('Clean');
  await page.waitForTimeout(1500);
  await switching('while playing');
  await button('Record').click();
  await page.waitForTimeout(12000);
  await button('Stop recording').click();
  await ready();
  await page.waitForTimeout(1000);
  /** The stored take's third overtone against its tone, in dB. */
  const stored = await page.evaluate(async () => {
    const db = await new Promise((done) => {
      indexedDB.open('songboard-recordings').onsuccess = (e) => done(e.target.result);
    });
    const chunks = await new Promise((done) => {
      db.transaction('chunks').objectStore('chunks').getAll().onsuccess = (e) =>
        done(e.target.result);
    });
    chunks.sort((a, b) => a.i - b.i);
    const all = chunks.flatMap((c) => [...c.data]);
    const data = all.slice(Math.floor(all.length / 2), Math.floor(all.length / 2) + 48000);
    const at = (hz) => {
      let re = 0;
      let im = 0;
      for (let i = 0; i < data.length; i += 1) {
        const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / data.length);
        re += w * data[i] * Math.cos((2 * Math.PI * hz * i) / 48000);
        im += w * data[i] * Math.sin((2 * Math.PI * hz * i) / 48000);
      }
      return 20 * Math.log10(Math.hypot(re, im) + 1e-12);
    };
    return { tone: at(220), ratio: at(660) - at(220), length: data.length };
  });
  check(
    stored.length === 48000 && stored.ratio < -40,
    'the stored take is the tone as played',
    `660 Hz is ${stored.ratio.toFixed(0)} dB from 220 Hz`
  );
  // The same on playback of the take, from the start, with nothing heard from the input.
  await page.reload({ waitUntil: 'networkidle' });
  await ready();
  const beat = page.getByRole('switch', { name: 'Mute Beat', exact: true });
  if (await beat.count()) await beat.click();
  await page.locator('.sb-track-name').filter({ hasText: 'Guitar' }).click();
  await button('Play').click();
  await page.waitForTimeout(500);
  await switching('during playback');
  await page.screenshot({ path: `${out}/guitar.png` });
  check(!problems.length, 'no errors on the page', problems.join('; '));
} finally {
  await browser.close();
  server.kill();
}
console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exitCode = failed ? 1 : 0;
