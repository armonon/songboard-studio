// Recording through the live worklet in installed Chrome. The engine's output is wired back
// into its own input through a delay node, the timing check measures that loop, and a click
// recorded afterwards must land on the grid. Generated audio only; output is muted.
//   CHROMIUM_EXECUTABLE=... node wasm/engine/test/chrome-record.mjs
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { loadavg, cpus } from 'node:os';

const PORT = 4460;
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
  await page.goto(`http://localhost:${PORT}/`);
  // Three delays of the loop, standing for three device buffer conditions.
  for (const delay of [0.005, 0.0213, 0.0873]) {
    const result = await page.evaluate(async (delaySeconds) => {
      const [hostModule, captureModule, protocol] = await Promise.all([
        import('/src/studio-next/engine/engineHost.js'),
        import('/src/studio-next/engine/engineCapture.js'),
        import('/src/studio-next/engine/engineProtocol.js'),
      ]);
      const context = new AudioContext({ sampleRate: 48000 });
      await context.resume();
      const host = await hostModule.createEngineHost(context, { tracks: 4 });
      host.node.connect(context.destination);
      const loop = context.createDelay(0.5);
      loop.delayTime.value = delaySeconds;
      host.node.connect(loop).connect(host.node);
      const errors = [];
      // An effect made in the worklet, on an empty track, while the rest runs.
      host.post({ type: 'rackCreate', handle: 0, rackType: 6, params: [], bypass: false });
      host.send([protocol.command(0, protocol.CMD.insertSet, 1, 0, protocol.FX.rack, 0)]);
      const capture = captureModule.createEngineCapture({ host, rate: context.sampleRate });
      const wait = (s) => new Promise((resolve) => setTimeout(resolve, s * 1000));
      await wait(0.3);
      const offset = await capture.measure(wait);
      let worst = null;
      let found = 0;
      let lost = null;
      if (offset !== null) {
        capture.start({ beat: 4, countIn: 2, offset, click: true });
        await wait(1 + 3.2);
        const take = await capture.stop();
        lost = take.lost;
        let top = 0;
        for (const v of take.data) top = Math.max(top, Math.abs(v));
        worst = 0;
        for (let i = 0, quiet = Infinity; i < take.data.length; i += 1) {
          if (Math.abs(take.data[i]) > top / 3) {
            if (quiet > 2000) {
              // 120 bpm: a click every 24000 frames from the take's first.
              worst = Math.max(worst, Math.abs(i - Math.round(i / 24000) * 24000));
              found += 1;
            }
            quiet = 0;
          } else quiet += 1;
        }
      }
      const mirror = host.mirror();
      await context.close();
      return {
        offset,
        found,
        worst,
        lost,
        refused: mirror[protocol.M.fxRefused],
        errors,
      };
    }, delay);
    const ok =
      result.offset !== null &&
      result.found >= 5 &&
      result.worst <= 48 &&
      result.lost === 0 &&
      result.refused === 0;
    failed ||= !ok;
    console.log(
      `loop delay ${delay * 1000} ms: measured ${result.offset} frames; ${result.found} clicks in the take, ` +
        `furthest from the grid ${result.worst} frames (limit 48 = 1 ms); lost ${result.lost}; ${ok ? 'ok' : 'FAIL'}`
    );
  }
} finally {
  await browser.close();
  await server.close();
}
console.log(`load average after: ${load()}`);
console.log(failed ? 'FAIL' : 'PASS');
process.exit(failed ? 1 : 0);
