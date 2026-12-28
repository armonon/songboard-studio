// The master chain in the engine, in installed Chrome: what the worklet plays after the master
// level, the Finish limiter and the loudness meter is what the export's offline render writes,
// and the meter reads the same in both. Generated audio; muted.
//   CHROMIUM_EXECUTABLE=... node wasm/engine/test/chrome-master.mjs
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { loadavg, cpus } from 'node:os';

const PORT = 4464;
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
    const from = (path) => import(/* @vite-ignore */ `/src/studio-next/${path}`);
    const [player, plans, effects, render, direct, host] = await Promise.all(
      [
        'engine/enginePlayer.js',
        'mix/plan.js',
        'mix/effects.js',
        'mix/engineRender.js',
        'engine/directEngine.js',
        'engine/engineHost.js',
      ].map(from)
    );
    const rate = 48000;
    const seconds = 8;
    const wave = (hz, level) =>
      Float32Array.from(
        { length: seconds * rate },
        (_, i) =>
          level * Math.sin((2 * Math.PI * hz * i) / rate) * (Math.floor(i / 12000) % 2 ? 0.35 : 1)
      );
    const sources = {
      a: { l: wave(220, 0.5), r: wave(220, 0.5) },
      b: { l: wave(523, 0.4), r: wave(523, 0.4) },
    };
    const track = (id, chain) => ({ id, level: 0, pan: 0, mute: false, solo: false, chain });
    const plan = plans.buildPlan(
      {
        tempo: 120,
        master: { level: -3 },
        tracks: [
          track('a', [effects.newEffect('squash')]),
          track('b', [effects.newEffect('echo')]),
        ],
      },
      { finish: { ceilingDb: -1, gainDb: 9 } }
    );

    // Live: the worklet, its own output captured after the master chain.
    let engine;
    const context = new AudioContext({ sampleRate: rate });
    let state = null;
    const errors = [];
    const live = await player.createEnginePlayer({
      sampleRate: rate,
      onState: (s) => (state = s),
      onError: (e) => errors.push(String(e)),
      start: async () => {
        engine = await host.createEngineHost(context, { tracks: 32 });
        engine.node.connect(context.destination);
        return { context, host: engine };
      },
    });
    const wait = (s) => new Promise((done) => setTimeout(done, s * 1000));
    live.load(sources);
    live.setPlan(plan);
    await live.idle();
    await context.resume();
    await wait(0.3);
    const taken = engine.capture(engine.mirror()[1] + 2400, (seconds + 1) * rate);
    await live.play(0);
    const got = await taken;
    await wait(2);
    const liveLoudness = state.loudness;
    live.dispose();

    // Offline: the export's render, and the same player in this thread for its meter.
    const bytes = await host.fetchEngineBytes();
    const file = await render.renderPlanEngine(bytes.slice(0), rate, sources, plan, {
      frames: seconds * rate,
    });
    const own = await direct.createDirectEngine(bytes.slice(0), { sampleRate: rate, tracks: 32 });
    let offState = null;
    const off = await player.createEnginePlayer({
      sampleRate: rate,
      onState: (s) => (offState = s),
      start: async () => ({ context: {}, host: own }),
      timers: false,
    });
    off.load(sources);
    off.setPlan(plan);
    off.play(0);
    await off.idle();
    own.render((seconds + 2) * rate);
    off.report();

    // Both start where their sound does.
    const first = (x) => x.findIndex((v) => v !== 0);
    const start = first(got.left) - first(file.l);
    let worst = 0;
    let top = 0;
    const length = seconds * rate - 4800;
    for (let i = 0; i < length; i += 1) {
      worst = Math.max(
        worst,
        Math.abs(got.left[start + i] - file.l[i]),
        Math.abs(got.right[start + i] - file.r[i])
      );
      top = Math.max(top, Math.abs(file.l[i]));
    }
    return {
      errors,
      start,
      top,
      differenceDb: 20 * Math.log10(worst + 1e-20),
      compared: length / rate,
      live: liveLoudness,
      offline: offState.loudness,
    };
  });
  console.log(JSON.stringify(result));
  failed = !(
    !result.errors.length &&
    result.start >= 0 &&
    result.top > 0.3 &&
    result.top <= 0.8913 &&
    result.differenceDb < -100 &&
    Math.abs(result.live.integrated - result.offline.integrated) < 0.1
  );
} finally {
  await browser.close();
  await server.close();
}
console.log(`load average after: ${load()}`);
console.log(failed ? 'FAIL' : 'PASS');
process.exit(failed ? 1 : 0);
