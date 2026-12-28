// The mix, one block at a time: every track through its effects, level and left-or-right, the
// sum through the master, and (for Finish) a gain and the true-peak limiter. The audio
// worklet and the offline render both run this, so an export is what was heard.
//
// It takes a "plan" (see plan.js) and the tracks' samples. That is the whole interface between
// the screens and the sound: the mixer engine can take its place by reading the same plan.
// Only process() runs per block; setPlan() allocates and runs between blocks.

export const BLOCK = 128;
const LIMITER = 10;
const MODEL = 22; // a player's own amp model (guitar/modelModule.js)

/**
 * The amp models this realm (the worklet, or the export worker) has been handed, by id:
 * { head, weights, quick }. A rack entry names one with `model: id`. `quick` is the page's
 * word that building it takes a small part of one block (guitar/modelStore.js measures it).
 */
export const modelData = new Map();
const RAMP = 0.02; // seconds, for levels

export const fromDb = (db) => 10 ** (db / 20);
export const toDb = (gain) => (gain > 1e-9 ? 20 * Math.log10(gain) : -180);

/** Left and right gains for a position from -50 to 50. The middle leaves both as they are. */
export function panGains(pan) {
  const p = Math.max(-1, Math.min(1, pan / 50));
  return [p <= 0 ? 1 : Math.cos((p * Math.PI) / 2), p >= 0 ? 1 : Math.cos((p * Math.PI) / 2)];
}

/** One effect of the rack, with its own block buffers in the module's memory. */
class Unit {
  constructor(x, rate, spec, bpm) {
    this.x = x;
    this.rate = rate;
    this.type = spec.type;
    this.params = {};
    this.model = null; // the id of the amp model it holds (effect 22 only)
    this.built = 0; // that model in the module's memory
    this.warm = true;
    this.handle = x.sat_rack_create(spec.type);
    x.sat_rack_set_transport(this.handle, bpm, 0, 1);
    this.set(spec);
    x.sat_rack_prepare(this.handle, rate, BLOCK);
  }

  set({ params, bypass = false }) {
    for (const [id, value] of Object.entries(params)) {
      if (this.params[id] !== value) {
        this.params[id] = value;
        this.x.sat_rack_set_param(this.handle, Number(id), value);
      }
    }
    this.x.sat_rack_set_bypass(this.handle, bypass ? 1 : 0);
  }

  latency() {
    return this.x.sat_rack_latency(this.handle);
  }

  reading(i) {
    return this.x.sat_rack_get(this.handle, i);
  }

  /**
   * Builds model `id` and gives it to this amp-model effect (null takes it away). `warm`: with
   * silence already behind it and a spare for the next reset, which takes many blocks and is
   * only for when nothing plays; without, the effect warms it on the sound that is running.
   * False when the effect is still changing over from the last one: try again later.
   */
  giveModel(id, warm) {
    const { x } = this;
    this.freeOld();
    let model = 0;
    if (id !== null) {
      const { head, weights } = modelData.get(id);
      const text = new TextEncoder().encode(head);
      const at = x.malloc(text.length + weights.length * 4 + 8);
      const floats = at + ((text.length + 7) & ~3);
      new Uint8Array(x.memory.buffer).set(text, at);
      new Float32Array(x.memory.buffer, floats, weights.length).set(weights);
      model = x.sat_model_build(
        at,
        text.length,
        floats,
        weights.length,
        this.rate,
        warm ? 1 : 0,
        0,
        0
      );
      x.free(at);
      // The page builds every model once before it hands it over, so this is not expected.
      if (!model) throw new Error('This amp model could not be loaded.');
    }
    if (!x.sat_rack_set_model(this.handle, model)) {
      if (model) x.sat_model_free(model);
      return false;
    }
    this.model = id;
    this.built = model;
    this.warm = warm || id === null;
    this.freeOld();
    return true;
  }

  /** Frees the model the effect has stopped using, if it has let go of one. */
  freeOld() {
    const old = this.x.sat_rack_take_model(this.handle);
    if (!old) return;
    if (old === this.built) this.built = 0; // it failed while playing and was dropped
    this.x.sat_model_free(old);
  }

