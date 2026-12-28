// The Record screen's recorder over the engine in installed Chrome, on top of the real
// browser recorder. The "microphone" is the engine's output and a click from Web Audio (as
// the screen's beat is), both through a delay. After the timing check, a click played on the
// beat must be found in the take where `shift` says. Generated audio; output muted.
//   CHROMIUM_EXECUTABLE=... node wasm/engine/test/chrome-recorder.mjs
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { loadavg, cpus } from 'node:os';

const PORT = 4461;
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
let failed = false;
try {
  const page = await browser.newPage();
  page.on('pageerror', (error) => console.log(String(error)));
  await page.goto(`http://localhost:${PORT}/`);
  for (const delay of [0.0213, 0.0873]) {
    const result = await page.evaluate(async (delaySeconds) => {
      const [recorderModule, hostModule] = await Promise.all([
        import('/src/studio-next/engine/engineRecorder.js'),
        import('/src/studio-next/engine/engineHost.js'),
      ]);
      const context = new AudioContext({ sampleRate: 48000 });
      await context.resume();
      const output = context.createGain(); // what would leave the speakers
      const loop = context.createDelay(0.5);
      loop.delayTime.value = delaySeconds;
      const microphone = context.createMediaStreamDestination();
      output.connect(loop).connect(microphone);
      const recorder = recorderModule.createEngineRecorder(context, {
        host: async () => {
          const host = await hostModule.createEngineHost(context, { tracks: 4 });
          host.node.connect(output);
          host.node.connect(context.destination);
          return host;
        },
        media: {
          getUserMedia: async () => microphone.stream.clone(),
          enumerateDevices: async () => [],
        },
      });
      const wait = (s) => new Promise((resolve) => setTimeout(resolve, s * 1000));
      await recorder.open();
      await wait(0.3);
      await recorder.check();
      const timing = recorder.state.timing;
      // As the screen does it: start, then the beat in the same breath, after a count-in.
      const countIn = 1;
      const id = await recorder.start({
        project: 'proof',
        meta: { from: 1, bpm: 120, shift: (timing.ms ?? 0) / 1000 },
        countIn,
      });
      const click = context.createBuffer(1, 480, 48000);
      click.getChannelData(0).fill(0.8, 0, 48);
      const voice = context.createBufferSource();
      voice.buffer = click;
      voice.connect(output);
      voice.start(context.currentTime + countIn + 0.5);
      await wait(countIn + 1.2);
      const take = await recorder.stop();
      const at = take.data.findIndex((v) => Math.abs(v) > 0.2);
      const stored = await recorder.samples(id);
      await recorder.forget(id);
      recorder.close();
      await context.close();
      return {
        timing,
        offMs: ((at - take.shift * 48000 - 24000) / 48000) * 1000,
        wave: recorder.state.wave.length,
        storedAll: stored?.length === take.data.length,
      };
    }, delay);
    const ok =
      result.timing.phase === 'measured' &&
      Math.abs(result.offMs) < 15 &&
      result.wave > 10 &&
      result.storedAll;
    failed ||= !ok;
    console.log(
      `loop delay ${delay * 1000} ms: check says ${result.timing.ms} ms; a click half a second ` +
        `in is ${result.offMs.toFixed(1)} ms from its place after the shift (limit 15); ` +
        `${result.wave} wave values; stored in full: ${result.storedAll}; ${ok ? 'ok' : 'FAIL'}`
    );
  }
} finally {
  await browser.close();
  await server.close();
}
console.log(`load average after: ${load()}`);
console.log(failed ? 'FAIL' : 'PASS');
process.exit(failed ? 1 : 0);
