/* global process, AudioWorklet, AudioWorkletNode */
import { readFile, writeFile, readdir, unlink } from 'node:fs/promises';
import assert from 'node:assert/strict';

// Test only. Copy the processor's final stereo output before it reaches the
// device. A second module leaves the normal preview and source untouched.
export async function capture(context) {
  const dir = '.local-data/studio-beta/assets/';
  const file = (await readdir(dir)).find((x) => x.startsWith('mixer.worklet-'));
  const name = 'capture-' + process.pid + '.js';
  const source = await readFile(dir + file, 'utf8');
  const measured = source.replace(
    "registerProcessor('songboard-live', LiveProcessor);",
    `
 class Capture extends LiveProcessor {
 constructor(options) {
 super()
 this.samples=new Float32Array(options.processorOptions.shared)
 this.state=new Int32Array(this.samples.buffer,0,2)
 }
 process(inputs,outputs) {
 super.process(inputs,outputs)
 if(Atomics.load(this.state,0) && this.voices[0].playing) {
 const at=Atomics.load(this.state,1)
 if(at+258<=this.samples.length) {
 for(let i=0;i<128;i++){
 this.samples[at+2+2*i]=outputs[0][0][i]
 this.samples[at+3+2*i]=outputs[0][1][i]
 }
 Atomics.store(this.state,1,at+256)
 }
 }
 return true
 }
 }
 registerProcessor('songboard-live',Capture);`
  );
  assert.notEqual(source, measured);
  await writeFile(dir + name, measured);
  await context.addInitScript(
    ({ file, name }) => {
      const load = AudioWorklet.prototype.addModule;
      AudioWorklet.prototype.addModule = function (url, opts) {
        return load.call(this, String(url).replace(file, name), opts);
      };
      globalThis.AudioWorkletNode = class extends AudioWorkletNode {
        constructor(ctx, id, opts) {
          if (id === 'songboard-live') {
            const shared = new SharedArrayBuffer(4 * (2 + 2 * 48000 * 60));
            globalThis.capture = new Int32Array(shared, 0, 2);
            opts = { ...opts, processorOptions: { shared } };
          }
          super(ctx, id, opts);
        }
      };
    },
    { file, name }
  );
  return () => unlink(dir + name);
}

export async function compare(page, wav) {
  assert.equal(wav.bits, 32);
  assert.equal(wav.rate, 48000);
  const count = await page.evaluate(() => Atomics.load(globalThis.capture, 1));
  assert.equal(count, 2 * wav.l.length);
  for (let start = 0; start < wav.l.length; start += 32768) {
    const end = Math.min(start + 32768, wav.l.length);
    const data = await page.evaluate(
      ([a, b]) => Array.from(new Float32Array(globalThis.capture.buffer, 8 + a * 8, 2 * (b - a))),
      [start, end]
    );
    for (let i = start; i < end; i++) {
      assert.equal(data[2 * (i - start)], wav.l[i], 'Left sample ' + i);
      assert.equal(data[2 * (i - start) + 1], wav.r[i], 'Right sample ' + i);
    }
  }
}
