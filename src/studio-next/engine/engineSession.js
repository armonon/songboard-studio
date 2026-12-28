// What one engine holds, and the commands that turn it into a new song. The first song is a
// full set-up; after that only what changed is sent, so an edit made while playing lands on a
// block boundary (a clip that changed is crossfaded by the engine) and nothing restarts.
import {
  BYPASS,
  CMD,
  FX,
  LANE,
  LIMITS,
  MASTER,
  TRACK,
  TRACK_LANE,
  command,
  SOURCE,
  instrumentCommand,
} from './engineProtocol.js';
import { CMD as INST } from '../instruments/instrumentProtocol.js';
import { firstFrame } from './studioSources.js';

const RECORD = 8;

const same = (a, b) =>
  a === b || (!!a && !!b && a.length === b.length && a.every((value, i) => value === b[i]));

export class EngineSession {
  constructor({ post, sampleRate }) {
    this.post = post;
    this.sampleRate = sampleRate;
    this.tracks = new Map(); // id -> { slot, spec, env: {gain, pan}, curves: Map, racks: Map }
    this.returns = new Map(); // bus -> { slot, spec, racks }
    this.instruments = new Map(); // instrument -> { setup, content } as last sent
    this.clips = new Map(); // id -> { slot, spec, key, source, env: {} }
    this.trackSlots = Array.from({ length: LIMITS.tracks }, (_, i) => LIMITS.tracks - 1 - i);
    this.clipSlots = Array.from({ length: LIMITS.clips }, (_, i) => LIMITS.clips - 1 - i);
    this.envSlots = Array.from({ length: LIMITS.envelopes }, (_, i) => LIMITS.envelopes - 1 - i);
    this.rackSlots = Array.from({ length: LIMITS.racks }, (_, i) => LIMITS.racks - 1 - i);
    this.retired = []; // curve slots, and { rack } handles, to free once no sound uses them
    this.tempo = '';
    this.signature = '';
  }

  /** Puts a curve in the engine, reusing `old` when the points did not change. */
  curve(old, points) {
    if (old && same(old.points, points)) return old;
    if (old) this.retired.push(old.slot);
    if (!points) return null;
    const slot = this.envSlots.pop();
    if (slot === undefined) throw new Error('Too much automation for the new engine.');
    this.post({ type: 'env', slot, points: points.slice() });
    return { slot, points };
  }

  /** Frees replaced curves and effects. Call once the commands that replaced them have long been applied. */
  collect(count = this.retired.length) {
    for (const item of this.retired.splice(0, count)) {
      if (typeof item === 'number') {
        this.post({ type: 'envFree', slot: item });
        this.envSlots.push(item);
      } else {
        this.post({ type: 'rackFree', handle: item.rack });
        this.rackSlots.push(item.rack);
      }
    }
  }

