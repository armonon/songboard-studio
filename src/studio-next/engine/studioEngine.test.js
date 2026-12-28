// The studio's adapter against the real WebAssembly engine, run in this thread. The "live"
// host here is the engine plus a clock that moves when audio is rendered; the worklet and the
// browser's own audio are covered by wasm/engine/test/chrome-switchover.mjs.
// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  audioClip,
  audioTrack,
  emptyArrangement,
  splitClip,
  moveClips,
  resizeClip,
} from '../../utils/arrangementModel.js';
import { newEffect } from '../../utils/arrangementEffects.js';
import { createDirectEngine } from './directEngine.js';
import { AudioStore, CHUNK_BYTES } from './audioStore.js';
import { EngineSession } from './engineSession.js';
import { LIMITS, M } from './engineProtocol.js';
import { StudioEngine, unsupportedBy } from './studioEngine.js';

vi.mock('tone', () => ({ connect: () => {} }));

const SR = 48000;
const bytes = readFileSync(new URL('./sattari-engine.wasm', import.meta.url));

// Generated audio, a different one per name; "slow" files are at 44.1 kHz.
const rateOf = (name) => (name.startsWith('slow') ? 44100 : SR);
function span(name, from, count) {
  const rate = rateOf(name);
  const hz = 110 + 37 * (name.length + name.charCodeAt(name.length - 1));
  return [0, 1].slice(0, name.startsWith('mono') ? 1 : 2).map((c) =>
    Float32Array.from({ length: count }, (_, k) => {
      const i = from + k;
      return (
        0.2 * Math.sin((2 * Math.PI * hz * (i + 11 * c)) / rate) +
        0.05 * Math.sin((2 * Math.PI * 3.3 * hz * i) / rate)
      );
    })
  );
}
const providers = {
  file: async (_raw, id, seconds) => ({
    channels: span(id, 0, 0).length,
    rate: rateOf(id),
    frames: Math.ceil(seconds * rateOf(id)) + 2,
    seconds,
    read: async (from, count) => span(id, from, count),
  }),
};

async function rig({ budget } = {}) {
  const engine = await createDirectEngine(bytes, {
    sampleRate: SR,
    tracks: LIMITS.tracks,
    echoPool: 64,
  });
  const raw = { currentTime: 0, sampleRate: SR, audioWorklet: {} };
  const owner = {
    context: { rawContext: raw },
    generation: 0,
    cursor: 0,
    playing: false,
    playbackMaster: () => ({ input: {}, nodes: [] }),
  };
  const host = {
    node: { disconnect() {} },
    origin: () => 0,
    mirror: () => engine.mirror(),
    stats: () => null,
  };
  const live = {
    host,
    session: new EngineSession({ post: engine.post, sampleRate: SR }),
    store: new AudioStore(engine.post, budget),
  };
  const out = [[], []];
  const next = new StudioEngine(owner, {
    liveHost: async () => live,
    bytes: async () => bytes,
    providers,
    connect: () => {},
  });
  const run = async (seconds) => {
    const channels = engine.render(Math.round((seconds * SR) / 128) * 128);
    channels.forEach((channel, c) => out[c].push(channel));
    raw.currentTime = engine.frame() / SR;
  };
  const audio = (c = 0) => {
    const all = new Float32Array(out[c].reduce((n, part) => n + part.length, 0));
    let at = 0;
    for (const part of out[c]) {
      all.set(part, at);
      at += part.length;
    }
    return all;
  };
  // The frame of the first sample of the song in the live output.
  const start = () => Math.round(owner.startedAt * SR);
  return { engine, owner, next, run, audio, start, live };
}

const settings = { bpm: 97, level: 100 };

