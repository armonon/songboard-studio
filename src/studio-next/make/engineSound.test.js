// Make's sound and the take player on the engine, run in this thread (directEngine).
// @vitest-environment node
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDirectEngine } from '../engine/directEngine.js';
import { CMD, M, command } from '../engine/engineProtocol.js';
import { instantiate } from '../instruments/instrumentRuntime.js';
import { createEngineCapture } from '../engine/engineCapture.js';
import { createRigRecorder } from '../record/engineRig.js';
import { buildPlan } from '../mix/plan.js';
import { soundChain } from '../voice/sounds.js';
import { newProject, toggleStep } from './project.js';
import { INPUT_TRACK, TRACKS, createEngineSound } from './engineSound.js';

const SR = 48000;
const engineBytes = readFileSync(new URL('../engine/sattari-engine.wasm', import.meta.url));
const instBytes = readFileSync(new URL('../instruments/sattari-inst.wasm', import.meta.url));

async function rig() {
  vi.useFakeTimers();
  const engine = await createDirectEngine(engineBytes, { sampleRate: SR, tracks: TRACKS });
  const host = {
    ...engine,
    node: { connect() {} },
    loadPadAudio: (instrument, slot, channels, rate) =>
      engine.post({ type: 'padSource', instrument, slot, channels, rate }),
  };
  const context = { sampleRate: SR, destination: {}, resume: async () => {} };
  const sound = await createEngineSound(context, {
    host: async () => host,
    library: async () => ({ x: instantiate(new WebAssembly.Module(instBytes)) }),
  });
  const said = [];
  sound.subscribe((message) => said.push(message));
  /** Audio and the page's clock together, 10 ms at a time. */
  const run = (seconds) => {
    const parts = [];
    for (let i = 0; i < Math.round(seconds * 100); i += 1) {
      parts.push(engine.render(480)[0]);
      vi.advanceTimersByTime(10);
    }
    const out = new Float32Array(parts.length * 480);
    parts.forEach((part, i) => out.set(part, i * 480));
    return out;
  };
  return { engine, sound, context, run, said, mirror: () => engine.mirror() };
}
const loudest = (data) => data.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
const beat = () => toggleStep(toggleStep(newProject(), 'beat', 0, 0, 0), 'beat', 0, 0, 4);

afterEach(() => vi.useRealTimers());

