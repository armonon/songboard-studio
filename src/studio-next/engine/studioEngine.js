// The WebAssembly engine behind the calls the studio already makes on ArrangementEngine:
// play, pause, position, revise, updateMix, meters and export. The studio's master chain
// stays as it is, fed by the engine's output. Loaded only when the engine is asked for.
import * as Tone from 'tone';
import { arrangementDuration } from '../../utils/arrangementModel.js';
import { rackTail } from '../../utils/arrangementEffects.js';
import { toDb } from '../../utils/mixerMeters.js';
import { legacyTempo, migrateToBeats } from '../project/beatsProject.js';
import { secondsToBeat } from '../project/tempoMap.js';
import { AudioStore, AUDIO_BUDGET } from './audioStore.js';
import { compileSong, returnsTailOf } from './compileSong.js';
import { createEngineHost, fetchEngineBytes } from './engineHost.js';
import { CMD, LIMITS, M } from './engineProtocol.js';
import { EngineSession } from './engineSession.js';
import { readPlaybackStats, summariseStats } from './loadMeter.js';
import { fileSource, openSources, patternSource, rangesFor } from './studioSources.js';

const CONFIG = { tracks: LIMITS.tracks, tunerPool: 0, echoPool: 64 };
const AHEAD = 12; // seconds of audio kept resident in front of the playhead
const PUMP_MS = 100;
const LEAD = 0.1; // seconds from "play" to the first sample
const SECTION = 10 * 48000; // frames rendered per step of an export
const BLOCK = 128;
// Offline, the transport starts this many frames in, so a set-up too big for one block's
// command queue has arrived before the first sample of the song.
const OFFLINE_START = 64 * BLOCK;

const hosts = new WeakMap(); // one worklet per audio context, for good

async function liveHost(context) {
  const raw = context.rawContext;
  let pending = hosts.get(raw);
  if (!pending) {
    pending = createEngineHost(context, CONFIG, { shared: false }).then((host) => ({
      host,
      session: new EngineSession({ post: host.post, sampleRate: raw.sampleRate }),
      store: new AudioStore(host.post),
    }));
    hosts.set(raw, pending);
    pending.catch(() => hosts.delete(raw));
  }
  return pending;
}

async function offlineEngine(bytes, config) {
  if (typeof Worker !== 'function') {
    const { createDirectEngine } = await import('./directEngine.js');
    const engine = await createDirectEngine(bytes, config);
    return {
      post: engine.post,
      render: async (frames) => ({ channels: engine.render(frames), mirror: engine.mirror() }),
      dispose: engine.dispose,
    };
  }
  const worker = new Worker(new URL('./studioRender.worker.js', import.meta.url), {
    type: 'module',
  });
  const waiting = new Map();
  let id = 0;
  const ask = (message) =>
    new Promise((resolve, reject) => {
      id += 1;
      waiting.set(id, { resolve, reject });
      worker.postMessage({ ...message, id });
    });
  worker.onmessage = ({ data }) => {
    const job = waiting.get(data.id);
    waiting.delete(data.id);
    if (data.error) job?.reject(new Error(data.error));
    else job?.resolve(data);
  };
  worker.onerror = () => {
    for (const job of waiting.values()) job.reject(new Error('The export engine stopped.'));
    waiting.clear();
  };
  await ask({ type: 'init', bytes, config });
  return {
    post: (message, transfer) => worker.postMessage({ type: 'post', message }, transfer || []),
    render: (frames) => ask({ type: 'render', frames }),
    dispose: () => worker.terminate(),
  };
}

/** The old project (seconds) as the engine's song, by way of the model in beats. */
export function songOf(project, settings, sampleRate) {
  const beats = migrateToBeats(project, { bpm: legacyTempo(project, settings) });
  return compileSong(beats, {
    sampleRate,
    stems: settings?.processing?.stems,
    returns: settings?.returns,
  });
}

/** Why the new engine cannot play this project yet; [] when it can. */
export function unsupportedBy(project, settings, sampleRate) {
  const song = songOf(project, settings, sampleRate);
  const patterns = song.clips.some((clip) => clip.source.kind === 'midi');
  return patterns && typeof OfflineAudioContext !== 'function'
    ? [...song.unsupported, 'instrument patterns in this browser']
    : song.unsupported;
}

