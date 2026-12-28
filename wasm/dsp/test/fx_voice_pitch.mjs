// Auto Pitch through the rack, measured: native against WebAssembly, pitch accuracy in cents,
// delay in samples and one-sample steps the input does not have.
//
//   wasm/dsp/test/fx_build_native.sh build && wasm/dsp/test/fx_build_wasm.sh
//   node wasm/dsp/test/fx_voice_pitch.mjs [corpus.json] [folder of other .wav files]
//
// Without arguments only generated tones are used. <corpus.json> is the plug-in suite's
// validation/corpus/auto-pitch.json (the six clips the engine was tuned on); the folder is for
// recordings it was not tuned on. Audio is read where it lives and nothing is copied into the
// repository; the converted files go to a temporary folder that is removed at the end.
//
// The pitch of input and output is read by this script's own estimator (YIN), not by the
// engine's tracker. Nothing here says how the result sounds.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, loadavg, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PASS_DB = -100;
// Known and accepted: on this recording the native and WebAssembly maths libraries round
// differently for a short stretch (-97.2 and -94.5 dB). Its own limit, so anything new fails.
const KNOWN = { 'vs-vibrato-f5': -94 };
const TYPE = 14;
const P = { key: 0, scale: 1, amount: 2, speed: 3, delay: 4 };
const CHROMATIC = 2;
const here = dirname(fileURLToPath(import.meta.url));
const render = join(here, '..', 'build', 'fx', 'fx_render');
const [corpusPath, otherDir] = process.argv.slice(2);

const module = await WebAssembly.compile(
  readFileSync(join(here, '..', 'build', 'fx', 'sattari-fx.wasm'))
);
const imports = {};
for (const { module: from, name } of WebAssembly.Module.imports(module)) {
  (imports[from] ??= {})[name] = () => 0;
}

/** A fresh instance each time, so one clip cannot use up the module's memory for the next. */
async function runWasm(x, rate, settings) {
  const { exports: fx } = await WebAssembly.instantiate(module, imports);
  fx._initialize?.();
  const ptr = [0, 1, 2, 3].map(() => fx.malloc(128 * 4));
  const handle = fx.sat_rack_create(TYPE);
  for (const [id, value] of settings) fx.sat_rack_set_param(handle, id, value);
  if (!fx.sat_rack_prepare(handle, rate, 128)) throw new Error('prepare failed');
  const latency = fx.sat_rack_latency(handle);
  const out = new Float32Array(x.length);
  for (let at = 0; at < x.length; at += 128) {
    const n = Math.min(128, x.length - at);
    const heap = new Float32Array(fx.memory.buffer);
    heap.set(x.subarray(at, at + n), ptr[0] >> 2);
    heap.set(x.subarray(at, at + n), ptr[1] >> 2);
    fx.sat_rack_process(handle, ptr[0], ptr[1], ptr[2], ptr[3], n);
    out.set(heap.subarray(ptr[2] >> 2, (ptr[2] >> 2) + n), at);
  }
  return { out, latency };
}

function runNative(work, x, rate, settings) {
  const events = join(work, 'events.txt');
  const input = join(work, 'in.f32');
  const output = join(work, 'out.f32');
  writeFileSync(events, settings.map(([id, v]) => `0 p ${id} ${v}`).join('\n') + '\n');
  const raw = new Float32Array(x.length * 2);
  raw.set(x);
  raw.set(x, x.length);
  writeFileSync(input, Buffer.from(raw.buffer));
  execFileSync(render, [String(TYPE), String(rate), events, input, output]);
  const file = readFileSync(output);
  return new Float32Array(file.buffer.slice(file.byteOffset, file.byteOffset + x.length * 4));
}

function differenceDb(a, b) {
  let diff = 0;
  let ref = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff += (a[i] - b[i]) ** 2;
    ref += a[i] * a[i];
  }
  return diff === 0 ? -Infinity : 10 * Math.log10(diff / Math.max(ref, 1e-30));
}

/** YIN at one place: the pitch in fractional MIDI of the window starting at `at`, or null. */
function pitchAt(x, at, rate) {
  const lagMin = Math.floor(rate / 1000);
  const lagMax = Math.ceil(rate / 70);
  const width = Math.round(rate * 0.025);
  if (at < 0 || at + width + lagMax + 1 >= x.length) return null;
  let energy = 0;
  for (let i = 0; i < width; i += 1) energy += x[at + i] ** 2;
  if (energy / width < 1e-4) return null; // under -40 dB
  const d = new Float64Array(lagMax + 2);
  let sum = 0;
  let found = 0;
  for (let lag = 1; lag <= lagMax + 1; lag += 1) {
    let s = 0;
    for (let i = 0; i < width; i += 1) s += (x[at + i] - x[at + i + lag]) ** 2;
    sum += s;
    d[lag] = sum > 0 ? (s * lag) / sum : 1;
    if (lag > lagMin && d[lag - 1] < 0.12 && d[lag] >= d[lag - 1]) {
      found = lag - 1;
      break;
    }
  }
  if (!found) return null;
  const a = d[found - 1];
  const b = d[found];
  const c = d[found + 1];
  const shift = a - 2 * b + c !== 0 ? (0.5 * (a - c)) / (a - 2 * b + c) : 0;
  return 69 + 12 * Math.log2(rate / (found + shift) / 440);
}