  /**
   * For when nothing plays: leaves the model as an export would have it, with silence behind
   * it and a spare for the next reset. Both build a model, which takes many blocks.
   */
  settleModel() {
    const { x } = this;
    x.sat_rack_reset(this.handle); // ends a change that was under way
    this.freeOld();
    if (this.model === null) return;
    if (!this.warm || !this.built || x.sat_rack_get(this.handle, 0) < 0.5) {
      this.giveModel(this.model, true);
    } else if (x.sat_rack_get(this.handle, 5) >= 0.5) x.sat_model_refresh(this.built, 0, 0);
  }

  destroy() {
    this.x.sat_rack_destroy(this.handle); // frees the models it holds
  }
}

class Block {
  constructor(x) {
    this.l = x.malloc(BLOCK * 4);
    this.r = x.malloc(BLOCK * 4);
    this.views(x);
  }

  views(x) {
    this.left = new Float32Array(x.memory.buffer, this.l, BLOCK);
    this.right = new Float32Array(x.memory.buffer, this.r, BLOCK);
  }
}

/** A plain delay, to line tracks up when their effects add different delays. */
class Delay {
  constructor(frames) {
    this.frames = frames;
    this.l = new Float32Array(frames);
    this.r = new Float32Array(frames);
    this.at = 0;
  }

  run(left, right, n) {
    if (!this.frames) return;
    for (let i = 0; i < n; i += 1) {
      const l = this.l[this.at];
      const r = this.r[this.at];
      this.l[this.at] = left[i];
      this.r[this.at] = right[i];
      left[i] = l;
      right[i] = r;
      this.at = this.at + 1 === this.frames ? 0 : this.at + 1;
    }
  }
}

/** Finish: a gain (up or down) and the true-peak limiter (BS.1770 4x, the standard measure). */
export class MasterStage {
  constructor(x, rate, { gainDb, ceilingDb }) {
    this.x = x;
    this.block = new Block(x);
    this.unit = null;
    this.rate = rate;
    this.set({ gainDb, ceilingDb });
  }

  set({ gainDb, ceilingDb }) {
    // The limiter's own input gain only goes up; anything down is taken before it.
    this.down = fromDb(Math.min(0, gainDb));
    const spec = { type: LIMITER, params: { 0: ceilingDb, 1: Math.max(0, Math.min(24, gainDb)) } };
    if (this.unit) this.unit.set(spec);
    else this.unit = new Unit(this.x, this.rate, spec, 120);
  }

  latency() {
    return this.unit.latency();
  }

  run(left, right, n) {
    const { block, down } = this;
    for (let i = 0; i < n; i += 1) {
      block.left[i] = left[i] * down;
      block.right[i] = right[i] * down;
    }
    this.x.sat_rack_process(this.unit.handle, block.l, block.r, block.l, block.r, n);
    for (let i = 0; i < n; i += 1) {
      left[i] = block.left[i];
      right[i] = block.right[i];
    }
  }

  destroy() {
    this.unit.destroy();
    this.x.free(this.block.l);
    this.x.free(this.block.r);
  }
}

export class MixCore {
  constructor(x, rate) {
    this.x = x;
    this.rate = rate;
    this.tracks = new Map(); // id -> track state
    this.sources = new Map(); // id -> [left, right]
    this.outL = new Float32Array(BLOCK);
    this.outR = new Float32Array(BLOCK);
    this.master = null;
    this.stage = null;
    this.plan = null;
    this.length = 0;
    this.loopFrames = 0;
    this.looping = false;
    this.wrapped = false;
    this.pos = 0;
    this.monitor = 1;
    // Amp models. `live`: sound is running, so nothing that takes long may be done (the
    // worklet says). `held`: part of the plan is waiting for the sound to stop.
    this.live = false;
    this.held = false;
    const probe = x.sat_rack_create(MODEL); // 0 in the module without the amp-model code
    this.canModels = Boolean(probe);
    if (probe) x.sat_rack_destroy(probe);
  }

  /**
   * The rack entry as this module on this device can play it. An amp model that is not here
   * (the project came from elsewhere, or this is the module without the model code) is played
   * by what the entry names instead (`or`), or left out.
   */
  usable(rack) {
    if (rack.type !== MODEL) return rack;
    if (this.canModels && (rack.model == null || modelData.has(rack.model))) return rack;
    return rack.or ? { ...rack.or, key: rack.key, bypass: rack.bypass } : null;
  }