export class StudioEngine {
  /** `owner`: the ArrangementEngine whose transport fields and master chain are used. */
  constructor(owner, options = {}) {
    this.owner = owner;
    this.options = {
      connect: (source, target) => Tone.connect(source, target),
      liveHost,
      offlineEngine,
      bytes: fetchEngineBytes,
      providers: { file: fileSource, pattern: patternSource },
      ...options,
    };
    this.active = false;
    this.live = null;
    this.master = null;
    this.timer = null;
    this.offline = null;
  }

  get raw() {
    return this.owner.context.rawContext;
  }

  // ---------------------------------------------------------------- transport

  /** The next block start the engine can still apply a command on. */
  frameAfter(lead) {
    const { host } = this.live;
    const origin = host.origin();
    const now =
      origin == null ? host.mirror()[M.frame] : this.raw.currentTime * this.raw.sampleRate - origin;
    return Math.ceil((now + lead * this.raw.sampleRate) / BLOCK) * BLOCK;
  }

  async started(host) {
    for (let tries = 0; tries < 200 && host.origin() == null; tries += 1)
      await new Promise((resolve) => setTimeout(resolve, 5));
    if (host.origin() == null) throw new Error('The audio engine did not start.');
  }

  async load(project, settings, from, loop) {
    const song = songOf(project, settings, this.raw.sampleRate);
    const { sources, unused } = await openSources(song, {
      raw: this.raw,
      store: this.live.store,
      sampleRate: this.raw.sampleRate,
      providers: this.options.providers,
    });
    this.song = song;
    this.sources = sources;
    await this.fill(from, loop);
    return { song, sources, unused };
  }

  /** Brings in the audio around `seconds`; everything, when the whole song fits. */
  async fill(seconds, loop) {
    const rate = this.raw.sampleRate;
    const { store } = this.live;
    const span = (from, to) =>
      rangesFor(this.song, this.sources, rate, Math.floor(from * rate), Math.ceil(to * rate));
    const ranges = span(Math.max(0, seconds - 0.2), seconds + AHEAD);
    if (loop && seconds + AHEAD > loop.end) ranges.push(...span(loop.start, loop.start + AHEAD));
    // The rest of the song after what is needed now; the store stops at its budget.
    const rest = span(0, Number.MAX_SAFE_INTEGER / 2);
    const total = rest.reduce((sum, r) => sum + Math.ceil((r.to - r.from) / LIMITS.chunk) + 1, 0);
    if (total <= store.room) ranges.push(...rest);
    await store.require(ranges);
  }

  async play(project, cursor, settings, loop, generation) {
    const { owner } = this;
    this.live = await this.options.liveHost(owner.context);
    if (generation !== owner.generation) return false;
    const contentEnd = arrangementDuration(project);
    if (!contentEnd) return false;
    const end =
      contentEnd +
      rackTail(settings.processing?.effects) +
      this.trackTail(project) +
      this.returnsTail(project, settings);
    let from = Math.max(0, cursor);
    if (loop) from = cursor >= loop.start && cursor < loop.end ? cursor : loop.start;
    else if (from >= end) return false;
    const { host, session } = this.live;
    const { song, sources, unused } = await this.load(project, settings, from, loop);
    if (generation !== owner.generation) return false;
    await this.started(host);
    if (generation !== owner.generation) return false;
    session.update(song, { sources, reset: true });
    session.master({ limiter: false });
    for (const key of unused) this.live.store.close(key);
    this.master = owner.playbackMaster(settings);
    this.options.connect(host.node, this.master.input);
    const frame = this.frameAfter(LEAD);
    session.transport(CMD.seek, { x: secondsToBeat(song.tempoMap, from), frame });
    this.sendLoop(loop, song, frame);
    session.transport(CMD.play, { frame });
    const rate = this.raw.sampleRate;
    owner.cursor = from;
    owner.loop = loop ? { ...loop } : null;
    owner.end = loop ? Infinity : end;
    owner.startedAt = (host.origin() + frame + LIMITS.limiterLatency) / rate;
    owner.playing = true;
    this.active = true;
    this.project = project;
    this.settings = settings;
    this.timer = setInterval(() => this.pump(), PUMP_MS);
    return true;
  }

  returnsTail(project, settings) {
    return returnsTailOf(project, settings.returns, settings.bpm);
  }