describe('the engine as Make’s sound', () => {
  it('plays the beat, says where it is, and stops', async () => {
    const r = await rig();
    r.sound.apply(beat());
    r.sound.transport({ playing: true, bpm: 120, rewind: true });
    expect(loudest(r.run(1))).toBeGreaterThan(0.05);
    expect(r.said.at(-1)).toMatchObject({ type: 'state', playing: true, counting: 0 });
    expect(r.said.at(-1).beat).toBeCloseTo(2, 0);
    r.sound.transport({ playing: false });
    r.run(1);
    expect(loudest(r.run(0.2))).toBeLessThan(1e-3);
    expect(r.said.at(-1).playing).toBe(false);
    r.sound.close();
  });

  it('counts in with clicks before the transport moves, and keeps no take', async () => {
    const r = await rig();
    r.sound.apply(beat());
    r.sound.transport({ playing: true, bpm: 120, click: false, rewind: true, countIn: 4 });
    expect(loudest(r.run(1))).toBeGreaterThan(0.2);
    expect(r.mirror()[M.posSamples]).toBe(0);
    expect(r.said.at(-1).playing).toBe(true);
    expect(r.said.at(-1).counting).toBeCloseTo(2, 0);
    r.run(1.5);
    expect(r.said.at(-1).counting).toBe(0);
    expect(r.mirror()[M.playing]).toBe(1);
    expect(r.mirror()[M.recState]).toBe(0);
    expect(r.mirror()[M.posSamples]).toBeCloseTo(0.5 * SR, -3);
    r.sound.close();
  });

  it('says nothing from before a command was taken, so a count-in is not missed', async () => {
    const r = await rig();
    r.run(0.1);
    for (const start of [
      () => r.sound.transport({ playing: true, bpm: 120, rewind: true, countIn: 4 }),
      () => r.sound.rig.captureHost.send([command(0, CMD.record, 0, 0, 0, 0, 0, 4)]),
    ]) {
      r.sound.transport({ playing: false });
      r.run(0.1);
      start();
      const from = r.said.length;
      vi.advanceTimersByTime(100); // the page's clock runs on; the engine has not yet
      expect(r.said.slice(from)).toEqual([]);
      r.run(0.1);
      expect(r.said.length).toBeGreaterThan(from);
      for (const message of r.said.slice(from)) expect(message.counting).toBeGreaterThan(0);
    }
    r.sound.close();
  });

  it('stops on the exact sample asked for', async () => {
    const r = await rig();
    r.sound.transport({ playing: true, bpm: 120, rewind: true, stopAt: 1.5 });
    r.run(1.5);
    expect(r.mirror()[M.playing]).toBe(0);
    expect(r.mirror()[M.posSamples]).toBe(0.75 * SR);
    r.sound.close();
  });

  it('leaves a running take alone when the screen seeks and plays', async () => {
    const r = await rig();
    r.sound.rig.captureHost.send([command(0, CMD.record, 0, 0, 0, 0, 0, 0)]);
    r.sound.transport({ bpm: 120, seek: 4, playing: true, loop: null });
    r.run(0.5);
    expect(r.mirror()[M.recState]).toBe(3);
    expect(r.mirror()[M.posSamples]).toBe(0.5 * SR);
    r.sound.close();
  });

  it('plays a take as a clip on the sample its beat falls on, without the count-in', async () => {
    const r = await rig();
    const data = new Float32Array(SR).fill(0.5);
    const under = {
      state: { timing: { ms: null }, input: 'a', output: 'b' },
      subscribe: () => () => {},
      buffer: async () => ({ sampleRate: SR, numberOfChannels: 1, getChannelData: () => data }),
    };
    const recorder = createRigRecorder(r.context, r.sound.rig, { recorder: () => under });
    r.sound.transport({ bpm: 120 });
    r.run(0.01);
    await recorder.play([{ audio: 'x', at: 2.5, skip: 0, length: 0.5 }], {
      beat: 0,
      countIn: 2,
    });
    r.sound.transport({ playing: true, rewind: true });
    const out = r.run(1.2);
    // Beat 1, as late as everything the engine plays, and faded in over 8 ms.
    const from = 0.5 * SR + r.mirror()[M.latency];
    const first = out.findIndex((v) => Math.abs(v) > 1e-4);
    expect(first - from).toBeGreaterThanOrEqual(0);
    expect(first - from).toBeLessThan(3);
    expect(out[from + 1000]).toBeCloseTo(0.5, 2);
    recorder.stopPlaying();
    r.sound.close();
  });

  it('plays a two-channel take with its left on the left and its right on the right', async () => {
    const r = await rig();
    const sides = [new Float32Array(SR).fill(0.5), new Float32Array(SR).fill(-0.25)];
    const under = {
      state: { timing: { ms: null }, input: 'a', output: 'b' },
      subscribe: () => () => {},
      buffer: async () => ({
        sampleRate: SR,
        numberOfChannels: 2,
        getChannelData: (c) => sides[c],
      }),
    };
    const recorder = createRigRecorder(r.context, r.sound.rig, { recorder: () => under });
    r.sound.transport({ bpm: 120 });
    r.run(0.01);
    await recorder.play([{ audio: 'x', at: 0, skip: 0, length: 1 }]);
    r.sound.transport({ playing: true, rewind: true });
    const [left, right] = r.engine.render(SR / 2);
    expect(left[SR / 4]).toBeCloseTo(0.5, 2);
    expect(right[SR / 4]).toBeCloseTo(-0.25, 2);
    r.sound.close();
  });

  it('plays a take through its track’s effects, and leaves the others as they are', async () => {
    const r = await rig();
    const data = new Float32Array(SR).map((_, i) => Math.sin((2 * Math.PI * 100 * i) / SR) / 2);
    const under = {
      state: { timing: { ms: null }, input: 'a', output: 'b' },
      subscribe: () => () => {},
      buffer: async () => ({ sampleRate: SR, numberOfChannels: 1, getChannelData: () => data }),
    };
    const recorder = createRigRecorder(r.context, r.sound.rig, { recorder: () => under });
    r.sound.transport({ bpm: 120 });
    const heard = async (chains) => {
      recorder.setTakeChains(chains);
      r.run(0.3);
      await recorder.play([{ audio: 'x', track: 'voice', at: 0, skip: 0, length: 1 }]);
      r.sound.transport({ playing: true, rewind: true });
      const out = r.run(0.6).subarray(SR / 4, SR / 2);
      r.sound.transport({ playing: false });
      return loudest(out);
    };
    const chain = buildPlan({
      tempo: 120,
      pitchKey: { tonic: 0, mode: 'major' },
      master: { level: 0 },
      // Telephone cuts below 400 Hz: a 100 Hz tone all but goes.
      tracks: [{ id: 'voice', chain: soundChain('telephone'), level: 0, pan: 0 }],
    }).tracks[0].racks;
    const dry = await heard({});
    expect(dry).toBeCloseTo(0.5, 1);
    expect(await heard({ voice: chain })).toBeLessThan(dry / 3);
    expect(await heard({ other: chain })).toBeCloseTo(dry, 1);
    r.sound.close();
  });

  it('reuses the oldest of its 128 take slots, never one that is about to play', async () => {
    const r = await rig();
    // Take n is a quarter of a second at its own level.
    const level = (n) => 0.1 + n * 0.005;
    const under = {
      state: { timing: { ms: null }, input: 'a', output: 'b' },
      subscribe: () => () => {},
      buffer: async (n) => ({
        sampleRate: SR,
        numberOfChannels: 1,
        getChannelData: () => new Float32Array(SR / 4).fill(level(n)),
      }),
    };
    const recorder = createRigRecorder(r.context, r.sound.rig, { recorder: () => under });
    const loaded = vi.spyOn(r.sound.rig.host, 'loadSource');
    const piece = (audio, at = 0) => ({ audio, at, skip: 0, length: 0.25 });
    /** The level heard in the middle of each quarter second of `list`. */
    const hear = async (list) => {
      await recorder.play(list, { beat: 0 });
      r.sound.transport({ playing: true, bpm: 120, rewind: true });
      const out = r.run(0.25 * list.length + 0.05);
      r.sound.transport({ playing: false });
      r.run(0.05);
      return list.map((_, i) => out[(0.25 * i + 0.125) * SR]);
    };
    for (let n = 0; n < 128; n += 1) await recorder.play([piece(n)]);
    expect(loaded.mock.calls.map(([slot]) => slot)).toEqual([...Array(128).keys()]);
    // Take 0 is the oldest but is in this list, so take 1 makes room for take 128.
    const both = await hear([piece(0), piece(128, 0.25)]);
    expect(loaded.mock.calls.at(-1)[0]).toBe(1);
    expect(both[0]).toBeCloseTo(level(0), 3);
    expect(both[1]).toBeCloseTo(level(128), 3);
    // Take 1 is loaded again, into the place of the next oldest, and is itself again.
    const again = await hear([piece(1)]);
    expect(loaded.mock.calls).toHaveLength(130);
    expect(loaded.mock.calls.at(-1)[0]).toBe(0);
    expect(again[0]).toBeCloseTo(level(1), 3);
    r.sound.close();
  });
});

