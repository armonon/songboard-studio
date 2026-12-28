/* global console, window, performance, AudioContext, setTimeout -- some of it runs in the page */
/* eslint-disable no-console */
// In Chrome (muted, a fake microphone), on a server of this Mac only: the engine started again
// from the file with the amp models. Times the gap, and checks that a project with a model
// plays and records. The model is a tiny network with made-up weights; nothing is listened to.
//   node src/studio-next/engine/tools/chrome-models.mjs
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { HEADERS } from '../../app/headers.js';
import { chromePath, repoRoot } from '../../mock/tools/browser.mjs';

let failed = 0;
const check = (ok, what, detail = '') => {
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${what}${detail ? `: ${detail}` : ''}`);
};

const server = await createServer({
  configFile: path.join(repoRoot, 'vite.config.studio.js'),
  // Isolated as the build is; its content policy would stop the dev server's own scripts.
  server: {
    host: '127.0.0.1',
    port: 4470,
    headers: Object.fromEntries(
      Object.entries(HEADERS).filter(([name]) => name.startsWith('Cross-Origin'))
    ),
  },
  logLevel: 'error',
});
await server.listen();
const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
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
  `${os.cpus()[0].model}, Chrome ${browser.version()}, load ${os.loadavg().map((n) => n.toFixed(1))}`
);

try {
  const context = await browser.newContext();
  await context.grantPermissions(['microphone']);
  const page = await context.newPage();
  const problems = [];
  const asked = [];
  page.on('pageerror', (e) => problems.push(String(e)));
  page.on('request', (r) => asked.push(r.url()));
  await page.goto(`${origin}/@fs${repoRoot}/src/studio-next/cloud/backend.md`);
  const modelFiles = () =>
    asked.filter((u) => /engine-models\.wasm(\?|$)/.test(u) && !/\?(url|import)/.test(u)).length;

  await page.evaluate(async (root) => {
    const from = (file) => import(/* @vite-ignore */ `/@fs${root}/src/studio-next/engine/${file}`);
    const [players, recorders] = await Promise.all(
      ['enginePlayer.js', 'engineRecorder.js'].map(from)
    );
    let seed = 5;
    const next = () =>
      ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296 - 0.5) / 2;
    const model = {
      head: JSON.stringify({
        version: '0.5.4',
        architecture: 'LSTM',
        config: { input_size: 1, hidden_size: 3, num_layers: 1 },
        sample_rate: 48000,
        weights: [],
      }),
      weights: Float32Array.from({ length: 70 }, next),
    };
    const amp = { type: 20, params: {} };
    const plan = (racks) => ({
      bpm: 120,
      masterDb: 0,
      monitorDb: 0,
      tracks: [{ id: 'g', audible: true, levelDb: 0, pan: 0, racks }],
    });
    const tone = (seconds) =>
      Float32Array.from(
        { length: seconds * 48000 },
        (_, i) => 0.3 * Math.sin((2 * Math.PI * 220 * i) / 48000)
      );
    window.kit = {
      players,
      recorders,
      models: async (ids) => Object.fromEntries(ids.map((id) => [id, model])),
      amp: plan([{ key: 'a', ...amp }]),
      model: plan([{ type: 22, key: 'a', params: {}, model: 'm', or: amp }]),
      audio: { g: { l: tone(20), r: tone(20) } },
      wait: (ms) => new Promise((done) => setTimeout(done, ms)),
    };
  }, repoRoot);

  /** One player: the model added while playing or while stopped, then played. */
  const round = (whilePlaying) =>
    page.evaluate(async (playingThen) => {
      const { players, models, amp, model, audio, wait } = window.kit;
      let state = {};
      const errors = [];
      const player = await players.createEnginePlayer({
        sampleRate: 48000,
        models,
        onState: (s) => (state = s),
        onError: (e) => errors.push(e.message),
      });
      player.load(audio);
      player.setPlan(amp);
      await player.idle();
      let held = null;
      let stillPlaying = null;
      if (playingThen) {
        await player.play(0);
        await wait(800);
        player.setPlan(model);
        await player.idle();
        await wait(300);
        held = state.held;
        stillPlaying = state.playing && state.peak > 0;
      }
      const from = performance.now();
      if (playingThen) player.stop();
      else player.setPlan(model);
      await player.idle();
      const gap = performance.now() - from;
      await player.play(0);
      await wait(700);
      const played = { playing: state.playing, frame: state.frame, peak: state.peak };
      player.stop();
      await player.idle();
      player.dispose();
      return { gap, held, stillPlaying, played, errors };
    }, whilePlaying);

  const before = modelFiles();
  for (const whilePlaying of [false, true]) {
    const gaps = [];
    let good = true;
    let last;
    for (let i = 0; i < 5; i += 1) {
      last = await round(whilePlaying);
      gaps.push(last.gap);
      good &&=
        !last.errors.length &&
        last.played.playing &&
        last.played.frame > 20000 &&
        last.played.peak > 0.001 &&
        (!whilePlaying || (last.held && last.stillPlaying));
    }
    check(
      good,
      whilePlaying
        ? 'added while playing: it goes on with the built-in amp, and after Stop plays the model'
        : 'added while stopped: it plays the model',
      JSON.stringify(good ? last.played : last)
    );
    console.log(
      `      gap with the sound stopped, 5 runs, ms: ${gaps.map((g) => g.toFixed(0)).join(', ')}`
    );
  }
  check(
    before === 0 && modelFiles() > 0,
    'the larger file is asked for only when a model is there'
  );

  const take = await page.evaluate(async () => {
    const { recorders, models, model, wait } = window.kit;
    const context = new AudioContext({ sampleRate: 48000 });
    const errors = [];
    const recorder = recorders.createEngineRecorder(context, {
      models,
      onError: (e) => errors.push(e.message),
    });
    recorder.setMonitorChain(model.tracks[0].racks);
    await recorder.open();
    recorder.setHear(true);
    await wait(300);
    const latency = recorder.monitorFrames();
    await recorder.start({ project: 'p', meta: { from: 1, bpm: 120, shift: 0 } });
    await wait(1500);
    const result = await recorder.stop();
    recorder.close();
    await context.close();
    return {
      errors,
      latency,
      seconds: result?.seconds,
      gaps: result?.gaps,
      peak: result ? result.data.reduce((m, v) => Math.max(m, Math.abs(v)), 0) : 0,
    };
  });
  check(
    !take.errors.length && take.seconds > 1 && take.peak > 0.01 && take.latency === 32,
    'a take is recorded while the microphone is heard through the model',
    JSON.stringify(take)
  );
  check(problems.length === 0, 'no errors on the page', problems.slice(0, 5).join(' / '));
} catch (error) {
  failed += 1;
  console.log(`FAIL  the run stopped: ${error.message.split('\n').slice(0, 6).join(' ')}`);
} finally {
  await browser.close();
  await server.close();
}
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