  /**
   * Makes the engine hold `song` (compileSong). `sources`: clip id -> { slot, rate } of its
   * audio in the engine. `frame`: the engine frame the changes apply at. `playing`: whether
   * the transport runs then (edits and effect changes are crossfaded by the engine).
   * `mixOnly`: only levels, pans and effect settings; clips are not moved, added or removed.
   */
  update(song, { sources, frame = 0, playing = false, mixOnly = false, reset = false }) {
    const out = [];
    const send = (type, a = 0, b = 0, c = 0, x = 0, y = 0, z = 0, at = frame) =>
      out.push(command(at, type, a, b, c, x, y, z));

    const tempo = JSON.stringify(song.tempoMap);
    const tempoChanged = tempo !== this.tempo;
    if (tempoChanged && !mixOnly) {
      this.tempo = tempo;
      send(CMD.tempoBegin);
      for (const { beat, bpm } of song.tempoMap) send(CMD.tempoPoint, 0, 0, 0, beat, bpm);
      send(CMD.tempoEnd);
    }
    // One signature, or a map of them: [{ beat, numerator, denominator }], the first at 0.
    const signatures = song.signatureMap?.length
      ? song.signatureMap
      : [{ beat: 0, ...song.signature }];
    const signature = signatures.map((s) => `${s.beat}:${s.numerator}/${s.denominator}`).join();
    if (signature !== this.signature) {
      this.signature = signature;
      signatures.forEach((s, i) =>
        send(CMD.signature, s.numerator, s.denominator, i ? 1 : 0, s.beat)
      );
    }

    const wantedTracks = new Set(song.tracks.map((track) => track.id));
    if (!mixOnly)
      for (const [id, have] of this.tracks) {
        if (wantedTracks.has(id)) continue;
        send(CMD.trackParam, have.slot, TRACK.gain, 0, 0);
        send(CMD.trackParam, have.slot, TRACK.send1, 0, 0);
        send(CMD.trackParam, have.slot, TRACK.send2, 0, 0);
        if (have.spec.instrument !== undefined) send(CMD.trackParam, have.slot, TRACK.source, 0, 0);
        have.spec.inserts.forEach((_, i) => send(CMD.insertSet, have.slot, i, FX.none));
        for (const index of [...have.racks.keys()]) this.release(have, index);
        for (const lane of ['gain', 'pan']) {
          if (!have.env[lane]) continue;
          send(CMD.trackEnv, have.slot, TRACK_LANE[lane], -1);
          this.retired.push(have.env[lane].slot);
        }
        for (const curve of have.curves.values()) this.retired.push(curve.slot);
        this.trackSlots.push(have.slot);
        this.tracks.delete(id);
      }

    this.updateReturns(song.returns, { send, reset });
    if (!mixOnly) this.updateInstruments(song.instruments || [], { frame, out, reset });

    for (const spec of song.tracks) {
      let have = this.tracks.get(spec.id);
      if (!have) {
        if (mixOnly) continue;
        const slot = this.trackSlots.pop();
        if (slot === undefined) continue; // compileSong has already listed this as unsupported
        have = {
          slot,
          spec: null,
          env: { gain: null, pan: null },
          curves: new Map(),
          racks: new Map(), // insert index -> { key, handle }
        };
        this.tracks.set(spec.id, have);
      }
      this.updateTrack(have, spec, { send, reset });
    }

    if (!mixOnly) {
      const wanted = new Set(song.clips.map((clip) => clip.id));
      for (const [id, have] of this.clips) {
        if (wanted.has(id)) continue;
        if (playing) send(CMD.clipEdit, have.slot);
        send(CMD.clipClear, have.slot);
        for (const curve of Object.values(have.env)) if (curve) this.retired.push(curve.slot);
        this.clipSlots.push(have.slot);
        this.clips.delete(id);
      }
    }

    for (const spec of song.clips) {
      let have = this.clips.get(spec.id);
      const track = this.tracks.get(spec.trackId);
      if (mixOnly) {
        if (!have) continue;
        if (have.spec.gain !== spec.gain) send(CMD.clipGain, have.slot, 0, 0, spec.gain);
        if (have.spec.pan !== spec.pan) send(CMD.clipPan, have.slot, 0, 0, spec.pan);
        have.spec = { ...have.spec, gain: spec.gain, pan: spec.pan };
        continue;
      }
      const source = sources.get(spec.id);
      if (!track || !source) continue;
      const step = (spec.rate * source.rate) / this.sampleRate;
      const first = firstFrame(spec, source.rate);
      const key = JSON.stringify([
        track.slot,
        source.slot,
        spec.startSample,
        spec.length,
        first,
        step,
      ]);
      const lanes = Object.keys(LANE);
      const moved =
        !have || have.key !== key || lanes.some((l) => !same(have.env[l]?.points, spec.env[l]));
      if (!have) {
        const slot = this.clipSlots.pop();
        if (slot === undefined) continue;
        have = { slot, spec: null, key: null, env: {} };
        this.clips.set(spec.id, have);
      }
      if (moved) {
        if (playing) send(CMD.clipEdit, have.slot);
        send(CMD.clipSet, have.slot, track.slot, source.slot, spec.startBeat, first, spec.length);
        send(CMD.clipRate, have.slot, 0, 0, step);
        for (const lane of lanes) {
          const next = this.curve(have.env[lane], spec.env[lane]);
          if (!have.spec || next !== have.env[lane])
            send(CMD.clipEnv, have.slot, LANE[lane], next ? next.slot : -1);
          have.env[lane] = next;
        }
        have.key = key;
      }
      if (moved || have.spec.gain !== spec.gain) send(CMD.clipGain, have.slot, 0, 0, spec.gain);
      if (moved || have.spec.pan !== spec.pan) send(CMD.clipPan, have.slot, 0, 0, spec.pan);
      have.spec = spec;
    }

    this.send(out);
    return out.length;
  }

