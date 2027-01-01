/* global console, process, document, Worker, OfflineAudioContext */
/* eslint-disable no-console */
import { chromium } from 'playwright';
import { readdir } from 'node:fs/promises';
import os from 'node:os';
// Local QA only. Use the beta preview and pass a directory of 10 or more
// MUSDB-HQ songs. Each input folder must have four named stereo WAV stems.
const root = process.argv[2];
const mode = process.argv[3] || 'light';
if (!['light', 'firm', 'off'].includes(mode)) throw Error('Choose light, firm or off');
if (!root) throw Error('Pass a local directory of four-stem songs');
const all = (await readdir(root, { withFileTypes: true }))
  .filter((x) => x.isDirectory() && !x.name.startsWith('.'))
  .map((x) => x.name)
  .sort();
if (all.length < 10) throw Error('Ten songs required for five independent pairs');
const files = await readdir('.local-data/studio-beta/assets');
const assets = ['analysis.worker-', 'stretch.worker-'].map(
  (stem) => '/assets/' + files.find((x) => x.startsWith(stem))
);
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE,
  args: ['--mute-audio'],
});
try {
  for (let i = 0; i < 10; i += 2) {
    const page = await browser.newPage({ serviceWorkers: 'block' });
    try {
      await page.goto('http://127.0.0.1:4300/studio/next/play');
      const songs = all.slice(i, i + 2);
      await page.evaluate(() => {
        const el = document.createElement('input');
        el.type = 'file';
        el.multiple = true;
        el.id = 'refs';
        document.body.appendChild(el);
      });
      await page
        .locator('#refs')
        .setInputFiles(
          songs.flatMap((song) =>
            ['vocals', 'drums', 'bass', 'other'].map(
              (role) => root + '/' + song + '/' + role + '.wav'
            )
          )
        );
      // Run the built workers, then read the rendered audio. The measurement
      // uses the same onset detector and 70 ms search window as the control run.
      const result = await page.evaluate(
        async ([analysis, stretch, correction]) => {
          const run = (path, data) =>
            new Promise((resolve, reject) => {
              const w = new Worker(path, { type: 'module' });
              w.onmessage = ({ data }) => {
                w.terminate();
                if (data.error) reject(Error(data.error));
                else resolve(data);
              };
              w.onerror = (e) => reject(Error(e.message));
              w.postMessage(data);
            });
          const sr = 48000,
            ctx = new OfflineAudioContext(2, 1, sr);
          async function prepare(offset, target) {
            let sum, drums;
            for (let i = 0; i < 4; i++) {
              const audio = await ctx.decodeAudioData(
                await document.querySelector('#refs').files[offset + i].arrayBuffer()
              );
              if (!sum) sum = new Float32Array(audio.length);
              for (let c = 0; c < 2; c++) {
                const a = audio.getChannelData(c);
                for (let k = 0; k < a.length; k++) sum[k] += a[k] * 0.5;
              }
              if (i === 1) drums = [audio.getChannelData(0), audio.getChannelData(1)];
            }
            const { result } = await run(analysis, {
              id: 1,
              channels: [sum],
              sampleRate: sr,
              drums,
            });
            const { bpm, downbeat } = result;
            if (!bpm) throw Error('No tempo');
            target ??= bpm;
            const start = Math.round((downbeat * sr * bpm) / target);
            const count = Math.ceil(((start + sr * 63) * target) / bpm);
            const data = (
              await run(stretch, {
                rate: sr,
                bpm,
                target,
                pitch: 0,
                treatment: {
                  attack: true,
                  natural: correction === 'light',
                  focused: correction !== 'firm',
                  hits: correction !== 'firm',
                  grid: correction === 'off' ? null : downbeat,
                },
                channels: drums.map((x) => x.slice(0, count)),
              })
            ).out;
            if (data[0].length < start + 60 * sr) throw Error('Insufficient length');
            const envelope = [];
            let last = 0;
            for (let at = start; at < start + 60 * sr; at += 96) {
              let sum = 0;
              for (const channel of data)
                for (let j = at; j < at + 96; j++) {
                  const dx = channel[j] - (channel[j - 1] || 0);
                  sum += dx * dx;
                }
              const rms = Math.sqrt(sum);
              envelope.push(Math.max(0, rms - last));
              last = rms;
            }
            const threshold =
              envelope.slice().sort((a, b) => a - b)[Math.floor(0.99 * envelope.length)] * 0.1;
            const hits = [];
            for (let beat = 60000 / target; beat < 59900; beat += 60000 / target) {
              const k = Math.round(beat / 2);
              let p = k;
              for (let j = k - 35; j <= k + 35; j++) if (envelope[j] > envelope[p]) p = j;
              hits.push(envelope[p] > threshold ? 2 * p - beat : null);
            }
            return { bpm, downbeat, hits };
          }
          const a = await prepare(0),
            b = await prepare(4, a.bpm);
          const gaps = a.hits
            .flatMap((v, j) => (v == null || b.hits[j] == null ? [] : [Math.abs(v - b.hits[j])]))
            .sort((x, y) => x - y);
          return {
            bpms: [a.bpm, b.bpm],
            downbeats: [a.downbeat, b.downbeat],
            matched: gaps.length,
            opportunities: a.hits.length,
            within15: gaps.filter((x) => x <= 15).length,
            medianMs: gaps[Math.floor(gaps.length / 2)],
            p90Ms: gaps[Math.floor(gaps.length * 0.9)],
            offsets: [a, b].map((s) => {
              const hits = s.hits.filter((x) => x != null).sort((a, b) => a - b);
              return hits[Math.floor(hits.length / 2)];
            }),
          };
        },
        [...assets, mode]
      );
      console.log(JSON.stringify({ songs, load: os.loadavg()[0], ...result }));
      if (result.matched < 10 || !(result.medianMs <= 15)) process.exitCode = 1;
    } catch (e) {
      process.exitCode = 1;
      console.error('Error:', i, e.message.slice(0, 160));
    } finally {
      await page.close();
    }
  }
} finally {
  await browser.close();
}
