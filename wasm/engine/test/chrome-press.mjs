// From a press of a pad or a key to the sound, in samples, through the engine Make plays
// with, in installed Chrome. The press is the same call the screen makes; the browser's own
// handling of a click or a keystroke before that is not in it. Muted; the instruments' own
// sounds.
//   CHROMIUM_EXECUTABLE=... node wasm/engine/test/chrome-press.mjs
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { loadavg, cpus } from 'node:os';

const PORT = 4465;
const PRESSES = 40;
const server = await createServer({
  server: {
    port: PORT,
    strictPort: true,
    open: false,
    hmr: false,
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
  },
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
  const result = await page.evaluate(async (presses) => {
    const from = (path) => import(/* @vite-ignore */ `/src/studio-next/${path}`);
    const [make, projects, hosts] = await Promise.all(
      ['make/engineSound.js', 'make/project.js', 'engine/engineHost.js'].map(from)
    );
    const context = new AudioContext({ latencyHint: 'interactive' });
    let host;
    const sound = await make.createEngineSound(context, {
      host: async (...args) => (host = await hosts.createEngineHost(...args)),
    });
    const project = projects.newProject();
    sound.apply(project);
    await context.resume();
    const wait = (s) => new Promise((done) => setTimeout(done, s * 1000));
    await wait(1);
    const rate = context.sampleRate;
    const out = {
      rate,
      shared: host.sharedMemory,
      baseLatency: context.baseLatency,
      outputLatency: context.outputLatency,
      engineLatency: host.mirror()[6],
      tracks: {},
    };
    for (const track of project.tracks) {
      const engineFrames = [];
      const heard = [];
      for (let i = 0; i < presses; i += 1) {
        await wait(0.3 + Math.random() * 0.01); // at no particular place in a callback
        const start = host.mirror()[1] + 1024;
        const taken = host.capture(start, rate / 2);
        await wait(0.1);
        const note = track.kind === 'beat' ? 0 : 57;
        const stamp = context.getOutputTimestamp();
        const now = performance.now();
        const read = host.mirror()[1];
        sound.press(track, note, 1);
        const got = await taken;
        sound.release(track, note);
        const onset = got.left.findIndex((v, n) => Math.abs(v) + Math.abs(got.right[n]) > 1e-4);
        if (onset < 0) continue;
        const frame = got.startFrame + onset;
        engineFrames.push(frame - read);
        // The frame leaving the device as the press was made, by the browser's own account.
        const playing = stamp.contextTime * rate + ((now - stamp.performanceTime) * rate) / 1000;
        heard.push(Math.round(host.origin() + frame - playing));
      }
      const sorted = (a) => [...a].sort((x, y) => x - y);
      const spread = (a) => {
        const s = sorted(a);
        return s.length ? { least: s[0], middle: s[s.length >> 1], most: s[s.length - 1] } : null;
      };
      out.tracks[track.id] = {
        heardOf: engineFrames.length,
        engine: spread(engineFrames),
        toOutput: spread(heard),
      };
    }
    sound.close();
    return out;
  }, PRESSES);
  console.log(JSON.stringify(result, null, 1));
  failed = !Object.values(result.tracks).every((t) => t.heardOf === PRESSES && t.engine.least >= 0);
} finally {
  await browser.close();
  await server.close();
}
console.log(`load average after: ${load()}`);
console.log(failed ? 'FAIL' : 'PASS');
process.exit(failed ? 1 : 0);
