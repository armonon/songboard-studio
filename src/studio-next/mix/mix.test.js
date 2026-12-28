// @vitest-environment node
import { readFileSync } from 'node:fs';
import process from 'node:process';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { instantiateFx } from '../fx/fxModule.js';
import { W } from '../mock/words.js';
import { CEILING_DB, finishTo } from '../export/loudness.js';
import { checkSong, exportSong, renderSong, zipFiles } from '../export/exportSong.js';
import { readWav, writeWav } from '../export/wav.js';
import { beat, bass, demoSession, demoSources, guitar, piano, RATE, voice } from './demoSong.js';
import { newEffect } from './effects.js';
import { KINDS, applyHelp, changeText, listen } from './help.js';
import { BLOCK } from './mixCore.js';
import { buildPlan } from './plan.js';
import { measure, renderPlan } from './render.js';

// Whole songs are rendered several times over; this machine is often busy.
vi.setConfig({ testTimeout: 180000 });

const bytes = readFileSync('src/studio-next/fx/sattari-fx.wasm');
const fresh = () => instantiateFx(new WebAssembly.Module(bytes));
let x;
beforeAll(() => {
  x = fresh();
});

const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const rms = (v) => Math.sqrt(v.reduce((s, q) => s + q * q, 0) / v.length);

/** ITU-R BS.1770-4 written again here (not the rack's meter), for 48 kHz. */
function independentLufs({ l, r }) {
  const biquad = (input, b, a) => {
    const y = new Float64Array(input.length);
    let x1 = 0;
    let x2 = 0;
    let y1 = 0;
    let y2 = 0;
    for (let i = 0; i < input.length; i += 1) {
      const v = b[0] * input[i] + b[1] * x1 + b[2] * x2 - a[1] * y1 - a[2] * y2;
      x2 = x1;
      x1 = input[i];
      y2 = y1;
      y1 = v;
      y[i] = v;
    }
    return y;
  };
  const weighted = [l, r].map((c) =>
    biquad(
      biquad(
        c,
        [1.53512485958697, -2.69169618940638, 1.19839281085285],
        [1, -1.69065929318241, 0.73248077421585]
      ),
      [1, -2, 1],
      [1, -1.99004745483398, 0.99007225036621]
    )
  );
  const size = 0.4 * RATE;
  const blocks = [];
  for (let at = 0; at + size <= l.length; at += 0.1 * RATE) {
    let power = 0;
    for (const c of weighted) {
      let sum = 0;
      for (let i = at; i < at + size; i += 1) sum += c[i] * c[i];
      power += sum / size;
    }
    blocks.push(power);
  }
  const lufs = (p) => -0.691 + 10 * Math.log10(p);
  const mean = (list) => list.reduce((s, v) => s + v, 0) / list.length;
  const loud = blocks.filter((p) => lufs(p) > -70);
  const gate = lufs(mean(loud)) - 10;
  return lufs(mean(loud.filter((p) => lufs(p) > gate)));
}

describe('the mix', () => {
  const sources = demoSources(4);
  const session = demoSession();
  const short = renderPlan(x ?? fresh(), RATE, sources, buildPlan(session));

  it('is made of its tracks, and mute, solo, level and left-or-right act', async () => {
    const only = (change) => {
      const s = demoSession();
      change(s);
      return renderPlan(x, RATE, sources, buildPlan(s), { frames: RATE * 4 });
    };
    expect(rms(only(() => {}).l)).toBeGreaterThan(0.02);
    expect(rms(only((s) => s.tracks.forEach((t) => (t.mute = true))).l)).toBe(0);
    const solo = only((s) => (s.tracks[3].solo = true));
    const alone = renderPlan(x, RATE, sources, buildPlan(session, { only: ['bass'] }), {
      frames: RATE * 4,
    });
    expect(same(solo.l, alone.l)).toBe(true);
    const right = only((s) => {
      s.tracks.forEach((t) => (t.mute = t.id !== 'bass'));
      s.tracks[3].pan = 50;
    });
    expect(rms(right.l)).toBeLessThan(1e-6);
    expect(rms(right.r)).toBeGreaterThan(0.01);
    const quieter = only((s) => (s.master.level = -6));
    expect(rms(quieter.l) / rms(only(() => {}).l)).toBeCloseTo(0.501, 2);
  });

  it('renders the same twice', async () => {
    const again = renderPlan(x, RATE, sources, buildPlan(session));
    expect(same(short.l, again.l) && same(short.r, again.r)).toBe(true);
  });
});