  /** The old engine's end of playback counts the tracks' echo tails. */
  trackTail(project) {
    return Math.max(
      0,
      ...project.tracks.map((track) => rackTail(track.effects, track.automation || {}))
    );
  }

  sendLoop(loop, song, frame) {
    this.live.session.transport(CMD.loop, {
      a: loop ? 1 : 0,
      x: loop ? secondsToBeat(song.tempoMap, loop.start) : 0,
      y: loop ? secondsToBeat(song.tempoMap, loop.end) : 0,
      frame,
    });
  }

  pump() {
    if (!this.active || this.filling) return;
    const { owner } = this;
    // Curves replaced before the last tick are out of use by now.
    this.live.session.collect(this.retiredAtLastTick || 0);
    this.retiredAtLastTick = this.live.session.retired.length;
    this.filling = true;
    this.fill(this.position(), owner.loop)
      // A read that fails leaves silence there, counted; playback carries on.
      .catch((error) => (this.lastReadError = error.message))
      .finally(() => (this.filling = false));
  }

  position() {
    const { owner } = this;
    if (!owner.playing) return owner.cursor;
    const elapsed = Math.max(0, this.raw.currentTime - owner.startedAt);
    if (owner.loop) {
      const { start, end } = owner.loop;
      return start + ((owner.cursor - start + elapsed) % (end - start));
    }
    return Math.min(owner.end, owner.cursor + elapsed);
  }

  pause() {
    const position = this.position();
    const { owner } = this;
    owner.generation++;
    owner.playing = false;
    owner.cursor = position;
    this.active = false;
    clearInterval(this.timer);
    this.timer = null;
    if (this.live) {
      this.live.session.transport(CMD.stop);
      try {
        this.live.host.node.disconnect();
      } catch {
        /* Not connected yet. */
      }
    }
    for (const node of this.master?.nodes || []) {
      if (node.dispose) node.dispose();
      else node.disconnect();
    }
    this.master = null;
    return position;
  }

  // ---------------------------------------------------------------- edits

  /** Applies an edit to the running engine. 'unsupported' when it now needs the old one. */
  async revise(project) {
    const { owner } = this;
    if (!owner.playing) return false;
    const settings = owner.masterSettings || this.settings;
    if (unsupportedBy(project, settings, this.raw.sampleRate).length) return 'unsupported';
    const generation = owner.generation;
    const revision = (this.revision = (this.revision || 0) + 1);
    const tempoBefore = JSON.stringify(this.song.tempoMap);
    const { song, sources, unused } = await this.load(
      project,
      settings,
      this.position(),
      owner.loop
    );
    if (!owner.playing || generation !== owner.generation || revision !== this.revision)
      return false;
    const { session } = this.live;
    const frame = this.frameAfter(0.02);
    session.update(song, { sources, frame, playing: true });
    if (JSON.stringify(song.tempoMap) !== tempoBefore) {
      // The studio keeps its place in seconds when the tempo changes; so does this.
      const at =
        this.position() +
        frame / this.raw.sampleRate -
        (this.raw.currentTime - this.live.host.origin() / this.raw.sampleRate);
      session.transport(CMD.seek, { x: secondsToBeat(song.tempoMap, Math.max(0, at)), frame });
      this.sendLoop(owner.loop, song, frame);
    }
    // Sources no clip uses are given back after the crossfade is over.
    if (unused.length)
      setTimeout(() => {
        if (revision === this.revision) for (const key of unused) this.live.store.close(key);
      }, 500);
    this.project = project;
    if (!owner.loop)
      owner.end =
        arrangementDuration(project) +
        rackTail(settings.processing?.effects) +
        this.trackTail(project) +
        this.returnsTail(project, settings);
    return true;
  }

  /** Levels, pans and effect settings, at once. False when the old engine is now needed. */
  updateMix(project) {
    if (!this.owner.playing) return true;
    const settings = this.owner.masterSettings || this.settings;
    if (unsupportedBy(project, settings, this.raw.sampleRate).length) return false;
    this.live.session.update(songOf(project, settings, this.raw.sampleRate), {
      sources: this.sources,
      frame: this.frameAfter(0.01),
      playing: true,
      mixOnly: true,
    });
    this.project = project;
    return true;
  }

  setMasterSettings(settings) {
    this.settings = settings;
    this.master?.update?.(settings);
    if (this.project) this.updateMix(this.project);
  }