  /**
   * The effect instance a rack slot needs, made if it is new. A slot keeps its instance, with
   * its tails and meters, for as long as the same effect stays in it.
   */
  instance(have, index, insert) {
    const key = `${insert.key}:${insert.rack}`;
    const held = have.racks.get(index);
    if (held?.key === key) return held;
    this.release(have, index);
    const handle = this.rackSlots.pop();
    if (handle === undefined) throw new Error('Too many effects for the new engine.');
    this.post({
      type: 'rackCreate',
      handle,
      rackType: insert.rack,
      params: insert.params,
      bypass: !!insert.bypass,
    });
    const made = { key, handle };
    have.racks.set(index, made);
    return made;
  }

  /** The slot no longer uses its instance; it is freed once the change has been heard. */
  release(have, index) {
    const held = have.racks.get(index);
    if (!held) return;
    this.retired.push({ rack: held.handle });
    have.racks.delete(index);
  }

  /** Puts a chain's inserts in step. Returns the slots that were set again. */
  updateInserts(have, spec, { send, reset }) {
    const { slot } = have;
    const old = have.spec;
    // A slot whose effect changed is set again; the engine crossfades it while playing.
    const rebuilt = new Set();
    const count = Math.max(spec.inserts.length, old?.inserts.length || 0);
    for (let i = 0; i < count; i += 1) {
      const next = spec.inserts[i];
      const was = old?.inserts[i];
      if (
        !reset &&
        was &&
        next &&
        was.fx === next.fx &&
        was.key === next.key &&
        was.rack === next.rack
      ) {
        next.params.forEach(([id, value]) => {
          if (was.params.find(([each]) => each === id)?.[1] !== value)
            send(CMD.insertParam, slot, i, id, value);
        });
        if (!!was.bypass !== !!next.bypass)
          send(CMD.insertParam, slot, i, BYPASS, next.bypass ? 1 : 0);
        continue;
      }
      rebuilt.add(i);
      if (next?.fx === FX.rack) {
        const { handle } = this.instance(have, i, next);
        send(CMD.insertSet, slot, i, FX.rack, handle);
        // A rebuilt chain may hand over an instance that is already set up.
        for (const [id, value] of next.params) send(CMD.insertParam, slot, i, id, value);
        send(CMD.insertParam, slot, i, BYPASS, next.bypass ? 1 : 0);
      } else {
        this.release(have, i);
        send(CMD.insertSet, slot, i, next?.fx ?? FX.none);
        for (const [id, value] of next?.params || []) send(CMD.insertParam, slot, i, id, value);
      }
    }
    return rebuilt;
  }

  /** What each instrument holds; a part is sent again only when it changed. */
  updateInstruments(instruments, { frame, out, reset }) {
    const put = (instrument, list) => {
      for (const [cmd, a, b, x, y, z] of list)
        out.push(instrumentCommand(frame, instrument, cmd, a, b, x, y, z));
    };
    for (const instrument of this.instruments.keys()) {
      if (instruments.some((each) => each.instrument === instrument)) continue;
      put(instrument, [[INST.NOTES_CLEAR, 0, 0, 0, 0, 0]]);
      this.instruments.delete(instrument);
    }
    for (const { instrument, setup, content } of instruments) {
      const have = this.instruments.get(instrument);
      const next = { setup: JSON.stringify(setup), content: JSON.stringify(content) };
      if (reset || have?.setup !== next.setup) put(instrument, setup);
      if (reset || have?.content !== next.content) put(instrument, content);
      this.instruments.set(instrument, next);
    }
  }

