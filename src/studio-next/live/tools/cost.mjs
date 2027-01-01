/* global console, process, AudioContext, AudioWorkletNode, Worker, performance, location, setTimeout, URL */
/* eslint-disable no-console */
// The instrumented processor runs in muted Chrome. A dedicated worker supplies
// wall-clock ticks because the audio global has no performance.now(). Zero-tick
// samples are retained; this estimate is not an audio-device underrun counter.
import { chromium } from 'playwright';
import { readFile, readdir, writeFile, unlink } from 'node:fs/promises';
import os from 'node:os';
import assert from 'node:assert/strict';
const dir = '.local-data/studio-beta/assets';
const files = await readdir(dir);
const stretch = '/assets/' + files.find((f) => f.startsWith('stretch.worker-'));
const module = await readFile(
  dir + '/' + files.find((f) => f.startsWith('mixer.worklet-')),
  'utf8'
);
const probe = module.replace(
  "registerProcessor('songboard-live', LiveProcessor);",
  `
class Probe extends LiveProcessor {
 constructor(options){
 super()
 this.clock=new Int32Array(options.processorOptions.shared)
 this.i=2
 }
 process(inputs,outputs){
 const live=this.voices[0].playing
 const start=Atomics.load(this.clock,0)
 super.process(inputs,outputs)
 const end=Atomics.load(this.clock,0)
 if(live&&this.i<this.clock.length){
 this.clock[this.i++]=end-start
 Atomics.store(this.clock,1,this.i)
 }
 return true
 }
}
registerProcessor('measured-live',Probe);`
);
assert.notEqual(probe, module);
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE,
  args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'],
});
const filename = 'probe-' + process.pid + '.js';
try {
  await writeFile(dir + '/' + filename, probe);
  const p = await browser.newPage({ serviceWorkers: 'block' });
  await writeFile(
    dir + '/' + filename + '.tick.js',
    'onmessage=({data})=>{const x=new Int32Array(data);const start=performance.now();for(let us=0;us<10000000&&Atomics.load(x,1)>=0;){us=Math.round((performance.now()-start)*1000);Atomics.store(x,0,us)}}'
  );
  await p.goto('http://127.0.0.1:4300/studio/next/play');
  console.log(os.cpus()[0].model, browser.version(), os.loadavg());
  const result = await p.evaluate(
    async ([url, source]) => {
      const rate = 48000;
      const raw = Float32Array.from(
        { length: rate * 3 },
        (_, i) => 0.1 * Math.sin((440 * 2 * Math.PI * i) / rate)
      );
      const prepare = (bpm, pitch) =>
        new Promise((resolve, reject) => {
          const w = new Worker(new URL(url, location.href), { type: 'module' });
          w.onmessage = ({ data }) => {
            w.terminate();
            if (data.error) reject(Error(data.error));
            else resolve(data.out);
          };
          w.onerror = (e) => reject(Error(e.message));
          w.postMessage({ channels: [raw], rate, bpm, target: 124, pitch });
        });
      const clips = [await prepare(120, 2), await prepare(129, -2)];
      const ctx = new AudioContext({ sampleRate: rate, latencyHint: 'interactive' });
      await ctx.resume();
      await ctx.audioWorklet.addModule(source);
      const shared = new SharedArrayBuffer(4 * 1802),
        clock = new Int32Array(shared);
      const node = new AudioWorkletNode(ctx, 'measured-live', {
        numberOfInputs: 0,
        outputChannelCount: [2],
        processorOptions: { shared },
      });
      node.connect(ctx.destination);
      const worker = new Worker(source + '.tick.js');
      worker.postMessage(shared);
      const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const deadline = performance.now() + 13000;
      while (!Atomics.load(clock, 0) && performance.now() < deadline) await sleep(10);
      node.port.postMessage({
        id: 1,
        at: 0,
        changes: Array.from({ length: 8 }, (_, index) => {
          const data = clips[index >> 2].map((x) => x.slice());
          return {
            index,
            data,
            pos: 0,
            playing: true,
            gain: 0.125,
            glide: 0,
            tone: [0.7, 1.1, 0.8],
            cutoff: 0.45,
            loop: { start: 0, end: data[0].length },
          };
        }),
      });
      while (Atomics.load(clock, 1) < clock.length && performance.now() < deadline) await sleep(50);
      const count = Atomics.load(clock, 1) - 2,
        elapsed = Atomics.load(clock, 0);
      Atomics.store(clock, 1, -1);
      worker.terminate();
      await ctx.close();
      const times = Array.from(clock.slice(202)).sort((a, b) => a - b);
      const p99 = times[Math.ceil(0.99 * times.length) - 1];
      return {
        count,
        elapsed,
        p99us: p99,
        zeroTicks: times.filter((t) => !t).length,
        percent: (p99 * rate) / 128 / 10000,
        maxUs: times.at(-1),
      };
    },
    [stretch, '/assets/' + filename]
  );
  console.log(result);
  assert(
    result.count === 1800 && result.elapsed < 10000000 && result.zeroTicks < 800,
    'Insufficient clock coverage'
  );
  assert(result.percent < 40, 'Callback over budget');
} finally {
  await browser.close();
  await unlink(dir + '/' + filename + '.tick.js');
  await unlink(dir + '/' + filename);
}