function project() {
  const result = emptyArrangement();
  const one = audioTrack('One');
  const first = audioClip('stereo-a', 'a', 2.7, 0.3137);
  Object.assign(first, { offset: 0.5, sourceDuration: 6, fadeIn: 0.4, fadeOut: 0.7 });
  first.automation = {
    volume: [
      { time: 0, value: 100 },
      { time: 2.7, value: 40 },
    ],
    pan: [],
    filter: [
      { time: 0, value: 300 },
      { time: 2, value: 12000 },
    ],
  };
  one.clips.push(first);
  one.pan = -0.4;
  one.gain = 80;
  const eq = newEffect('eq');
  eq.params = { low: 6, mid: -4, high: 3 };
  const echo = newEffect('echo');
  one.effects = [eq, echo];
  const two = audioTrack('Two');
  const second = audioClip('slow-b', 'b', 3, 1.0001);
  second.sourceDuration = 6;
  two.clips.push(...splitClip(second, 2.2));
  two.automation = {
    volume: [
      { time: 0, value: 20 },
      { time: 3, value: 120 },
    ],
    pan: [
      { time: 1, value: -1 },
      { time: 4, value: 1 },
    ],
  };
  const three = audioTrack('Three');
  const third = audioClip('mono-c', 'c', 2, 2.5);
  Object.assign(third, { sourceDuration: 6, rate: 1.25 });
  three.clips.push(third);
  result.tracks.push(one, two, three);
  return result;
}

const dB = (a, b) => {
  let diff = 0;
  let level = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff += (a[i] - b[i]) ** 2;
    level += b[i] ** 2;
  }
  return diff === 0 ? -Infinity : 10 * Math.log10(diff / level);
};

// The engine's export of `data`, from `from` frames for `frames`.
const exportOf = (next, data, from, frames, key = 'k') =>
  next.renderEngine(data, settings, key, from, frames, 0, SR);

const largestStep = (x) => {
  let worst = 0;
  for (let i = 1; i < x.length; i += 1) worst = Math.max(worst, Math.abs(x[i] - x[i - 1]));
  return worst;
};