  /** The two return buses: chains of their own, after the tracks. */
  updateReturns(returns, { send, reset }) {
    for (const [bus, have] of this.returns) {
      if (returns.some((each) => each.bus === bus)) continue;
      have.spec.inserts.forEach((_, i) => send(CMD.insertSet, have.slot, i, FX.none));
      for (const index of [...have.racks.keys()]) this.release(have, index);
      this.returns.delete(bus);
    }
    for (const spec of returns) {
      let have = this.returns.get(spec.bus);
      if (!have) {
        have = { slot: LIMITS.tracks + spec.bus, spec: null, racks: new Map() };
        this.returns.set(spec.bus, have);
      }
      this.updateInserts(have, spec, { send, reset });
      if (reset || have.spec?.gain !== spec.gain)
        send(CMD.trackParam, have.slot, TRACK.gain, 0, spec.gain);
      have.spec = spec;
    }
  }

  updateTrack(have, spec, { send, reset }) {
    const { slot } = have;
    const old = have.spec;
    const rebuilt = this.updateInserts(have, spec, { send, reset });
    // The track's sound: its clips, or an instrument.
    const sound = (each) =>
      each?.instrument === undefined ? 0 : SOURCE.instrument(each.instrument);
    if (reset || sound(old) !== sound(spec))
      send(CMD.trackParam, slot, TRACK.source, 0, sound(spec));
    spec.sends.forEach((level, i) => {
      if (reset || (old?.sends[i] ?? 0) !== level)
        send(CMD.trackParam, slot, i ? TRACK.send2 : TRACK.send1, 0, level);
    });

    // Curves on effect settings. A rebuilt chain lost its attachments, so all are sent again.
    const keys = new Set(spec.insertCurves.map((c) => `${c.slot}:${c.param}`));
    for (const [key, curve] of have.curves) {
      if (keys.has(key)) continue;
      const [insert, param] = key.split(':').map(Number);
      send(CMD.insertEnv, slot, insert, -1, param);
      this.retired.push(curve.slot);
      have.curves.delete(key);
      // The setting goes back to its fixed value.
      const fixed = spec.inserts[insert]?.params.find(([id]) => id === param);
      if (fixed) send(CMD.insertParam, slot, insert, param, fixed[1]);
    }
    for (const { slot: insert, param, points } of spec.insertCurves) {
      const key = `${insert}:${param}`;
      const previous = have.curves.get(key);
      const next = this.curve(previous, points);
      if (rebuilt.has(insert) || next !== previous)
        send(CMD.insertEnv, slot, insert, next.slot, param);
      have.curves.set(key, next);
    }

    if (!old || old.gain !== spec.gain) send(CMD.trackParam, slot, TRACK.gain, 0, spec.gain);
    for (const lane of ['gain', 'pan']) {
      const next = this.curve(have.env[lane], spec.env[lane]);
      if (next !== have.env[lane])
        send(CMD.trackEnv, slot, TRACK_LANE[lane], next ? next.slot : -1);
      have.env[lane] = next;
    }
    have.spec = spec;
  }

  master({ limiter = false, gain = 0, ceiling = -1 } = {}, frame = 0) {
    this.send([
      command(frame, CMD.masterParam, MASTER.limiter, 0, 0, limiter ? 1 : 0),
      command(frame, CMD.masterParam, MASTER.gainDb, 0, 0, gain),
      command(frame, CMD.masterParam, MASTER.ceilingDb, 0, 0, ceiling),
    ]);
  }

  /** Commands must reach the engine in the order of their frames. */
  send(commands) {
    if (!commands.length) return;
    const ordered = [...commands].sort((a, b) => a[0] - b[0]);
    const list = new Float64Array(ordered.length * RECORD);
    ordered.forEach((entry, i) => list.set(entry, i * RECORD));
    this.post({ type: 'commands', list }, [list.buffer]);
  }

  transport(type, { a = 0, x = 0, y = 0, frame = 0 } = {}) {
    this.send([command(frame, type, a, 0, 0, x, y)]);
  }
}