  /**
   * Gives an amp-model effect the model the plan names. While sound runs, only a model that
   * is quick to build goes in (the effect then brings it in on the running sound and crosses
   * over); any other waits for settle().
   */
  model(unit, id) {
    if (unit.model === id) return;
    if (this.live && id !== null && !modelData.get(id).quick) this.held = true;
    else if (!unit.giveModel(id, !this.live)) this.held = true;
  }

  /**
   * For when nothing plays: what had to wait is done, and every model is left as an export
   * would have it. This builds models, each taking many blocks' time.
   */
  settle() {
    this.live = false;
    if (!this.plan) return;
    this.setPlan(this.plan);
    for (const track of this.tracks.values()) {
      track.units.forEach((unit) => {
        if (unit.type === MODEL) unit.settleModel();
      });
    }
  }

  /** `sources`: { id: { l, r } } of Float32Array. */
  setSources(sources) {
    this.sources = new Map(Object.entries(sources).map(([id, s]) => [id, [s.l, s.r ?? s.l]]));
    this.length = Math.max(0, ...[...this.sources.values()].map(([l]) => l.length));
    // Where a loop comes round: before what rings out after the last bar.
    this.loopFrames = Math.max(0, ...Object.values(sources).map((s) => s.loop ?? s.l.length));
  }

  setPlan(plan) {
    const { x, rate } = this;
    this.plan = plan;
    this.held = false;
    const keep = new Set();
    for (const spec of plan.tracks) {
      keep.add(spec.id);
      let track = this.tracks.get(spec.id);
      if (!track) {
        track = { units: new Map(), block: new Block(x), gain: null, delay: new Delay(0), peak: 0 };
        this.tracks.set(spec.id, track);
      }
      const racks = spec.racks.map((r) => this.usable(r)).filter(Boolean);
      const wanted = new Set(racks.map((r) => r.key));
      for (const [key, unit] of track.units) {
        if (!wanted.has(key)) {
          unit.destroy();
          track.units.delete(key);
        }
      }
      for (const rack of racks) {
        let unit = track.units.get(rack.key);
        if (unit && unit.type !== rack.type) {
          // An amp model in place of the amp, or back: swapping the effect would cut its
          // sound, so while sound runs the one that is playing stays.
          if (this.live) {
            this.held = true;
            continue;
          }
          unit.destroy();
          unit = null;
        }
        if (unit) unit.set(rack);
        else {
          unit = new Unit(x, rate, rack, plan.bpm);
          track.units.set(rack.key, unit);
        }
        if (unit.type === MODEL) this.model(unit, rack.model ?? null);
      }
      track.order = racks.map((r) => track.units.get(r.key));
      const [l, r] = panGains(spec.pan);
      const level = spec.audible ? fromDb(spec.levelDb) : 0;
      track.target = [l * level, r * level];
      if (!track.gain) track.gain = [...track.target];
    }
    for (const [id, track] of this.tracks) {
      if (keep.has(id)) continue;
      track.units.forEach((unit) => unit.destroy());
      x.free(track.block.l);
      x.free(track.block.r);
      this.tracks.delete(id);
    }
    // Every track waits for the slowest one.
    let longest = 0;
    for (const track of this.tracks.values()) {
      track.latency = track.order.reduce((sum, unit) => sum + unit.latency(), 0);
      longest = Math.max(longest, track.latency);
    }
    for (const track of this.tracks.values()) {
      const frames = longest - track.latency;
      if (track.delay.frames !== frames) track.delay = new Delay(frames);
    }
    this.trackLatency = longest;
    this.masterTarget = fromDb(plan.masterDb);
    this.master ??= this.masterTarget;
    if (plan.finish) {
      if (this.stage) this.stage.set(plan.finish);
      else this.stage = new MasterStage(x, rate, plan.finish);
    } else if (this.stage) {
      this.stage.destroy();
      this.stage = null;
    }
  }

  latency() {
    return this.trackLatency + (this.stage ? this.stage.latency() : 0);
  }