describe('what is heard live is what is exported', () => {
  let Processor;
  beforeAll(async () => {
    vi.stubGlobal('sampleRate', RATE);
    vi.stubGlobal(
      'AudioWorkletProcessor',
      class {
        constructor() {
          this.port = { postMessage: (m) => (this.sent = m) };
        }
      }
    );
    vi.stubGlobal('registerProcessor', (_, made) => {
      Processor = made;
    });
    await import('./mix.worklet.js');
  });
  afterAll(() => vi.unstubAllGlobals());

  it.each([
    ['as mixed', null],
    ['through Finish at -14', -14],
  ])('the worklet gives the file, sample for sample: %s', async (_, target) => {
    const sources = demoSources(4);
    const session = demoSession();
    const mix = await renderSong(x, RATE, sources, session);
    const done = finishTo(x, RATE, mix, target);
    const file = readWav(writeWav(done, RATE, { bits: 32 }));

    const processor = new Processor({ processorOptions: { bytes } });
    processor.receive({ type: 'sources', sources });
    const plan = buildPlan(session, { finish: done.finish });
    processor.receive({ type: 'plan', plan });
    processor.receive({ type: 'play', frame: 0 });
    const skip = processor.core.latency();
    const frames = file.l.length;
    const live = new Float32Array(frames + skip + BLOCK);
    for (let at = 0; at < frames + skip; at += BLOCK) {
      const out = [new Float32Array(BLOCK), new Float32Array(BLOCK)];
      processor.process([], [out]);
      live.set(out[0], at);
    }
    // The file has the effects' delay taken out; live it is heard that much later.
    let worst = 0;
    const settled = frames - BLOCK * 2;
    for (let i = 0; i < settled; i += 1)
      worst = Math.max(worst, Math.abs(live[i + skip] - file.l[i]));
    expect(worst).toBeLessThan(1e-6);
    expect(processor.sent.type).not.toBe('error');
  });
});

describe('Finish and Export', () => {
  const sources = demoSources(8);
  const session = { ...demoSession(), artist: 'Test' };

  it.each([
    [-16, 24],
    [-14, 24],
    [-14, 32],
    [-9, 24],
  ])('a file asked for at %s LUFS (%s bit) reads that, under the ceiling', async (target, bits) => {
    const out = await exportSong(x, RATE, sources, session, { target, bits });
    const file = readWav(out.bytes);
    expect(file.bits).toBe(bits);
    expect(file.tags).toEqual({ INAM: 'Night Ferry', IART: 'Test' });
    const lufs = independentLufs(file);
    process.stdout.write(
      `target ${target}, ${bits} bit: meter ${out.report.lufs.toFixed(3)} LUFS, independent ${lufs.toFixed(3)} LUFS, true peak ${out.report.truePeakDb.toFixed(3)} dBTP, reached ${out.report.reached}\n`
    );
    expect(Math.abs(out.report.lufs - target)).toBeLessThan(0.1);
    expect(Math.abs(lufs - target)).toBeLessThan(0.1);
    expect(out.report.truePeakDb).toBeLessThanOrEqual(CEILING_DB + 0.005);
    expect(out.report.reached).toBe(true);
  });

  it('"as it is" changes nothing', async () => {
    const out = await exportSong(x, RATE, sources, session, { target: null, bits: 32 });
    const mix = await renderSong(x, RATE, sources, session);
    expect(same(readWav(out.bytes).l, mix.l)).toBe(true);
  });

  it('writes stems by colour, every track, and the project file, into a ZIP', async () => {
    const stems = await exportSong(x, RATE, sources, session, { what: 'stems', withProject: true });
    expect(Object.keys(stems.files)).toEqual([
      'Vocals.wav',
      'Drums.wav',
      'Bass.wav',
      'Other.wav',
      'Night Ferry (Ableton Live Set).zip',
    ]);
    const zip = await zipFiles(stems.files);
    expect(zip.length).toBeGreaterThan(1e6);
    const tracks = await exportSong(x, RATE, sources, session, { what: 'tracks' });
    expect(Object.keys(tracks.files)).toHaveLength(5);
  });

  it('stems without effects add up to the song without effects', async () => {
    const dry = await renderSong(x, RATE, sources, session, { dry: true });
    const sum = new Float32Array(dry.l.length);
    for (const t of session.tracks) {
      const one = await renderSong(x, RATE, sources, session, { dry: true, only: [t.id] });
      one.l.forEach((v, i) => (sum[i] += v));
    }
    let worst = 0;
    sum.forEach((v, i) => (worst = Math.max(worst, Math.abs(v - dry.l[i]))));
    expect(worst).toBeLessThan(1e-6);
  });

  it('notices an end that cuts off, and both fixes settle it', async () => {
    const cut = await renderSong(x, RATE, sources, session);
    expect(checkSong(cut, RATE, session, sources)).toMatchObject({
      start: true,
      files: true,
      end: false,
    });
    for (const ending of ['ring', 'fade']) {
      const fixed = await renderSong(x, RATE, sources, session, { ending });
      expect(checkSong(fixed, RATE, session, sources).end, ending).toBe(true);
    }
  });
});

