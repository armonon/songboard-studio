// The bench scene: N tracks of generated audio, M effects on each, a tuner on K of them, the
// drum kit on the step clock, a tempo change and a loop. One description, used three ways:
// the bench page (real time), the offline render worker, and the native-against-WebAssembly
// comparison (wasm/engine/test/compare.mjs). Everything is generated from fixed seeds, so
// two runs of the same options give the same samples.
import {
  CMD,
  DRUM,
  EQ,
  FX,
  LIMITS,
  MASTER,
  TRACK,
  command,
  returnChain,
} from './engineProtocol.js';

const SOURCE_SECONDS = 8;
const SOURCE_KINDS = ['voice', 'pad', 'bursts', 'bass'];

function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 31 - 1;
  };
}

/** One generated source: { channels: [Float32Array, ...] }. */
export function makeSource(kind, sampleRate) {
  const frames = Math.round(SOURCE_SECONDS * sampleRate);
  const left = new Float32Array(frames);
  if (kind === 'voice') {
    // A sung-like line, a little out of tune, with vibrato, leaps and gaps: work for the tuner.
    const notes = [57, 60, 64, 62, 0, 69, 65, 57, 0, 55, 62, 67, 64, 60, 59, 0];
    let phase = 0;
    let level = 0;
    const glide = Math.exp(-1 / (0.005 * sampleRate));
    for (let i = 0; i < frames; i += 1) {
      const t = i / sampleRate;
      const note = notes[Math.floor(t / 0.5) % notes.length];
      level = glide * level + (1 - glide) * (note ? 0.25 : 0);
      const midi = (note || 60) + 0.2 + 0.15 * Math.sin(2 * Math.PI * 5.5 * t);
      phase += (2 * Math.PI * 440 * 2 ** ((midi - 69) / 12)) / sampleRate;
      let v = 0;
      for (let h = 1; h <= 6; h += 1) v += Math.sin(phase * h) / h;
      left[i] = v * level;
    }
    return { channels: [left] };
  }
  if (kind === 'pad') {
    const right = new Float32Array(frames);
    const chord = [220, 277.18, 329.63, 415.3];
    for (let i = 0; i < frames; i += 1) {
      const t = i / sampleRate;
      const swell = 0.5 - 0.5 * Math.cos((2 * Math.PI * t) / 4);
      let a = 0;
      let b = 0;
      for (let n = 0; n < chord.length; n += 1) {
        a += Math.sin(2 * Math.PI * chord[n] * t + n);
        b += Math.sin(2 * Math.PI * chord[n] * 1.003 * t + 2 * n);
      }
      left[i] = 0.06 * swell * a;
      right[i] = 0.06 * swell * b;
    }
    return { channels: [left, right] };
  }
  if (kind === 'bursts') {
    const next = random(1234);
    for (let i = 0; i < frames; i += 1) {
      const t = (i / sampleRate) % 0.5;
      left[i] = 0.2 * next() * Math.exp(-t / 0.06);
    }
    return { channels: [left] };
  }
  const line = [55, 55, 82.41, 73.42, 55, 98, 82.41, 61.74];
  let phase = 0;
  for (let i = 0; i < frames; i += 1) {
    const t = i / sampleRate;
    const step = Math.floor(t / 0.5) % line.length;
    phase += (2 * Math.PI * line[step]) / sampleRate;
    left[i] =
      0.25 * Math.sin(phase) * Math.min(1, ((t % 0.5) * 200) / 1) * Math.exp(-(t % 0.5) / 0.4);
  }
  return { channels: [left] };
}

/**
 * Builds the scene. Returns:
 *   config    what sat_engine_create needs
 *   sources   [{ slot, kind }] (generate with makeSource)
 *   commands  set-up commands, all for frame 0 of the scene, then play at `playFrame`
 *   options   the options as used, for reports
 */