const median = (v) => percentile(v, 0.5);
function percentile(v, q) {
  if (!v.length) return NaN;
  const s = [...v].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
}
const midiHz = (m) => 440 * 2 ** ((m - 69) / 12);

/** A sung-like note: falling harmonics with two broad vowel peaks, optional vibrato. */
function sung(rate, notes) {
  const gap = Math.round(rate * 0.15);
  const long = Math.round(rate * 1.2);
  const x = new Float32Array(notes.length * (long + gap));
  notes.forEach(({ midi, off, vibrato }, k) => {
    const start = k * (long + gap);
    let phase = 0;
    for (let i = 0; i < long; i += 1) {
      const t = i / rate;
      const f = midiHz(midi + (off + vibrato * Math.sin(2 * Math.PI * 5.5 * t)) / 100);
      phase += (2 * Math.PI * f) / rate;
      let v = 0;
      for (let h = 1; h <= 20 && h * f < 6000; h += 1) {
        const peak = (c, w) => Math.exp(-(((h * f - c) / w) ** 2));
        v += (Math.sin(phase * h) / h) * (0.4 + peak(700, 300) + 0.6 * peak(1200, 400));
      }
      const fade = Math.min(1, i / (0.02 * rate), (long - i) / (0.05 * rate));
      x[start + i] = 0.2 * v * fade;
    }
  });
  return { x, long, gap };
}

/** Sharp one-sample jumps in `y` that `x` does not have (the engine reports' measure). */
function steps(x, y, late, rate) {
  const d2 = (v, i) => Math.abs(v[i] - 2 * v[i - 1] + v[i - 2]);
  const back = Math.round(0.05 * rate);
  const ahead = Math.round(rate / 480);
  let count = 0;
  let last = -1000;
  let worst = 0;
  for (let i = 2; i + late < y.length; i += 1) {
    const v = d2(y, i + late);
    if (v <= 0.02) continue;
    let most = 0;
    for (let j = Math.max(2, i - back); j < Math.min(x.length, i + ahead); j += 1) {
      most = Math.max(most, d2(x, j));
    }
    if (v > 1.5 * most) {
      worst = Math.max(worst, v);
      if (i > last + 64) {
        count += 1;
        last = i;
      }
    }
  }
  return { count, worst };
}

/** The delay, found by sliding the output of amount 0 against the input. */
function measuredLatency(x, y, most = 2000) {
  let best = 0;
  let bestError = Infinity;
  const from = most;
  const to = Math.min(x.length - most, from + 48000);
  for (let lag = 0; lag <= most; lag += 1) {
    let error = 0;
    for (let i = from; i < to && error < bestError; i += 1) error += (y[i + lag] - x[i]) ** 2;
    if (error < bestError) {
      bestError = error;
      best = lag;
    }
  }
  return best;
}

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
        rate: bytes.readUInt32LE(at + 12),
        bits: bytes.readUInt16LE(at + 22),
      };
    } else if (id === 'data' && format) {
      const width = format.bits / 8;
      const frames = Math.floor(Math.min(size, bytes.length - at - 8) / (width * format.channels));
      const x = new Float32Array(frames);
      const scale = 1 / 2 ** (format.bits - 1);
      for (let i = 0; i < frames; i += 1) {
        let sum = 0;
        for (let c = 0; c < format.channels; c += 1) {
          sum += bytes.readIntLE(at + 8 + (i * format.channels + c) * width, width);
        }
        x[i] = (sum / format.channels) * scale;
      }
      return { x, rate: format.rate };
    }
    at += 8 + size + (size % 2);
  }
  throw new Error(`not a PCM WAV file: ${path}`);
}

const work = mkdtempSync(join(tmpdir(), 'fx-voice-'));
let failed = 0;
const db = (v) => (v === -Infinity ? 'identical' : v.toFixed(1));

async function both(x, rate, settings, limit = PASS_DB) {
  const wasm = await runWasm(x, rate, settings);
  const native = runNative(work, x, rate, settings);
  const diff = differenceDb(native, wasm.out);
  if (!(diff <= limit)) failed += 1;
  return { ...wasm, diff };
}

