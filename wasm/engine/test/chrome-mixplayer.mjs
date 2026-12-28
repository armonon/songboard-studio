// The engine player under Mix's calls in installed Chrome: it plays a plan through the worklet,
// reports the playhead, peaks and gain reduction, loops, and stops. Generated audio; muted.
//   CHROMIUM_EXECUTABLE=... node wasm/engine/test/chrome-mixplayer.mjs
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { loadavg, cpus } from 'node:os';

const PORT = 4462;
const server = await createServer({
  server: { port: PORT, strictPort: true, open: false, hmr: false },
  logLevel: 'error',
});
await server.listen();
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE || undefined,
  args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'],
});
const load = () =>
  loadavg()
    .map((v) => v.toFixed(1))
    .join(', ');
console.log(`Chrome ${browser.version()}, ${cpus()[0].model}, load average before: ${load()}`);
let failed;
try {
  const page = await browser.newPage();
  page.on('pageerror', (error) => console.log(String(error)));
  await page.goto(`http://localhost:${PORT}/`);
  const result = await page.evaluate(async () => {
    const [{ createEnginePlayer }, { buildPlan }, { newEffect }] = await Promise.all([
      import('/src/studio-next/engine/enginePlayer.js'),
      import('/src/studio-next/mix/plan.js'),
      import('/src/studio-next/mix/effects.js'),
    ]);
    const states = [];
    const errors = [];
    const player = await createEnginePlayer({
      sampleRate: 48000,
      onState: (state) => states.push(state),
      onError: (error) => errors.push(String(error)),
    });
    const tone = Float32Array.from(
      { length: 96000 },
      (_, i) => 0.4 * Math.sin((2 * Math.PI * 220 * i) / 48000)
    );
    const chain = [newEffect('squash', { startsAt: -40, ratio: 8 })];
    player.load({ beat: { l: tone, r: tone, loop: 72000 } });
    player.setPlan(
      buildPlan({
        tempo: 120,
        master: { level: 0 },
        tracks: [{ id: 'beat', level: 0, pan: 0, mute: false, solo: false, chain }],
      })
    );
    const wait = (s) => new Promise((resolve) => setTimeout(resolve, s * 1000));
    player.loop(true);
    await player.play(0);
    await wait(3.5);
    const looped = states.at(-1);
    player.stop();
    await wait(0.3);
    const stopped = states.at(-1);
    player.dispose();
    return {
      errors,
      playing: looped.playing,
      frame: looped.frame,
      peak: looped.peak,
      pulling: Object.values(looped.tracks.beat.readings)[0],
      stopped: !stopped.playing,
    };
  });
  const ok =
    !result.errors.length &&
    result.playing &&
    result.frame < 72000 &&
    result.peak > 0.02 &&
    Math.abs(result.pulling) > 1 &&
    result.stopped;
  failed = !ok;
  console.log(JSON.stringify(result));
} finally {
  await browser.close();
  await server.close();
}
console.log(`load average after: ${load()}`);
console.log(failed ? 'FAIL' : 'PASS');
process.exit(failed ? 1 : 0);