  reduction() {
    return this.master?.reduction?.() || 0;
  }

  // ---------------------------------------------------------------- readouts

  readMeters(into) {
    const slots = this.live?.session.tracks;
    for (const id in into) if (!slots?.has(id)) delete into[id];
    if (!slots) return into;
    const mirror = this.live.host.mirror();
    for (const [id, { slot }] of slots) {
      const reading = (into[id] ||= {});
      const peak = this.owner.playing ? mirror[M.chains + 2 * slot] : 0;
      reading.peakDb = toDb(peak);
      reading.rmsDb = toDb(this.owner.playing ? mirror[M.chains + 2 * slot + 1] : 0);
      reading.clip = peak >= 1;
    }
    return into;
  }

  /** The engine's own figures, for the mixer's load and dropout readout. */
  status() {
    if (!this.live) return null;
    const { host, store } = this.live;
    const mirror = host.mirror();
    return {
      droppedBlocks: mirror[M.droppedBlocks],
      droppedFrames: mirror[M.droppedFrames],
      lateCommands: mirror[M.lateCommands],
      queueFull: mirror[M.queueFull],
      effectsRefused: mirror[M.fxRefused],
      audioBytes: store.bytes(),
      audioBudget: AUDIO_BUDGET,
      pastBudget: store.pastBudget,
      readError: this.lastReadError || null,
      load: summariseStats(host.stats(), this.raw.sampleRate),
      playback: readPlaybackStats(this.raw._nativeContext || this.raw),
    };
  }

  // ---------------------------------------------------------------- export

  /**
   * The engine's output for [firstFrame, firstFrame + frameCount), with `preFrames` before it
   * for whatever follows (the master chain). Consecutive calls carry on where the last ended.
   */
  async renderEngine(project, settings, key, firstFrame, frameCount, preFrames, sampleRate) {
    let job = this.offline;
    if (!job || job.key !== key || job.next !== firstFrame) {
      job?.engine.dispose();
      this.offline = null;
      const bytes = await this.options.bytes();
      const engine = await this.options.offlineEngine(bytes, {
        ...CONFIG,
        sampleRate,
        maxBlock: BLOCK,
      });
      const session = new EngineSession({ post: engine.post, sampleRate });
      const store = new AudioStore(engine.post);
      const song = songOf(project, settings, sampleRate);
      const { sources } = await openSources(song, {
        raw: this.raw,
        store,
        sampleRate,
        providers: this.options.providers,
      });
      const from = firstFrame - preFrames;
      session.update(song, { sources, reset: true });
      session.master({ limiter: false });
      const frame = OFFLINE_START;
      session.transport(CMD.seek, { x: secondsToBeat(song.tempoMap, from / sampleRate), frame });
      session.transport(CMD.play, { frame });
      job = this.offline = {
        key,
        engine,
        store,
        song,
        sources,
        position: from, // transport frame the next rendered frame carries, latency included
        skip: OFFLINE_START + LIMITS.limiterLatency,
        next: firstFrame,
        history: [new Float32Array(0), new Float32Array(0)],
        pending: preFrames + frameCount,
      };
    } else job.pending = frameCount;
    const out = job.history.map((held) => {
      const channel = new Float32Array(held.length + job.pending);
      channel.set(held);
      return channel;
    });
    let at = job.history[0].length;
    while (at < out[0].length) {
      const frames = Math.min(SECTION, out[0].length - at + job.skip);
      const fits = await job.store.require(
        rangesFor(
          job.song,
          job.sources,
          sampleRate,
          Math.max(0, job.position),
          job.position + frames
        )
      );
      if (!fits) throw new Error('This export needs more audio at once than the engine can hold.');
      const { channels } = await job.engine.render(frames);
      job.position += frames;
      const skip = Math.min(job.skip, frames);
      job.skip -= skip;
      const count = Math.min(frames - skip, out[0].length - at);
      out.forEach((channel, c) => channel.set(channels[c].subarray(skip, skip + count), at));
      at += count;
    }
    job.next = firstFrame + frameCount;
    job.history = out.map((channel) => channel.slice(Math.max(0, channel.length - preFrames)));
    return out.map((channel) => channel.slice(channel.length - frameCount - preFrames));
  }

  dispose() {
    if (this.active) this.pause();
    this.offline?.engine.dispose();
    this.offline = null;
  }
}
