// Audio blocks, repeats, takes and recordings in an arrangement, through the engine.
// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createDirectEngine } from './directEngine.js';
import { createArrangeSound } from './engineArrangement.js';
import { recordTracks } from '../project/recordTracks.js';
import { newDocument, toMake } from '../shell/document.js';
import { fromShell } from '../timeline/shellProject.js';

const SR = 48000;
const bytes = readFileSync(new URL('./sattari-engine.wasm', import.meta.url));
const BEAT = SR / 2; // 120 bpm

// A recording whose sample n is n / 1e6 above a floor, so where it is read from can be told.
const ramp = Float32Array.from({ length: 4 * SR }, (_, i) => 0.1 + i / 1e6);
const flat = (level) => new Float32Array(4 * SR).fill(level);
const audio = (samples) => ({ kind: 'pcm', samples, sampleRate: SR });

const project = (tracks, extra = {}) => ({
  beatsPerBar: 4,
  lengthBeats: 16,
  tempo: [{ beat: 0, bpm: 120 }],
  tracks,
  ...extra,
});
const track = (blocks, extra = {}) => ({ id: 't', muted: false, solo: false, blocks, ...extra });
const block = (fields) => ({
  id: 'b',
  offset: 0,
  gain: 0,
  fadeIn: 0,
  fadeOut: 0,
  repeat: 0,
  phase: 0,
  ...fields,
});

async function play(shown, sources, seconds = 4) {
  const engine = await createDirectEngine(bytes, { sampleRate: SR, tracks: 32 });
  const sound = createArrangeSound({
    start: async () => ({ context: {}, host: engine, sampleRate: SR }),
    timers: false,
  });
  sound.show(shown, sources);
  sound.transport({ playing: true });
  await sound.idle();
  const [left] = engine.render(seconds * SR);
  const latency = engine.mirror()[6];
  return { out: left.subarray(latency), sound, engine };
}

describe('audio in an arrangement', () => {
  it('plays a block on its sample, from its offset, at its level and with its fades', async () => {
    const shown = project([
      track([block({ start: 1, length: 2, sourceId: 'a', offset: 0.25, gain: -6, fadeOut: 0.5 })]),
    ]);
    const { out, sound } = await play(shown, { a: audio(ramp) });
    expect(sound.unsupported).toEqual([]);
    const at = (frame) => ramp[frame] * 10 ** (-6 / 20);
    expect(out[BEAT - 1]).toBe(0);
    expect(out[BEAT]).toBeCloseTo(at(12000), 4);
    expect(out[BEAT + 1000]).toBeCloseTo(at(13000), 4);
    // Half way down the half-beat fade at the end.
    expect(out[3 * BEAT - BEAT / 4]).toBeCloseTo(at(12000 + 2 * BEAT - BEAT / 4) / 2, 3);
    expect(out[3 * BEAT]).toBe(0);
  });

  it('starts a repeated block again each time round, from where it was cut', async () => {
    const shown = project([
      track([block({ start: 0, length: 5, sourceId: 'a', repeat: 2, phase: 1 })]),
    ]);
    const { out } = await play(shown, { a: audio(ramp) });
    expect(out[100]).toBeCloseTo(ramp[BEAT + 100], 4); // a beat into the first pass
    expect(out[BEAT + 100]).toBeCloseTo(ramp[100], 4);
    expect(out[3 * BEAT + 100]).toBeCloseTo(ramp[100], 4);
  });

  it('plays the pick of the takes, crossfaded where two meet', async () => {
    const takes = {
      list: [
        { id: 'one', sourceId: 'a', start: 0, length: 4, offset: 0 },
        { id: 'two', sourceId: 'b', start: 0, length: 4, offset: 0 },
      ],
      pick: [
        { start: 0, end: 2, takeId: 'one' },
        { start: 2, end: 4, takeId: 'two' },
      ],
    };
    const { out } = await play(project([track([], { takes })]), {
      a: audio(flat(0.5)),
      b: audio(flat(0.25)),
    });
    expect(out[BEAT]).toBeCloseTo(0.5, 4);
    expect(out[2 * BEAT]).toBeCloseTo(0.375, 2); // half of each at the join
    expect(out[3 * BEAT]).toBeCloseTo(0.25, 4);
  });

  it('plays what was recorded where the Record screen has it', async () => {
    const take = { n: 1, audio: 'a', from: 2, to: 3, skip: 0.1, shift: 0.02, peaks: [] };
    const record = {
      tracks: [{ id: 'voice', mute: false, solo: false, takes: [take], edges: [2, 3], pick: [1] }],
    };
    const { out } = await play(project(recordTracks(record, 120)), { a: audio(ramp) });
    expect(out[4 * BEAT - 1]).toBe(0);
    // Bar 2 is beat 4; 1000 frames in, past the 8 ms fade, the take reads skip + shift + that.
    expect(out[4 * BEAT + 1000]).toBeCloseTo(ramp[Math.round(0.12 * SR) + 1000], 4);
  });

  it("plays the shell's project as Arrange draws it", async () => {
    const doc = newDocument({ id: 'd', name: 'Proof', beat: true });
    const made = toMake(doc);
    const shown = fromShell(doc);
    const engine = await createDirectEngine(bytes, { sampleRate: SR, tracks: 32 });
    const sound = createArrangeSound({
      start: async () => ({ context: {}, host: engine, sampleRate: SR }),
      timers: false,
    });
    sound.show(shown.project, shown.sources, made);
    sound.transport({ playing: true, loop: null });
    await sound.idle();
    const [left] = engine.render(4 * SR);
    expect(sound.unsupported).toEqual([]);
    expect(left.reduce((top, v) => Math.max(top, Math.abs(v)), 0)).toBeGreaterThan(0.05);
  });

  it('tells where the playhead is, and stops', async () => {
    const shown = project([track([block({ start: 0, length: 8, sourceId: 'a' })])]);
    const { sound, engine } = await play(shown, { a: audio(flat(0.2)) }, 1);
    const seen = [];
    sound.subscribe((message) => seen.push(message));
    sound.report();
    expect(seen.at(-1)).toMatchObject({ type: 'state', playing: true });
    expect(seen.at(-1).beat).toBeCloseTo(2, 1);
    sound.transport({ playing: false });
    await sound.idle();
    const [after] = engine.render(SR / 2);
    expect(Math.abs(after.at(-1))).toBe(0);
  });
});
