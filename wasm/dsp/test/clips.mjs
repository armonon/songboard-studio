// Runs real vocal clips through the native build of the tuner and prints a table: latency, the
// engine's own click measure ("steps": one-sample jumps the input does not have), and the time
// each 128-sample block took.
//
//   node wasm/dsp/test/clips.mjs <corpus.json> [repeats]
//
// <corpus.json> is the plug-in suite's validation/corpus/auto-pitch.json, which lists WAV files
// by absolute path on the machine that owns them. The audio is for internal checks only: nothing
// is copied into this repository, and the converted files go to a temporary folder that is
// removed at the end.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const render = join(here, '..', 'build', 'native', 'sat_render');
const [corpusPath, repeatsArg] = process.argv.slice(2);
if (!corpusPath || !existsSync(corpusPath)) {
  console.error('usage: node wasm/dsp/test/clips.mjs <corpus.json> [repeats]');
  process.exit(2);
}
if (!existsSync(render)) {
  console.error('Build first: wasm/dsp/build-native.sh');
  process.exit(2);
}
const repeats = String(Math.max(1, Number(repeatsArg) || 5));

/** Mono float samples and the sample rate of a 16- or 24-bit PCM WAV file. */
function readWav(path) {
  const bytes = readFileSync(path);
  let at = 12;
  let format = null;
  while (at + 8 <= bytes.length) {
    const id = bytes.toString('latin1', at, at + 4);
    const size = bytes.readUInt32LE(at + 4);
    if (id === 'fmt ') {
      format = {
        channels: bytes.readUInt16LE(at + 10),
        sampleRate: bytes.readUInt32LE(at + 12),
        bits: bytes.readUInt16LE(at + 22),
      };
    } else if (id === 'data' && format) {
      const width = format.bits / 8;
      const frames = Math.floor(Math.min(size, bytes.length - at - 8) / (width * format.channels));
      const out = new Float32Array(frames);
      const scale = 1 / 2 ** (format.bits - 1);
      for (let i = 0; i < frames; i += 1) {
        let sum = 0;
        for (let c = 0; c < format.channels; c += 1) {
          sum += bytes.readIntLE(at + 8 + (i * format.channels + c) * width, width);
        }
        out[i] = (sum / format.channels) * scale;
      }
      return { samples: out, sampleRate: format.sampleRate };
    }
    at += 8 + size + (size % 2);
  }
  throw new Error(`not a PCM WAV file: ${path}`);
}

const corpus = JSON.parse(readFileSync(corpusPath, 'utf8'));
const work = mkdtempSync(join(tmpdir(), 'sat-clips-'));
const rows = [];
let failed = 0;
try {
  for (const clip of corpus.clips) {
    if (!existsSync(clip.source_path)) {
      console.error(`missing on this machine: ${clip.clip_id}`);
      continue;
    }
    const { samples, sampleRate } = readWav(clip.source_path);
    const input = join(work, 'in.f32');
    writeFileSync(input, Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength));
    for (const delay of [0, 1]) {
      for (const scale of [2, 0]) {
        // key C, the scale, the delay setting, the engine's firm live feel
        const settings = join(work, 'settings.txt');
        writeFileSync(settings, `0 0\n1 ${scale}\n2 ${delay}\n3 0\n`);
        const text = execFileSync(
          render,
          ['tuner', String(sampleRate), settings, input, join(work, 'out.f32')],
          { env: { ...process.env, SAT_REPEATS: repeats }, encoding: 'utf8' }
        );
        const r = JSON.parse(text);
        if (!r.finite) failed += 1;
        rows.push({ clip: clip.clip_id, seconds: samples.length / sampleRate, delay, scale, ...r });
      }
    }
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

const ms = (frames, rate) => ((1000 * frames) / rate).toFixed(1);
console.log(
  `Fastest of ${repeats} runs per block. Budget = one 128-sample block at the clip's rate.`
);
console.log(
  '| Clip | Length | Rate | Setting | Scale | Latency | Steps (worst) | Splices | Block time p50 / p95 / p99 / max, µs | Max as share of budget |'
);
console.log('|---|---|---|---|---|---|---|---|---|---|');
for (const r of rows) {
  const b = r.blockMicros;
  console.log(
    `| ${r.clip} | ${r.seconds.toFixed(1)} s | ${r.sampleRate} | ${r.delay === 0 ? 'Lowest' : 'Live'} | ${r.scale === 2 ? 'chromatic' : 'C major'} ` +
      `| ${r.latency} (${ms(r.latency, r.sampleRate)} ms) | ${r.steps}${r.steps ? ` (${r.worstStep.toFixed(3)})` : ''} | ${r.splices} ` +
      `| ${b.p50.toFixed(0)} / ${b.p95.toFixed(0)} / ${b.p99.toFixed(0)} / ${b.max.toFixed(0)} | ${((100 * b.max) / r.budgetMicros).toFixed(1)}% |`
  );
}
process.exit(failed ? 1 : 0);