/** Five made-up mixes, each wrong in its own way. */
function mixes() {
  const tempo = 92;
  const frames = Math.round((8 * 240 * RATE) / tempo);
  const mono = (made) =>
    Object.fromEntries(Object.entries(made).map(([id, l]) => [id, { l, r: l }]));
  const session = (kinds) => ({
    title: 'x',
    artist: '',
    tempo,
    master: { level: 0 },
    tracks: kinds.map(([id, kind, level]) => ({
      id,
      name: id,
      kind,
      level,
      pan: 0,
      mute: false,
      solo: false,
      leaveAlone: false,
      chain: [],
    })),
  });
  const other = W.kindOther;
  const all = (levels) => session(Object.entries(levels).map(([id, level]) => [id, other, level]));
  const withRumble = () => {
    const v = voice(frames, tempo, { seed: 9 });
    return v.map((q, i) => q + 0.05 * Math.sin((2 * Math.PI * 45 * i) / RATE));
  };
  return [
    {
      name: 'voice buried under the beat',
      sources: mono({
        voice: voice(frames, tempo),
        beat: beat(frames, tempo),
        bass: bass(frames, tempo),
      }),
      session: all({ voice: -14, beat: 0, bass: -4 }),
    },
    {
      name: 'sharp voice and a heavy guitar',
      sources: mono({
        voice: voice(frames, tempo, { hiss: 0.3 }),
        guitar: guitar(frames, tempo),
        bass: bass(frames, tempo),
      }),
      session: all({ voice: -3, guitar: -3, bass: -6 }),
    },
    {
      name: 'rumbling uneven voice over keys',
      sources: mono({ voice: withRumble(), keys: piano(frames, tempo, { fromBar: 0 }) }),
      session: all({ voice: -6, keys: -2 }),
    },
    {
      name: 'everything too hot',
      sources: mono({
        voice: voice(frames, tempo),
        guitar: guitar(frames, tempo),
        beat: beat(frames, tempo),
        bass: bass(frames, tempo),
      }),
      session: all({ voice: 6, guitar: 6, beat: 6, bass: 6 }),
    },
    {
      name: 'already balanced',
      sources: mono({
        voice: voice(frames, tempo, { hiss: 0.01 }),
        beat: beat(frames, tempo),
        bass: bass(frames, tempo),
      }),
      session: all({ voice: -8, beat: -12, bass: -15 }),
    },
  ];
}