describe('the studio on the WebAssembly engine', () => {
  it('plays live exactly what it exports', async () => {
    const { next, run, audio, start } = await rig();
    const data = project();
    expect(await next.play(data, 0, settings, null, 0)).toBe(true);
    await run(7);
    const frames = 6 * SR;
    const offline = await exportOf(next, data, 0, frames);
    for (const c of [0, 1]) {
      const live = audio(c).subarray(start(), start() + frames);
      expect(live.some((v) => Math.abs(v) > 0.05)).toBe(true);
      expect(dB(live, offline[c])).toBeLessThanOrEqual(-100);
    }
    next.pause();
  });

  it('exports in sections that join without a seam', async () => {
    const { next } = await rig();
    const data = project();
    const whole = await exportOf(next, data, 0, 5 * SR, 'whole');
    const one = await exportOf(next, data, 0, 2 * SR, 'parts');
    const two = await exportOf(next, data, 2 * SR, 3 * SR, 'parts');
    for (const c of [0, 1]) {
      expect(dB(one[c], whole[c].subarray(0, 2 * SR))).toBeLessThanOrEqual(-100);
      expect(dB(two[c], whole[c].subarray(2 * SR))).toBeLessThanOrEqual(-100);
    }
  });

  it('starts from the middle of a clip with its fades and curves where they were', async () => {
    const { next, run, audio, start, owner } = await rig();
    const data = project();
    data.tracks[0].effects = []; // an echo's tail from before the start point is not rebuilt
    await next.play(data, 2.5, settings, null, 0);
    await run(2);
    const offline = await exportOf(next, data, Math.round(2.5 * SR), SR);
    // The curve on the low-pass restarts from silence, so allow its first few milliseconds.
    const live = audio().subarray(start() + 480, start() + SR);
    expect(dB(live, offline[0].subarray(480))).toBeLessThanOrEqual(-100);
    expect(owner.cursor).toBe(2.5);
    next.pause();
  });

  it('loops on the sample and reports the position inside the loop', async () => {
    const { next, run, audio, start } = await rig();
    const data = project();
    data.tracks = [data.tracks[2]];
    const loop = { start: 3, end: 4 };
    await next.play(data, 3, settings, loop, 0);
    await run(3.5);
    const out = audio().subarray(start());
    const second = out.subarray(SR, 2 * SR);
    const third = out.subarray(2 * SR, 3 * SR);
    expect(dB(third.subarray(100), second.subarray(100))).toBeLessThanOrEqual(-100);
    expect(next.position()).toBeGreaterThanOrEqual(3);
    expect(next.position()).toBeLessThan(4);
    next.pause();
  });

  it('applies a move, a trim, a split, a mute and a pan while playing, without restarting', async () => {
    const { next, run, audio, start, owner } = await rig();
    let data = emptyArrangement();
    const track = audioTrack('One');
    const clip = audioClip('stereo-a', 'a', 6, 0);
    track.clips.push(clip);
    const other = audioTrack('Two');
    data.tracks.push(track, other);
    await next.play(data, 0, settings, null, 0);
    const startedAt = owner.startedAt;
    const edit = async (change) => {
      data = change(data);
      owner.masterSettings = settings;
      expect(next.updateMix(data)).toBe(true);
      expect(await next.revise(data)).toBe(true);
      await run(0.4);
    };
    await run(0.4);
    await edit((p) => moveClips(p, [clip.id], 0.013, track.id, track.id));
    await edit((p) => ({
      ...p,
      tracks: [{ ...p.tracks[0], clips: [resizeClip(p.tracks[0].clips[0], 5)] }, p.tracks[1]],
    }));
    await edit((p) => ({
      ...p,
      tracks: [{ ...p.tracks[0], clips: splitClip(p.tracks[0].clips[0], 2.5) }, p.tracks[1]],
    }));
    await edit((p) => moveClips(p, [p.tracks[0].clips[0].id], 0, track.id, other.id));
    await edit((p) => ({ ...p, tracks: [{ ...p.tracks[0], pan: 1 }, p.tracks[1]] }));
    await edit((p) => ({ ...p, tracks: [p.tracks[0], { ...p.tracks[1], muted: true }] }));
    expect(owner.startedAt).toBe(startedAt);
    expect(owner.playing).toBe(true);
    // The loudest the source itself steps between two samples, plus the 8 ms crossfade.
    const source = span('stereo-a', 0, 6 * SR)[0];
    const out = audio().subarray(start());
    expect(largestStep(out)).toBeLessThan(largestStep(source) + 2 * (0.25 / (0.008 * SR)));
    const mirror = next.live.host.mirror();
    expect(mirror[M.droppedFrames]).toBe(0);
    expect(mirror[M.playing]).toBe(1);
    next.pause();
  });

  it('keeps a long file in windows and follows the playhead', async () => {
    const budget = 40 * CHUNK_BYTES; // 27 s of audio at 48 kHz
    const { next, run, audio, start, live } = await rig({ budget });
    const data = emptyArrangement();
    const track = audioTrack('Long');
    const clip = audioClip('long-a', 'long', 600, 0);
    track.clips.push(clip);
    data.tracks.push(track);
    await next.play(data, 0, settings, null, 0);
    for (let i = 0; i < 80; i += 1) {
      await run(0.5);
      await next.fill(next.position(), null);
    }
    expect(live.store.bytes()).toBeLessThanOrEqual(budget);
    expect(next.live.host.mirror()[M.droppedFrames]).toBe(0);
    const source = span('long-a', 0, 39 * SR)[0];
    const out = audio().subarray(start(), start() + 39 * SR);
    // Past the 5 ms fade-in: the file, at -3 dB for a mono clip's pan law or unity here.
    expect(dB(out.subarray(SR), source.subarray(SR, 39 * SR))).toBeLessThanOrEqual(-100);
    next.pause();
  }, 60_000);

  it('plays silence and counts it past the memory budget, and keeps going', async () => {
    const { next, run, live, owner } = await rig({ budget: CHUNK_BYTES });
    const data = emptyArrangement();
    const track = audioTrack('One');
    track.clips.push(audioClip('stereo-a', 'a', 6, 0));
    data.tracks.push(track);
    await next.play(data, 0, settings, null, 0);
    await run(2);
    expect(live.store.pastBudget).toBe(true);
    expect(next.status().droppedFrames).toBeGreaterThan(0);
    expect(owner.playing).toBe(true);
    next.pause();
  });

  it('plays the old compressor, space, heat and width', async () => {
    const { next } = await rig();
    const plain = project();
    plain.tracks[0].effects = [];
    const dry = await exportOf(next, plain, 0, 2 * SR, 'dry');
    for (const type of ['comp', 'space', 'heat', 'imager']) {
      const data = project();
      const effect = newEffect(type);
      if (type === 'comp') Object.assign(effect.params, { threshold: -30, ratio: 8 });
      if (type === 'imager') effect.params.width = 0;
      data.tracks[0].effects = [effect];
      expect(unsupportedBy(data, settings, SR)).toEqual([]);
      const wet = await exportOf(next, data, 0, 2 * SR, type);
      expect(wet[0].every(Number.isFinite)).toBe(true);
      expect(dB(wet[0], dry[0])).toBeGreaterThan(-40);
      // The old compressor makes up its own gain: it must not come out much quieter.
      const rms = (x) => Math.sqrt(x.reduce((sum, v) => sum + v * v, 0) / x.length);
      if (type === 'comp') expect(rms(wet[0])).toBeGreaterThan(0.5 * rms(dry[0]));
      effect.bypass = true;
      const bypassed = await exportOf(next, data, 0, 2 * SR, `${type}-off`);
      expect(dB(bypassed[0], dry[0])).toBeLessThanOrEqual(-100);
    }
  }, 30000);

  it('takes effects in and out while playing without a step or a gap', async () => {
    const { next, run, audio, start } = await rig();
    const data = project();
    data.tracks = data.tracks.slice(0, 1);
    const clip = data.tracks[0].clips[0];
    Object.assign(clip, { fadeIn: 0, fadeOut: 0, automation: { volume: [], pan: [], filter: [] } });
    data.tracks[0].effects = [];
    await next.play(data, 0, settings, null, 0);
    await run(0.6);
    const edit = async (effects) => {
      data.tracks[0].effects = effects;
      await next.revise(data);
      await run(0.4);
    };
    const width = newEffect('imager');
    width.params.width = 1.4;
    await edit([width]);
    const heat = newEffect('heat');
    await edit([width, heat]);
    await edit([heat]);
    await edit([]);
    const heard = audio(0).subarray(start(), start() + 2 * SR);
    // From just after the clip's own start (0.31 s), which is meant to be abrupt.
    const settled = Math.round(0.35 * SR);
    // The test tone is high, so its own sample-to-sample steps are large: compare with them.
    // (The click check on a low tone is in wasm/engine/test/engine_check.cpp.)
    const own = largestStep(heard.subarray(settled, Math.round(0.6 * SR)));
    expect(largestStep(heard.subarray(settled))).toBeLessThan(1.5 * own);
    let quiet = 0;
    let gaps = 0;
    for (let i = settled; i < heard.length; i += 1) {
      quiet = Math.abs(heard[i]) < 0.002 ? quiet + 1 : 0;
      if (quiet === 96) gaps += 1;
    }
    expect(gaps).toBe(0);
    next.pause();
  });

  it('sends to the return reverb and echo', async () => {
    const { next } = await rig();
    const data = project();
    const dry = await exportOf(next, data, 0, 4 * SR, 'none');
    for (const bus of ['a', 'b']) {
      data.tracks[0].sends = { a: 0, b: 0, [bus]: 80 };
      expect(unsupportedBy(data, settings, SR)).toEqual([]);
      const sent = await exportOf(next, data, 0, 4 * SR, `send-${bus}`);
      expect(sent[0].every(Number.isFinite)).toBe(true);
      // The send is heard, under the direct sound, and it goes on after the clip has ended.
      expect(dB(sent[0], dry[0])).toBeGreaterThan(-30);
      expect(dB(sent[0], dry[0])).toBeLessThan(3);
    }
    const muted = { ...settings, returns: { b: { muted: true } } };
    const quiet = await next.renderEngine(data, muted, 'muted', 0, 4 * SR, 0, SR);
    expect(dB(quiet[0], dry[0])).toBeLessThanOrEqual(-100);
  });
});
