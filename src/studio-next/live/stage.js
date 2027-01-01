import { readBuffer } from './output.js';
import { pack } from './pack.js';
import workletUrl from './mixer.worklet.js?url&no-inline';
import { addSong, blendGains, newSet, SIDES, STEMS } from './setFormat.js';
import { keyMove, lineUpBeat, tempoTimes } from './match.js';
import { paint } from './arrange.js';
import { rate, stretch } from './sources.js';
import { read, save } from './store.js';
import { assemble, TakeKeeper } from './take.js';
import { askToKeep } from '../shell/keepStorage.js';

const fresh = () => ({
  playing: false,
  at: 0,
  pos: 0,
  db: 0,
  pitch: 0,
  cue: 0,
  loop: null,
  treatment: null,
  tone: [0, 0, 0],
  filter: 0,
  muted: [false, false, false, false],
  matched: false, // plays at the shared tempo, its bars on the others' bars
  times: 1, // its beats for each shared beat: 1, 2 or 0.5
  waiting: null, // { pos, at }: comes in at frame `at`, on the bar
});
const gain = (db) => 10 ** (db / 20);
export class Stage {
  constructor() {
    this.sides = Array.from({ length: SIDES }, fresh);
    this.blend = 0.5;
    this.master = 0;
    this.tight = 'light';
    this.bufferFrames = readBuffer();
    this.history = [];
    this.future = [];
    this.revising = false;
    this.bpm = 120;
    this.seq = 0;
    this.splitters = new Set();
    this.pending = new Map();
    this.cache = new Map();
  }
  async init() {
    if (!this.ready) {
      this.ctx = new AudioContext({ sampleRate: rate, latencyHint: this.bufferFrames / rate });
      this.ready = this.ctx.audioWorklet.addModule(workletUrl).then(() => {
        this.node = new AudioWorkletNode(this.ctx, 'songboard-live', {
          numberOfInputs: 0,
          outputChannelCount: [2],
        });
        this.node.port.onmessage = ({ data }) => {
          const cb = this.pending.get(data.id);
          this.pending.delete(data.id);
          cb?.(data.at);
        };
        this.node.connect(this.ctx.destination);
        // Beside the way to the speakers, never in it: this adds no delay.
        this.meter = this.ctx.createAnalyser();
        this.meter.fftSize = 4096;
        this.wave = new Float32Array(4096);
        this.node.connect(this.meter);
      });
    }
    await Promise.all([this.ready, this.ctx.resume()]);
  }
  dispose() {
    for (const abort of this.splitters) abort.abort();
    // Left while recording: what was played is on disk, and the next visit makes a set of it.
    const keeper = this.rec?.keeper;
    this.rec = null;
    keeper
      ?.stop()
      .catch(() => {})
      .then(keeper.release);
    this.ctx?.close();
    this.ready = null;
  }
  frame() {
    return Math.round((this.ctx?.currentTime || 0) * rate);
  }
  /** Every loaded song plays at the shared tempo with its bars lined up. */
  get lined() {
    const loaded = this.sides.filter((s) => s.asset);
    return loaded.length > 0 && loaded.every((s) => s.matched);
  }
  /** The song the others are matched to: the first one being heard, or else the first one. */
  lead() {
    const i = this.sides.findIndex((s) => s.playing);
    return i >= 0 ? i : this.sides.findIndex((s) => s.asset);
  }
  /** The loudest sample of the last moment, 1 being the most a speaker can be given. */
  peak() {
    if (!this.meter) return 0;
    this.meter.getFloatTimeDomainData(this.wave);
    let top = 0;
    for (const v of this.wave) top = Math.max(top, Math.abs(v));
    return top;
  }
  /** Beats of its own that a song has played at a place in it, from its first downbeat. */
  beatAt(s, pos, target = s.target) {
    return ((pos / rate) * target - s.asset.meta.map[0][1] * s.asset.meta.bpm) / 60;
  }
  placeOf(s, beat, target = s.target) {
    const offset = s.asset.meta.map[0][1] * s.asset.meta.bpm;
    return Math.max(0, Math.round((rate * (offset + 60 * beat)) / target));
  }
  /** The nearest start of a bar, for a song that is matched to others. */
  onBar(s, pos) {
    const bar = s.asset.meta.beatsPerBar || 4;
    return this.placeOf(s, Math.max(0, bar * Math.round(this.beatAt(s, pos) / bar)));
  }
  /** Moves a place in a matched song by less than half a bar, onto the others' bars. */
  inPhase(i, pos, at) {
    const s = this.sides[i];
    const lead = this.partner(i);
    if (!lead) return pos;
    const { songBeat } = lineUpBeat(
      { songBeat: this.beatAt(s, pos), beatsPerBar: s.asset.meta.beatsPerBar },
      {
        songBeat: (this.beatAt(lead, this.position(lead, at)) * s.times) / lead.times,
        beatsPerBar: lead.asset.meta.beatsPerBar,
      }
    );
    // Too near the start to move back: go one bar on instead.
    const early = songBeat < this.beatAt(s, 0);
    return this.placeOf(s, early ? songBeat + (s.asset.meta.beatsPerBar || 4) : songBeat);
  }
  /** A playing song that this one has to stay in time with, if there is one. */
  partner(i) {
    if (!this.sides[i].matched) return null;
    return this.sides.find((s, j) => j !== i && s.playing && s.matched) || null;
  }
  /** Not before the song's own start, which may still be a moment away. */
  after(at, ...sides) {
    return Math.max(at, ...sides.map((s) => (s.playing ? s.at : 0)));
  }
  /** Plays a song, or lets it come in on the next bar when matched songs are playing. */
  enter(i, pos = this.startFrame(this.sides[i])) {
    const lead = this.partner(i);
    if (!lead) return this.play(i, pos);
    const s = this.sides[i];
    const from = this.frame() + Math.round(rate * 0.1);
    const bar = lead.asset.meta.beatsPerBar || 4;
    const beat = this.beatAt(lead, this.position(lead, from));
    const left = bar * Math.ceil(beat / bar) - beat;
    s.pos = this.onBar(s, pos);
    s.waiting = { pos: s.pos, at: from + Math.round((left * 60 * rate) / lead.target) };
  }
  /** Called often: starts the songs whose bar has come. True when one did. */
  tick(now = this.frame()) {
    let started = false;
    for (const [i, s] of this.sides.entries()) {
      if (!s.waiting || now + rate * 0.09 < s.waiting.at) continue;
      const { pos, at } = s.waiting;
      const start = Math.max(at, now + 256);
      s.waiting = null;
      // A page that was asleep wakes late. The song then joins where it would have been.
      this.play(i, this.inPhase(i, pos + start - at, start), start);
      started = true;
    }
    return started;
  }
  position(s, frame = this.frame()) {
    const x = Math.max(0, s.pos + (s.playing ? frame - s.at : 0));
    return s.loop && x >= s.loop.end
      ? s.loop.start + ((x - s.loop.end) % (s.loop.end - s.loop.start))
      : x;
  }
  keyOf(asset, target, pitch, i, treatment) {
    const source = asset.parts[i];
    if (!source || (!pitch && target === asset.meta.bpm && treatment?.grid == null)) return null;
    return [asset.meta.hash, asset.meta.bpm, target, pitch, i, JSON.stringify(treatment)].join('/');
  }
  /** Marks a finished stem as used just now, so that the oldest one makes room first. */
  touch(key) {
    const data = this.cache.get(key);
    if (data) {
      this.cache.delete(key);
      this.cache.set(key, data);
    }
    return data;
  }
  async prepare(asset, target, pitch, i, treatment = null) {
    const key = this.keyOf(asset, target, pitch, i, treatment);
    if (!key) return asset.parts[i];
    const ready = this.touch(key);
    if (ready) return ready;
    const result = await stretch(asset.parts[i], asset.meta.bpm, target, pitch, treatment);
    if (this.cache.size >= SIDES * 4) this.cache.delete(this.cache.keys().next().value);
    this.cache.set(key, result);
    return result;
  }
  treatmentOf(asset, tight) {
    // Whole songs have no drums of their own to line up.
    const alone = this.sides.filter((s) => s.asset).length < 2;
    const lock = tight !== 'off' && !alone && asset.parts[1];
    return {
      attack: true,
      focused: tight !== 'firm',
      natural: tight === 'light',
      hits: tight !== 'firm',
      grid: lock ? asset.meta.map[0][1] : null,
    };
  }
  /**
   * The stems of several songs at their new tempo and key. Songs are long and each stem is
   * its own piece of work, so a few run at once; one core is left for the page.
   */
  async prepareAll(songs, onProgress = () => {}) {
    const jobs = songs.flatMap(({ asset, target, pitch, treatment }, song) =>
      asset.parts.map((_, j) => ({
        song,
        j,
        args: [
          asset,
          target,
          pitch,
          j,
          j === 1 ? treatment : { attack: true, focused: treatment.focused },
        ],
      }))
    );
    for (const { args } of jobs) this.touch(this.keyOf(...args));
    const parts = songs.map(() => []);
    let next = 0,
      done = 0;
    const work = async () => {
      while (next < jobs.length) {
        const { song, j, args } = jobs[next++];
        parts[song][j] = await this.prepare(...args);
        onProgress(++done / jobs.length);
      }
    };
    const cores = globalThis.navigator?.hardwareConcurrency || 2;
    await Promise.all(Array.from({ length: Math.max(1, Math.min(4, cores - 1)) }, work));
    return parts;
  }
  changes(side, reset = false, load = false, glide = 960) {
    const s = this.sides[side];
    if (!s.asset) return [];
    const vol = gain(s.db + this.master) * blendGains(this.blend)[side];
    return Array.from({ length: 4 }, (_, i) => {
      const c = {
        index: side * 4 + i,
        bpm: s.target,
        pitch: s.pitch,
        loop: s.loop,
        treatment:
          i === 1
            ? s.treatment
            : s.treatment
              ? { attack: true, focused: s.treatment.focused }
              : null,
        tone: s.tone.map(gain),
        cutoff: s.filter === 0 ? 1 : 1 - Math.exp((-2 * Math.PI * 18000 * 80 ** -s.filter) / rate),
        gain: s.muted[i] ? 0 : vol,
        muted: s.muted[i],
        glide,
      };
      if (reset) Object.assign(c, { playing: s.playing && !!s.parts[i], pos: s.pos });
      if (load) c.data = s.parts[i] || null;
      return c;
    });
  }
  send(type, fields, changes, at = this.frame() + 128) {
    const id = ++this.seq;
    const rec = this.rec;
    const done = new Promise((resolve) =>
      this.pending.set(id, (frame) => {
        if (rec && type !== 'startBuffers') {
          const rows = changes.map(({ data, ...c }) => c);
          rec.events.push({ frame, type, fields: { ...fields, changes: rows } });
        }
        resolve(frame);
      })
    );
    const transfer = [];
    for (const change of changes) {
      for (const key of ['data', 'next']) {
        const original = change[key];
        if (!original) continue;
        const packed = pack(original);
        // A structured clone of minutes of float audio can block the render
        // thread. Transfer owned copies and keep the editable takes intact.
        change[key] = packed === original ? original.map((channel) => channel.slice()) : packed;
        for (const channel of change[key]) transfer.push(channel.buffer);
      }
    }
    this.node.port.postMessage({ id, at, changes }, transfer);
    return done;
  }
  async load(i, asset) {
    await this.init();
    if (!this.sides.some((s, j) => j !== i && s.asset)) this.bpm = asset.meta.bpm;
    this.history = [];
    this.future = [];
    this.sides[i] = { ...fresh(), asset, parts: asset.parts, target: asset.meta.bpm };
    const ref = this.rec ? this.register(asset) : i;
    await this.send('load', { song: i, ref }, this.changes(i, true, true, 0));
  }
  async promote(side, deck, asset, signal) {
    // The person may have corrected the tempo or the key while the song was being split.
    const { bpm, key, map, steady } = deck.asset.meta;
    Object.assign(asset.meta, { bpm, key, map, steady });
    const { target, pitch, matched } = deck;
    const treatment = matched ? this.treatmentOf(asset, this.tight) : null;
    const parts = matched
      ? (await this.prepareAll([{ asset, target, pitch, treatment }]))[0]
      : asset.parts;
    // Don't choose a handoff frame until the audio thread has all four buffers.
    await this.send(
      'startBuffers',
      {},
      parts.map((next, i) => ({ index: side * 4 + i, next })),
      this.frame()
    );
    if (this.sides[side] !== deck || signal.aborted || this.rec) return false;
    // Matched again meanwhile: these stems are at the wrong tempo or in the wrong key.
    if (deck.target !== target || deck.pitch !== pitch || deck.matched !== matched)
      return this.promote(side, deck, asset, signal);
    const at = this.after(this.frame() + 512, deck);
    const pos = this.position(deck, at);
    Object.assign(deck, { asset, parts, pos, at, treatment });
    const glide = deck.playing ? Math.round(rate * 0.015) : 0;
    const rows = this.changes(side, true, false, glide);
    for (const row of rows) {
      row.activate = true;
      row.handoff = glide > 0;
    }
    const actual = await this.send('stemsReady', { song: side }, rows, at);
    if (deck.at === at) deck.at = actual;
    return true;
  }
  register(asset) {
    const ref = addSong(this.rec.set, asset.meta);
    if (!this.rec.sources[ref]) this.rec.keeper.song(asset);
    this.rec.sources[ref] = asset;
    return ref;
  }
  startFrame(s) {
    if (!s.matched) return s.cue;
    return s.cue ? this.onBar(s, s.cue) : this.placeOf(s, 0);
  }
  play(i, pos = this.startFrame(this.sides[i]), at = this.frame() + 256, type = 'play') {
    const s = this.sides[i];
    at = this.after(at, s);
    if (type === 'jump') pos = this.inPhase(i, pos, at);
    Object.assign(s, { playing: true, pos: Math.max(0, Math.round(pos)), at, waiting: null });
    const songBeat = this.beatAt(s, s.pos);
    return this.send(type, { song: i, songBeat }, this.changes(i, true, false, 0), at).then(
      (frame) => {
        if (s.at === at) s.at = frame;
      }
    );
  }
  stop(i, from = this.frame() + 128) {
    const s = this.sides[i];
    s.waiting = null;
    if (!s.playing) return;
    const at = this.after(from, s);
    s.pos = this.position(s);
    s.playing = false;
    return this.send('stop', { song: i }, this.changes(i, true), at);
  }
  /** Every song ends on one frame, which this returns: 10 ms ahead, so that all hear of it. */
  stopAll() {
    const at = this.after(this.frame() + 512, ...this.sides);
    this.sides.forEach((_, i) => this.stop(i, at));
    return at;
  }
  remember(method, args, old, next) {
    if (this.revising || old === next) return;
    const time = this.frame();
    const last = this.history.at(-1);
    const key = [method, ...args].join('/');
    if (!method.startsWith('stem') && last?.key === key && time - last.time < rate * 0.35) {
      last.next = next;
      last.time = time;
    } else this.history.push({ method, args, old, next, key, time });
    if (this.history.length > 200) this.history.shift();
    this.future = [];
  }
  revise(redo) {
    const item = (redo ? this.future : this.history).pop();
    if (!item) return;
    this.revising = true;
    try {
      this[item.method](...item.args, redo ? item.next : item.old);
    } finally {
      this.revising = false;
    }
    (redo ? this.history : this.future).push(item);
  }
  stem(i, j, muted) {
    if (this.sides[i].muted[j] !== muted) this.toggle(i, j);
  }
  /** One stem in every song at once. `states`: muted or not, for each side. */
  stemAll(j, states) {
    const old = this.sides.map((s) => s.muted[j]);
    if (old.every((m, i) => m === states[i])) return;
    const outer = this.revising;
    this.remember('stemAll', [j], old, states);
    this.revising = true;
    try {
      const at = this.after(this.frame(), ...this.sides);
      this.sides.forEach((s, i) => {
        if (s.asset?.parts.length === 4 && s.muted[j] !== states[i]) this.toggle(i, j, at);
      });
    } finally {
      this.revising = outer;
    }
  }
  tone(i, j, db) {
    const s = this.sides[i];
    this.remember('tone', [i, j], s.tone[j], db);
    s.tone[j] = db;
    this.shape('tone', { song: i, band: ['low', 'mid', 'high'][j], db }, i);
  }
  /** A move that changes how songs sound but not where they are. */
  shape(type, fields, ...songs) {
    return this.send(
      type,
      fields,
      songs.flatMap((i) => this.changes(i)),
      this.after(this.frame() + 128, ...songs.map((i) => this.sides[i]))
    );
  }
  filter(i, x) {
    const s = this.sides[i];
    this.remember('filter', [i], s.filter, x);
    s.filter = x;
    this.shape('filter', { song: i, x }, i);
  }
  masterLevel(db) {
    this.remember('masterLevel', [], this.master, db);
    this.master = db;
    this.shape('blend', { x: this.blend, masterDb: db }, ...this.sides.keys());
  }
  mark(i) {
    const s = this.sides[i];
    s.cue = Math.round(this.position(s));
    this.send(
      'start',
      {
        song: i,
        songBeat: this.beatAt(s, s.cue),
      },
      []
    );
  }
  loop(i, bars) {
    const s = this.sides[i],
      frame = this.after(this.frame() + 256, s);
    const pos = this.position(s, frame),
      perBeat = (60 * rate) / s.target;
    const first = (s.asset.meta.map[0][1] * rate * s.asset.meta.bpm) / s.target;
    const fromBeat = Math.max(0, Math.floor((pos - first) / (4 * perBeat)) * 4);
    const start = Math.round(first + fromBeat * perBeat);
    const end = Math.min(
      Math.round(start + bars * 4 * perBeat),
      ...s.parts.filter(Boolean).map((p) => p[0].length)
    );
    s.loop = bars && end > start ? { start, end, bars } : null;
    s.pos = pos;
    s.at = frame;
    this.send(
      'loop',
      { song: i, on: !!s.loop, fromBeat, beats: Math.max(1, (end - start) / perBeat) },
      this.changes(i, true, false, 0),
      frame
    );
  }
  toggle(i, j, at) {
    const s = this.sides[i];
    this.remember('stem', [i, j], s.muted[j], !s.muted[j]);
    s.muted[j] = !s.muted[j];
    return this.send(
      'stem',
      { song: i, stem: STEMS[j], in: !s.muted[j] },
      [this.changes(i, false, false, Math.round(rate * 0.004))[j]],
      this.after(at ?? this.frame(), s)
    );
  }
  level(i, db) {
    this.remember('level', [i], this.sides[i].db, db);
    this.sides[i].db = db;
    return this.shape('level', { song: i, db }, i);
  }
  fade(x) {
    this.remember('fade', [], this.blend, x);
    this.blend = x;
    return this.shape('blend', { x }, 0, 1);
  }
  /**
   * Plays every loaded song at one tempo, each in the key asked for, with their bars lined up.
   * The lead keeps its place; the others move by less than half a bar.
   *   pitches  semitones for each side; without it each song keeps the key it has
   */
  async fit(bpm, { pitches, tight = this.tight, onProgress } = {}) {
    const first = this.sides[this.lead()];
    if (!first) return;
    // What one shared beat is worth is settled when a song joins, not at each tempo change.
    const shared = first.asset.meta.bpm / (first.matched ? first.times : 1);
    const plan = [];
    for (const [i, s] of this.sides.entries()) {
      if (!s.asset) continue;
      const times = s.matched ? s.times : s === first ? 1 : tempoTimes(s.asset.meta.bpm, shared);
      const pitch = pitches?.[i] ?? s.pitch;
      const treatment = this.treatmentOf(s.asset, tight);
      plan.push({ i, s, asset: s.asset, times, target: bpm * times, pitch, treatment });
    }
    const ready = await this.prepareAll(plan, onProgress);
    const same = plan.every(({ i, s, asset }) => s === this.sides[i] && s.asset === asset);
    if (!same || this.sides.filter((s) => s.asset).length !== plan.length)
      throw Error('Song changed. Try again.');
    // Stage large buffers before choosing the shared start frame. Otherwise a long
    // copy for song 2 may miss the move that song 1 has already played.
    const staged = plan.flatMap(({ i }, n) =>
      ready[n].map((next, j) => ({ index: 4 * i + j, next }))
    );
    await this.send('startBuffers', {}, staged, this.frame());
    const frame = this.after(this.frame() + 1024, ...this.sides);
    // Read again: play or pause may have been pressed while the stems were made.
    const heard = this.sides[this.lead()];
    const lead = plan.find(({ s }) => s === heard);
    const beats = plan.map(({ s }) => this.beatAt(s, this.position(s, frame)));
    const leadBeat = beats[plan.indexOf(lead)] / lead.times;
    this.tight = tight;
    this.bpm = bpm;
    this.send('tempo', { bpm }, [], frame);
    plan.forEach(({ i, s, asset, times, target, pitch, treatment }, n) => {
      const bar = asset.meta.beatsPerBar || 4;
      let songBeat;
      if (!s.playing) songBeat = Math.max(0, bar * Math.round(beats[n] / bar));
      else if (s === heard) songBeat = beats[n];
      else
        songBeat = lineUpBeat(
          { songBeat: beats[n], beatsPerBar: bar },
          { songBeat: leadBeat * times, beatsPerBar: lead.asset.meta.beatsPerBar || 4 }
        ).songBeat;
      if (s.playing && s !== heard && songBeat < this.beatAt(s, 0)) songBeat += bar;
      const ratio = s.target / target;
      s.cue = Math.round(s.cue * ratio);
      if (s.loop)
        s.loop = {
          ...s.loop,
          start: Math.round(s.loop.start * ratio),
          end: Math.round(s.loop.end * ratio),
        };
      Object.assign(s, {
        treatment,
        parts: ready[n],
        pos: this.placeOf(s, songBeat, target),
        at: frame,
        target,
        pitch,
        times,
        matched: true,
      });
      this.send('follow', { song: i, on: true, ...(times === 1 ? {} : { times }) }, [], frame);
      this.send(
        'key',
        { song: i, semitones: s.pitch },
        this.changes(i, true, false, 0).map((c) => ({ ...c, activate: true })),
        frame
      );
      this.send('jump', { song: i, songBeat }, [], frame);
    });
    // A song waiting for its bar waits for the bar at the new tempo.
    for (const [i, s] of this.sides.entries()) if (s.waiting) this.enter(i, s.pos);
  }
  /** Semitones for each side that put every song in the lead's key; null where unknown. */
  matches() {
    const first = this.lead();
    const { asset, pitch = 0 } = this.sides[first] || {};
    return this.sides.map((s, i) => {
      if (!s.asset) return null;
      if (i === first) return pitch;
      const move = keyMove(s.asset.meta.key, asset.meta.key);
      return move && ((((move.exact + pitch + 6) % 12) + 12) % 12) - 6;
    });
  }
  /** One press: tempo, bars and key of every song go to the lead's. */
  matchAll(onProgress) {
    const first = this.sides[this.lead()];
    return this.fit(first.target / first.times, { pitches: this.matches(), onProgress });
  }
  async record() {
    const set = newSet({
      sampleRate: rate,
      made: new Date().toISOString(),
      stretcher: { name: 'rubberband', version: '3.3.0', options: 'r3-short-worker' },
    });
    const frame = this.frame() + 1024;
    const rec = (this.rec = { set, sources: [], events: [], frame, bpm: this.bpm });
    rec.keeper = new TakeKeeper(rec, () => this.frame(), { onTrouble: this.onTrouble });
    askToKeep();
    this.send('tempo', { bpm: this.bpm }, [], frame);
    this.send('blend', { x: this.blend, masterDb: this.master }, [], frame);
    const running = this.sides.some((s) => s.playing);
    for (const [i, s] of this.sides.entries()) {
      if (!s.asset) continue;
      this.send('load', { song: i, ref: this.register(s.asset) }, [], frame);
      this.send('level', { song: i, db: s.db }, [], frame);
      this.send('key', { song: i, semitones: s.pitch }, [], frame);
      s.tone.forEach((db, j) => {
        if (db) this.send('tone', { song: i, band: ['low', 'mid', 'high'][j], db }, [], frame);
      });
      if (s.filter) this.send('filter', { song: i, x: s.filter }, [], frame);
      if (s.loop)
        this.send(
          'loop',
          {
            song: i,
            on: true,
            fromBeat: ((s.loop.start / rate) * s.target) / 60,
            beats: (((s.loop.end - s.loop.start) / rate) * s.target) / 60,
          },
          [],
          frame
        );
      if (s.parts.length > 1)
        s.muted.forEach((m, j) => {
          if (m) this.send('stem', { song: i, stem: STEMS[j], in: false }, [], frame);
        });
      if (s.playing || !running)
        this.play(i, s.playing ? this.position(s, frame) : this.startFrame(s), frame);
    }
  }
  async finish() {
    const rec = this.rec;
    const end = await this.send('end', {}, [], this.stopAll());
    this.rec = null;
    this.saving = true;
    try {
      const project = assemble({ ...rec, start: rec.frame, end, bpm: this.bpm });
      this.project = project;
      this.unsaved = rec.sources;
      try {
        await rec.keeper.stop(end);
        await save(project);
      } catch {
        throw Error(
          'This set could not be saved on this device. Save the original WAV before you leave.'
        );
      }
      this.unsaved = null;
      return project;
    } finally {
      rec.keeper.quiet();
      rec.keeper.release();
      this.saving = false;
    }
  }
  async bounce(project) {
    const scale = project.set.events[0].bpm / project.tempo;
    const n = Math.ceil(
      Math.max(project.set.events.at(-1).at, ...project.blocks.map((b) => b.end)) * scale
    );
    const l = new Float32Array(n),
      r = new Float32Array(n);
    const sources = new Map();
    for (const b of [...project.blocks].sort((a, b) => a.index - b.index)) {
      const meta = project.set.songs[b.ref];
      if (!sources.has(meta.hash))
        sources.set(meta.hash, {
          meta,
          parts:
            this.unsaved?.find((s) => s.meta.hash === meta.hash)?.parts ??
            (await read(meta.hash, 'sources')),
        });
      if (!sources.get(meta.hash).parts) throw Error('Missing audio for ' + meta.name);
      const data = await this.prepare(
        sources.get(meta.hash),
        b.bpm / scale,
        b.pitch,
        b.index % 4,
        b.treatment
      );
      if (data) paint(b, data, l, r, scale);
    }
    return { l, r };
  }
}