describe('what I hear on Record', () => {
  const peakOfBeat = async (levels) => {
    const r = await rig();
    r.sound.apply(beat());
    if (levels) r.sound.levels(levels);
    r.sound.transport({ playing: true, bpm: 120, rewind: true });
    return loudest(r.run(1));
  };

  it('turns the music down', async () => {
    const full = await peakOfBeat();
    expect(await peakOfBeat({ music: 50 })).toBeCloseTo(full / 2, 2);
    expect(await peakOfBeat({ music: 0 })).toBeLessThan(1e-4);
  });

  it('rings after a burst at the input only when the reverb is on', async () => {
    const after = async (reverb) => {
      const r = await rig();
      r.sound.levels({ reverb });
      r.sound.rig.captureHost.send([command(0, CMD.arm, 0, 1, 2)]);
      r.run(0.1);
      const burst = new Float32Array(4800).map((_, i) => Math.sin(i / 8) / 2);
      const during = loudest(r.engine.render(4800, burst)[0]);
      r.engine.render(4800);
      return { during, tail: loudest(r.engine.render(4800)[0]) };
    };
    const wet = await after(true);
    const dry = await after(false);
    expect(dry.during).toBeGreaterThan(0.1);
    expect(dry.tail).toBeLessThan(1e-4);
    expect(wet.tail).toBeGreaterThan(1e-3);
  });

  it('hears the voice through its own chain, with the reverb after it or left out', async () => {
    const r = await rig();
    const sent = vi.spyOn(r.sound.rig.host, 'send');
    const arm = (hear) => {
      r.sound.rig.captureHost.send([command(0, CMD.arm, INPUT_TRACK, 1, hear)]);
      const [one] = sent.mock.calls.at(-1)[0];
      return [one[2], one[4]];
    };
    expect(arm(1)).toEqual([INPUT_TRACK, 1]); // through the chain, reverb off
    expect(arm(2)).toEqual([INPUT_TRACK, 2]); // no chain, no reverb: direct
    r.sound.levels({ reverb: true });
    expect(arm(2)).toEqual([INPUT_TRACK, 1]);
    expect(arm(0)).toEqual([INPUT_TRACK, 0]);
  });

  it('keeps the reverb out of the take', async () => {
    const r = await rig();
    r.sound.levels({ reverb: true });
    const capture = createEngineCapture({ host: r.sound.rig.captureHost, rate: SR });
    capture.arm({ hear: 'direct' });
    capture.start({ beat: 0 });
    const burst = new Float32Array(4800).map((_, i) => Math.sin(i / 8) / 2);
    r.engine.render(4800, burst);
    r.engine.render(9600);
    const done = capture.stop();
    r.engine.render(4800);
    const take = await done;
    expect(take.data.length).toBeGreaterThan(9600);
    expect(loudest(take.data.subarray(0, 4800))).toBeGreaterThan(0.4);
    expect(loudest(take.data.subarray(6000))).toBeLessThan(1e-6);
  });

  it('hears the input through the reverb on a track of its own, and records it dry', async () => {
    const r = await rig();
    const sent = [];
    const send = r.sound.rig.host.send;
    r.sound.rig.host.send = (list) => (sent.push(...list), send(list));
    r.sound.levels({ reverb: true, me: 80 });
    r.sound.rig.captureHost.send([command(0, CMD.arm, 0, 1, 2)]);
    const armed = () => sent.filter((c) => c[1] === CMD.arm).map((c) => [c[2], c[4]]);
    expect(armed().at(-1)).toEqual([INPUT_TRACK, 1]); // through the track's effects
    r.sound.levels({ reverb: false });
    expect(armed().at(-1)).toEqual([INPUT_TRACK, 2]); // direct
    r.sound.rig.captureHost.send([command(0, CMD.arm, 0, 1, 0)]);
    r.sound.levels({ reverb: true });
    expect(armed().at(-1)).toEqual([INPUT_TRACK, 0]); // still not heard
  });
});