describe('Mix help', () => {
  it.each(mixes().map((m) => [m.name, m]))('%s: small changes, each one undoable', (name, mix) => {
    const before = structuredClone(mix.session);
    const found = listen(x, RATE, mix.sources, mix.session);
    const lines = found.changes.map((c) => changeText(c, mix.session));
    process.stdout.write(
      `${name}: heard ${found.heard.map((h) => `${h.id} as ${h.kind}`).join(', ')}; ${lines.length ? lines.join(' | ') : 'no changes'}\n`
    );
    for (const h of found.heard) {
      expect(KINDS).toContain(h.kind);
      // The made-up parts are named for what they are ("keys" should come out as "other").
      expect(h.kind, h.id).toBe(h.id === 'keys' ? 'other' : h.id === 'beat' ? 'drums' : h.id);
    }
    if (name === 'sharp voice and a heavy guitar') expect(lines.join()).toContain(W.softenS);
    if (name === 'already balanced') expect(found.changes).toEqual([]);
    expect(mix.session).toEqual(before); // listening changes nothing
    for (const c of found.changes) {
      if (c.type === 'level') expect(Math.abs(c.db)).toBeLessThanOrEqual(3);
      if (c.type === 'master') expect(c.db).toBeGreaterThanOrEqual(-6);
    }
    // All off is the person's own mix; so is amount 0. Each one alone changes something.
    const off = found.changes.map((c) => ({ ...c, on: false }));
    expect(applyHelp(mix.session, off)).toEqual(before);
    expect(applyHelp(mix.session, found.changes, 0)).toEqual(before);
    found.changes.forEach((_, i) => {
      const one = applyHelp(
        mix.session,
        off.map((c, k) => ({ ...c, on: k === i }))
      );
      expect(one).not.toEqual(before);
    });
    expect(mix.session).toEqual(before);
  });

  it('never changes a track it is told to leave alone', async () => {
    const mix = mixes()[0];
    mix.session.tracks[1].leaveAlone = true;
    const found = listen(x, RATE, mix.sources, mix.session);
    expect(found.changes.filter((c) => c.trackId === 'beat')).toEqual([]);
    expect(found.left).toEqual(['beat']);
  });

  it('takes a correction of what it heard', async () => {
    const mix = mixes()[0];
    const found = listen(x, RATE, mix.sources, mix.session, { bass: 'other' });
    expect(found.heard.find((h) => h.id === 'bass').kind).toBe('other');
  });

  it('adds effects that the rack can run', async () => {
    const s = demoSession();
    s.tracks[0].chain = [newEffect('widen')];
    const out = renderPlan(x, RATE, demoSources(2), buildPlan(s));
    expect(out.l.every(Number.isFinite)).toBe(true);
  });
});

describe('Finish on the repository’s demo audio (not a released mix)', () => {
  /** The demo files are 16-bit (read here), 24-bit or float (read by readWav). */
  function load(name) {
    const b = new Uint8Array(readFileSync(`public/audio/${name}`));
    const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
    let channels = 0;
    let rate = 0;
    for (let at = 12; at + 8 <= b.length; ) {
      const id = String.fromCharCode(...b.subarray(at, at + 4));
      const size = view.getUint32(at + 4, true);
      if (id === 'fmt ') {
        channels = view.getUint16(at + 10, true);
        rate = view.getUint32(at + 12, true);
        if (view.getUint16(at + 22, true) !== 16) return readWav(new Uint8Array(b));
      } else if (id === 'data') {
        const frames = size / (2 * channels);
        const side = (c) =>
          Float32Array.from(
            { length: frames },
            (_, i) => view.getInt16(at + 8 + (i * channels + c) * 2, true) / 32768
          );
        return { l: side(0), r: side(channels - 1), rate };
      }
      at += 8 + size + (size % 2);
    }
    throw new Error(`No sound in ${name}.`);
  }

  it.each(['sattari-practice-demo.wav', 'loop-the-saints.wav'])(
    '%s: at -14, -16 and -9, on target and under the ceiling in the written file',
    (name) => {
      const mix = load(name);
      for (const target of [-14, -16, -9]) {
        const done = finishTo(x, mix.rate, mix, target);
        const read = measure(x, mix.rate, readWav(writeWav(done, mix.rate)));
        process.stdout.write(
          `${name} at ${target}: ${read.lufs.toFixed(3)} LUFS, ${read.truePeakDb.toFixed(3)} dBTP\n`
        );
        expect(Math.abs(read.lufs - target)).toBeLessThan(0.1);
        expect(read.truePeakDb).toBeLessThanOrEqual(CEILING_DB);
      }
    }
  );
});