try {
  console.log(
    `Machine: ${cpus()[0].model}. Load average ${loadavg()
      .map((v) => v.toFixed(1))
      .join(' ')}. Node ${process.version}.\n`
  );

  console.log('## Delay, samples (reported, and measured with Amount 0)\n');
  console.log('| Rate | Setting | Reported | Measured | ms |\n|---|---|---|---|---|');
  for (const rate of [48000, 44100]) {
    const { x } = sung(rate, [
      { midi: 57, off: 0, vibrato: 30 },
      { midi: 64, off: 20, vibrato: 30 },
    ]);
    for (const delay of [0, 1]) {
      const r = await both(x, rate, [
        [P.delay, delay],
        [P.amount, 0],
      ]);
      console.log(
        `| ${rate} | ${delay ? 'Live' : 'Lowest'} | ${r.latency} | ${measuredLatency(x, r.out)} | ${((1000 * r.latency) / rate).toFixed(1)} |`
      );
    }
  }

  // Notes of C major from A2 to E5, each sung off the note by the given cents.
  const scale = [45, 52, 60, 69, 76];
  const sets = [
    ['35 cents sharp, steady', scale.map((midi) => ({ midi, off: 35, vibrato: 0 }))],
    ['35 cents flat, steady', scale.map((midi) => ({ midi, off: -35, vibrato: 0 }))],
    ['25 cents sharp, vibrato ±30', scale.map((midi) => ({ midi, off: 25, vibrato: 30 }))],
  ];
  console.log('\n## Generated sung-like tones, C major: cents from the note meant\n');
  console.log(
    'Read over the last 0.8 s of each 1.2 s note. With vibrato the figure is the middle of the swing.\n'
  );
  console.log(
    '| Rate | Tones | Setting | Input median | Output median | Output worst note | wasm - native, dB |\n|---|---|---|---|---|---|---|'
  );
  for (const rate of [48000, 44100]) {
    for (const [name, notes] of sets) {
      const { x, long, gap } = sung(rate, notes);
      for (const delay of [0, 1]) {
        const r = await both(x, rate, [[P.delay, delay]]);
        const errors = (signal, late) =>
          notes.map((note, k) => {
            const seen = [];
            const start = k * (long + gap);
            for (let at = start + 0.35 * rate; at < start + 1.12 * rate; at += 0.01 * rate) {
              const m = pitchAt(signal, Math.round(at) + late, rate);
              if (m !== null) seen.push(100 * (m - note.midi));
            }
            return Math.abs(seen.reduce((a, b) => a + b, 0) / seen.length);
          });
        const before = errors(x, 0);
        const after = errors(r.out, r.latency);
        console.log(
          `| ${rate} | ${name} | ${delay ? 'Live' : 'Lowest'} | ${median(before).toFixed(1)} | ${median(after).toFixed(1)} | ${Math.max(...after).toFixed(1)} | ${db(r.diff)} |`
        );
      }
    }
  }

  const clips = [];
  if (corpusPath && existsSync(corpusPath)) {
    for (const c of JSON.parse(readFileSync(corpusPath, 'utf8')).clips) {
      clips.push({ name: c.clip_id, path: c.source_path, tuned: true });
    }
  }
  if (otherDir && existsSync(otherDir)) {
    for (const file of readdirSync(otherDir)
      .filter((f) => f.endsWith('.wav'))
      .sort()) {
      clips.push({ name: basename(file, '.wav'), path: join(otherDir, file), tuned: false });
    }
  }
  if (clips.length) {
    console.log('\n## Vocal recordings, Chromatic, Firm (the module’s defaults)\n');
    console.log(
      'Cents to the nearest semitone, over the places where the input holds a pitch (within 30 cents for 90 ms): no key needed, and no claim that the semitone is the note meant.\n'
    );
    console.log(
      '| Clip | Engine tuned on it | Seconds | Setting | Places | Input median / 90th | Output median / 90th | Steps (worst) | wasm - native, dB |\n|---|---|---|---|---|---|---|---|---|'
    );
    for (const clip of clips) {
      const { x, rate } = readWav(clip.path);
      // Where the input holds still. Reading is capped at the first 30 s of a long clip.
      const places = [];
      const hop = Math.round(rate * 0.03);
      for (let at = 0; at < Math.min(x.length, 30 * rate); at += hop * 3) {
        const m = [-1, 0, 1].map((k) => pitchAt(x, at + k * hop, rate));
        if (m.includes(null) || Math.max(...m) - Math.min(...m) > 0.3) continue;
        places.push({ at, midi: m[1] });
      }
      for (const delay of [0, 1]) {
        const r = await both(
          x,
          rate,
          [
            [P.scale, CHROMATIC],
            [P.delay, delay],
          ],
          KNOWN[clip.name]
        );
        const off = (m) => 100 * Math.abs(m - Math.round(m));
        const before = [];
        const after = [];
        for (const place of places) {
          const m = pitchAt(r.out, place.at + r.latency, rate);
          if (m === null) continue;
          before.push(off(place.midi));
          after.push(off(m));
        }
        const s = steps(x, r.out, r.latency, rate);
        console.log(
          `| ${clip.name} | ${clip.tuned ? 'yes' : 'no'} | ${(x.length / rate).toFixed(1)} | ${delay ? 'Live' : 'Lowest'} | ${before.length} ` +
            `| ${median(before).toFixed(1)} / ${percentile(before, 0.9).toFixed(1)} | ${median(after).toFixed(1)} / ${percentile(after, 0.9).toFixed(1)} ` +
            `| ${s.count}${s.count ? ` (${s.worst.toFixed(2)})` : ''} | ${db(r.diff)} |`
        );
      }
    }
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
console.log(
  failed
    ? `\nFAIL: ${failed} runs over their limit`
    : `\nPASS: every run at or under ${PASS_DB} dB (known: ${JSON.stringify(KNOWN)})`
);
process.exit(failed ? 1 : 0);