  /** Go to a frame, forgetting every tail. */
  seek(frame) {
    this.pos = frame;
    this.wrapped = false;
    for (const track of this.tracks.values()) {
      track.units.forEach((unit) => this.x.sat_rack_reset(unit.handle));
      track.delay = new Delay(track.delay.frames);
      track.gain = [...track.target];
    }
    if (this.stage) this.x.sat_rack_reset(this.stage.unit.handle);
    this.master = this.masterTarget;
  }

  /** The next BLOCK (or fewer) frames into outL and outR. */
  process(n = BLOCK) {
    const { x, outL, outR, pos } = this;
    outL.fill(0);
    outR.fill(0);
    const step = 1 / (RAMP * this.rate);
    const beat = (pos * this.plan.bpm) / (60 * this.rate);
    for (const [id, track] of this.tracks) {
      const { block } = track;
      const source = this.sources.get(id);
      block.left.fill(0);
      block.right.fill(0);
      const wrap = this.looping ? this.loopFrames : 0;
      if (source && wrap) {
        // Round and round: what rang out past the last bar is heard over the next first bar.
        const [sl, sr] = source;
        for (let i = 0; i < n; i += 1) {
          let at = pos + i;
          let again = this.wrapped;
          if (at >= wrap) {
            at %= wrap;
            again = true;
          }
          const over = again && at + wrap < sl.length;
          block.left[i] = (at < sl.length ? sl[at] : 0) + (over ? sl[at + wrap] : 0);
          block.right[i] = (at < sr.length ? sr[at] : 0) + (over ? sr[at + wrap] : 0);
        }
      } else if (source && pos < source[0].length) {
        const end = Math.min(source[0].length, pos + n);
        block.left.set(source[0].subarray(pos, end));
        block.right.set(source[1].subarray(pos, end));
      }
      for (const unit of track.order) {
        x.sat_rack_set_transport(unit.handle, this.plan.bpm, beat, 1);
        x.sat_rack_process(unit.handle, block.l, block.r, block.l, block.r, n);
      }
      track.delay.run(block.left, block.right, n);
      let [gl, gr] = track.gain;
      const [tl, tr] = track.target;
      let peak = 0;
      for (let i = 0; i < n; i += 1) {
        gl = gl < tl ? Math.min(tl, gl + step) : Math.max(tl, gl - step);
        gr = gr < tr ? Math.min(tr, gr + step) : Math.max(tr, gr - step);
        const l = block.left[i] * gl;
        const r = block.right[i] * gr;
        outL[i] += l;
        outR[i] += r;
        const a = Math.max(Math.abs(l), Math.abs(r));
        if (a > peak) peak = a;
      }
      track.gain[0] = gl;
      track.gain[1] = gr;
      track.peak = Math.max(peak, track.peak);
    }
    let gain = this.master;
    const to = this.masterTarget;
    for (let i = 0; i < n; i += 1) {
      gain = gain < to ? Math.min(to, gain + step) : Math.max(to, gain - step);
      outL[i] *= gain;
      outR[i] *= gain;
    }
    this.master = gain;
    if (this.stage) this.stage.run(outL, outR, n);
    // Only for comparing before and after at one loudness; never part of an export.
    let turn = this.monitor;
    const wanted = fromDb(this.plan.monitorDb ?? 0);
    if (turn !== 1 || wanted !== 1) {
      for (let i = 0; i < n; i += 1) {
        turn = turn < wanted ? Math.min(wanted, turn + step) : Math.max(wanted, turn - step);
        outL[i] *= turn;
        outR[i] *= turn;
      }
      this.monitor = turn;
    }
    this.pos += n;
    if (this.looping && this.loopFrames && this.pos >= this.loopFrames) {
      this.pos %= this.loopFrames;
      this.wrapped = true;
    }
  }

  /** Peaks since the last call and what each effect reports, for the meters. */
  meters() {
    const tracks = {};
    for (const [id, track] of this.tracks) {
      const readings = {};
      track.units.forEach((unit, key) => {
        readings[key] = unit.reading(0);
      });
      tracks[id] = { peak: track.peak, readings };
      track.peak = 0;
    }
    return tracks;
  }

  destroy() {
    this.setPlan({ bpm: 120, masterDb: 0, tracks: [], finish: null });
  }
}
