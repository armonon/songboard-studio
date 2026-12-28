// The mix as samples, without an audio device: the same MixCore as the worklet, block by block.
import { BLOCK, MasterStage, MixCore, fromDb, toDb } from './mixCore.js';

const LOUDNESS = 11;

/** Frames of the song itself. */
export const songFrames = (sources) =>
  Math.max(0, ...Object.values(sources).map((s) => s.l.length));

/**
 * Renders `plan` for `frames` frames (default: the song), plus `tail` more. The effects' delay
 * is taken out, so sample 0 is the song's sample 0.
 */
export function renderPlan(x, rate, sources, plan, { frames, tail = 0 } = {}) {
  const core = new MixCore(x, rate);
  core.setSources(sources);
  core.setPlan(plan);
  core.seek(0);
  const length = (frames ?? songFrames(sources)) + tail;
  const skip = core.latency();
  const l = new Float32Array(length);
  const r = new Float32Array(length);
  const readings = {};
  for (let at = 0; at < length + skip; at += BLOCK) {
    core.process(BLOCK);
    for (let i = 0; i < BLOCK; i += 1) {
      const to = at + i - skip;
      if (to >= 0 && to < length) {
        l[to] = core.outL[i];
        r[to] = core.outR[i];
      }
    }
  }
  core.destroy();
  return { l, r, readings };
}

/** The same Finish stage as in MixCore, over samples already mixed. */
export function applyStage(x, rate, { l, r }, finish) {
  const stage = new MasterStage(x, rate, finish);
  const skip = stage.latency();
  const out = { l: new Float32Array(l.length), r: new Float32Array(l.length) };
  const bl = new Float32Array(BLOCK);
  const br = new Float32Array(BLOCK);
  for (let at = 0; at < l.length + skip; at += BLOCK) {
    bl.fill(0);
    br.fill(0);
    if (at < l.length) {
      bl.set(l.subarray(at, at + BLOCK));
      br.set(r.subarray(at, at + BLOCK));
    }
    stage.run(bl, br, BLOCK);
    for (let i = 0; i < BLOCK; i += 1) {
      const to = at + i - skip;
      if (to >= 0 && to < l.length) {
        out.l[to] = bl[i];
        out.r[to] = br[i];
      }
    }
  }
  stage.destroy();
  return out;
}

/** Loudness and peaks by the rack's meter (ITU-R BS.1770, true peak by 4x). */
export function measure(x, rate, { l, r }) {
  const meter = x.sat_rack_create(LOUDNESS);
  x.sat_rack_prepare(meter, rate, BLOCK);
  const pl = x.malloc(BLOCK * 4);
  const pr = x.malloc(BLOCK * 4);
  // A little silence after the end, so the last peaks come through the meter's filter.
  for (let at = 0; at < l.length + BLOCK; at += BLOCK) {
    const left = new Float32Array(x.memory.buffer, pl, BLOCK);
    const right = new Float32Array(x.memory.buffer, pr, BLOCK);
    left.fill(0);
    right.fill(0);
    if (at < l.length) {
      left.set(l.subarray(at, at + BLOCK));
      right.set(r.subarray(at, at + BLOCK));
    }
    x.sat_rack_process(meter, pl, pr, pl, pr, BLOCK);
  }
  const get = (i) => x.sat_rack_get(meter, i);
  const result = {
    lufs: get(2),
    truePeakDb: get(4),
    maxMomentaryLufs: get(5),
    samplePeakDb: get(7),
  };
  x.sat_rack_destroy(meter);
  x.free(pl);
  x.free(pr);
  return result;
}

export { fromDb, toDb };