export function buildScene(given = {}) {
  const options = {
    sampleRate: 48000,
    tracks: 16,
    effects: 2,
    tuners: 0,
    drums: true,
    tempoChange: true,
    loop: true,
    playFrame: 4800,
    ...given,
  };
  const tracks = Math.max(1, Math.min(LIMITS.tracks, Math.round(options.tracks)));
  const effects = Math.max(0, Math.min(LIMITS.slots - 1, Math.round(options.effects)));
  const tuners = Math.max(0, Math.min(tracks, Math.round(options.tuners)));
  const order = [FX.eq, FX.echo, FX.eq, FX.gain, FX.eq, FX.echo, FX.gain];
  const echoesPerTrack = order.slice(0, effects).filter((type) => type === FX.echo).length;
  const config = {
    sampleRate: options.sampleRate,
    maxBlock: 128,
    tracks,
    tunerPool: tuners,
    echoPool: echoesPerTrack * tracks + 1,
  };
  const out = [];
  const add = (...args) => out.push(command(0, ...args));

  add(CMD.tempoBegin);
  add(CMD.tempoPoint, 0, 0, 0, 0, 120);
  if (options.tempoChange) {
    add(CMD.tempoPoint, 0, 0, 0, 32, 96);
    add(CMD.tempoPoint, 0, 0, 0, 48, 132);
  }
  add(CMD.tempoEnd);
  add(CMD.signature, 4, 4);

  const frames = Math.round(SOURCE_SECONDS * options.sampleRate);
  const drumTrack = options.drums ? tracks - 1 : -1;
  const level = -9 - 10 * Math.log10(tracks);
  let clip = 0;
  for (let t = 0; t < tracks; t += 1) {
    const tuned = t < tuners;
    const source = tuned ? 0 : 1 + (t % (SOURCE_KINDS.length - 1));
    if (t === drumTrack) {
      add(CMD.trackParam, t, TRACK.source, 0, 1);
    } else {
      for (let start = 0; start < 64; start += 16) {
        // Each track starts a little further into its source, so the tracks are not copies.
        const offset = (t * 3301) % 20000;
        add(CMD.clipSet, clip, t, source, start, offset, frames - offset);
        clip += 1;
      }
    }
    add(CMD.trackParam, t, TRACK.gainDb, 0, t === drumTrack ? level + 3 : level);
    add(CMD.trackParam, t, TRACK.pan, 0, tracks > 1 ? -0.8 + (1.6 * t) / (tracks - 1) : 0);
    add(CMD.trackParam, t, TRACK.send1, 0, 0.15);
    add(CMD.trackParam, t, TRACK.send2, 0, 0.1);
    let slot = 0;
    if (tuned) {
      add(CMD.insertSet, t, slot, FX.tuner);
      slot += 1;
    }
    for (let k = 0; k < effects; k += 1, slot += 1) {
      const type = order[k];
      add(CMD.insertSet, t, slot, type);
      if (type === FX.eq) {
        add(CMD.insertParam, t, slot, 0, [EQ.bell, EQ.highShelf, EQ.highPass][k % 3]);
        add(CMD.insertParam, t, slot, 1, 200 + 150 * t + 400 * k);
        add(CMD.insertParam, t, slot, 2, k % 2 ? -4 : 3);
        add(CMD.insertParam, t, slot, 3, 0.9);
      } else if (type === FX.echo) {
        add(CMD.insertParam, t, slot, 0, Math.round(options.sampleRate * (0.12 + 0.011 * t)));
        add(CMD.insertParam, t, slot, 1, 0.35);
        add(CMD.insertParam, t, slot, 2, 0.25);
      } else {
        add(CMD.insertParam, t, slot, 0, -1);
      }
    }
  }
  add(CMD.insertSet, returnChain(0), 0, FX.echo);
  add(CMD.insertParam, returnChain(0), 0, 0, Math.round(options.sampleRate * 0.375));
  add(CMD.insertParam, returnChain(0), 0, 1, 0.5);
  add(CMD.insertParam, returnChain(0), 0, 2, 1);
  add(CMD.insertSet, returnChain(1), 0, FX.eq);
  add(CMD.insertParam, returnChain(1), 0, 0, EQ.lowPass);
  add(CMD.insertParam, returnChain(1), 0, 1, 1800);
  if (options.drums) {
    add(CMD.drumParam, DRUM.swing, 0, 0, 0.2);
    for (let step = 0; step < 16; step += 1) {
      if (step % 4 === 0) add(CMD.drumParam, DRUM.cell + step, 0, 0, 1);
      if (step % 8 === 4) add(CMD.drumParam, DRUM.cell + 64 + step, 0, 0, 0.9);
      if (step % 2 === 0) add(CMD.drumParam, DRUM.cell + 128 + step, 0, 0, 0.6);
      if (step === 14) add(CMD.drumParam, DRUM.cell + 3 * 64 + step, 0, 0, 0.5);
    }
  }
  add(CMD.masterParam, MASTER.ceilingDb, 0, 0, -1);
  if (options.loop) add(CMD.loop, 1, 0, 0, 0, 64);
  out.push(command(options.playFrame, CMD.play));

  return {
    config,
    sources: SOURCE_KINDS.map((kind, slot) => ({ slot, kind })),
    commands: out,
    options: { ...options, tracks, effects, tuners },
  };
}
