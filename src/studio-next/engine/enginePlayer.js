// Mix's plan (mix/plan.js) played by the engine. The same calls as mix/player.js:
// load, setPlan, play, stop, loop, dispose, onState.
//
//   import { createEnginePlayer as createPlayer } from '../engine/enginePlayer.js';
//
// Each track's audio is one clip from beat 0; its chain is rack effects in the track's insert
// slots; the master level and the Finish limiter are in the master chain, and the
// "Hear it before" turn-down is the gain after them, as in mixCore.js.
import { MODEL_FAILED, modelIdsOf, modelMessage, withStandIns } from './ampModels.js';
import { createEngineHost, fetchEngineModelsBytes } from './engineHost.js';
import { EngineSession } from './engineSession.js';
import {
  CMD,
  FX,
  LIMITS,
  M,
  MASTER,
  MASTER_CHAIN,
  MODEL_RACK,
  RACK,
  TRACK,
  command,
} from './engineProtocol.js';

const TAIL = 4; // seconds of ringing out after the song's end, as in mix.worklet.js
const PREROLL = 2; // seconds run unheard before a start mid-song, for echo and reverb tails
const RINGING = new Set([RACK.echo, RACK.reverb, RACK.chorus, RACK.doubler]);
const REPORT = 50; // ms between onState calls

const fromDb = (db) => 10 ** (db / 20);
const insertOf = (rack) => ({
  fx: FX.rack,
  key: rack.key,
  rack: rack.type,
  params: Object.entries(rack.params).map(([id, value]) => [Number(id), value]),
  bypass: !!rack.bypass,
  ...(rack.type === MODEL_RACK ? { model: rack.model } : {}),
});

/**
 * The plan as the engine's session takes it. `lengths`: track id -> { length, loop } frames.
 * `tails`: also play what rings out past the loop over its start.
 * `skipped` lists effects past a track's eighth slot.
 */
export function mixSong(plan, lengths, { sampleRate, tails = false }) {
  const skipped = [];
  const tracks = [];
  const clips = [];
  const balances = [];
  for (const track of plan.tracks) {
    track.racks
      .slice(LIMITS.slots)
      .forEach((rack) => skipped.push({ track: track.id, key: rack.key }));
    tracks.push({
      id: track.id,
      inserts: track.racks.slice(0, LIMITS.slots).map(insertOf),
      insertCurves: [],
      sends: [0, 0],
      gain: track.audible ? fromDb(track.levelDb) : 0,
      env: { gain: null, pan: null },
    });
    balances.push([track.id, Math.max(-1, Math.min(1, track.pan / 50))]);
    const audio = lengths.get(track.id);
    if (!audio) continue;
    const clip = (id, from, length) => ({
      id,
      trackId: track.id,
      startBeat: 0,
      startSample: 0,
      length,
      offsetSeconds: from / sampleRate,
      lateSeconds: 0,
      rate: 1,
      gain: 1,
      pan: 0,
      env: {},
    });
    clips.push(clip(track.id, 0, audio.length));
    if (tails && audio.length > audio.loop)
      clips.push(clip(`${track.id}:tail`, audio.loop, audio.length - audio.loop));
  }
  const finish = plan.finish;
  return {
    song: {
      tempoMap: [{ beat: 0, bpm: plan.bpm }],
      signature: { numerator: 4, denominator: 4 },
      tracks,
      returns: [],
      clips,
      instruments: [],
    },
    balances,
    skipped,
    // Level, then Finish, then the loudness meter: what the meter reads is what an export
    // writes. Each keeps its slot, so turning Finish on does not restart the meter.
    master: [
      // The limiter's own input gain only goes up; anything down is taken before it.
      {
        fx: FX.gain,
        key: 'level',
        params: [[0, plan.masterDb + Math.min(0, finish?.gainDb ?? 0)]],
      },
      finish
        ? insertOf({
            key: 'finish',
            type: RACK.limiter,
            params: { 0: finish.ceilingDb, 1: Math.max(0, Math.min(24, finish.gainDb)) },
          })
        : { fx: FX.none, key: 'finish', params: [] },
      insertOf({ key: 'meter', type: RACK.loudness, params: {} }),
    ],
    monitorDb: plan.monitorDb ?? 0,
  };
}

/** The meter's readings by name; null where there is nothing to read yet (-300 and below). */
export function readLoudness(values) {
  const [momentary, shortTerm, integrated, range, truePeakDb] = values.map((v) =>
    v > -200 ? v : null
  );
  return { momentary, shortTerm, integrated, range, truePeakDb };
}

async function startHost(sampleRate, { withModels = false, context: had } = {}) {
  const context = had ?? new AudioContext({ sampleRate, latencyHint: 'interactive' });
  const bytes = withModels ? await fetchEngineModelsBytes() : undefined;
  const host = await createEngineHost(context, { tracks: LIMITS.tracks }, { bytes });
  host.node.connect(context.destination);
  return { context, host };
}

export async function createEnginePlayer({
  sampleRate,
  onState,
  onError,
  start = startHost,
  timers = true,
  models, // (ids) => { id: { head, weights } }; without it the stand-ins play (ampModels.js)
}) {
  let { context, host } = await start(sampleRate);
  const newSession = () =>
    new EngineSession({
      post: (message, transfer) => host.post(message, transfer),
      sampleRate,
    });
  let session = newSession();
  let master = { slot: MASTER_CHAIN, spec: null, racks: new Map() };
  let withModels = false; // the engine running came from the file with the amp-model code
  let found = {}; // the amp models on this device that the plan names
  let given = new Set(); // handles that have been given their model
  let audio = null; // what was last loaded, to load again into another engine
  let held = false; // a model waits for the playing to stop
  let failed = false; // the larger engine could not be started: stay with this one
  const lengths = new Map(); // track id -> { length, loop }
  const sources = new Map(); // clip id -> { slot, rate }
  let bank = 0; // new audio goes beside what may be playing
  let loads = 0;
  let plan = null;
  let planned = null;
  let playing = false;
  let looping = false;
  let tails = false;
  let readings = new Map(); // rack handle -> gain reduction
  let loudness = null; // the master meter's eight readings
  let measure = 0; // a new meter each time playing starts
  let queue = Promise.resolve();
  const then = (work) => (queue = queue.then(work).catch((error) => onError?.(error)));
  const send = (...list) => session.send(list);

  const loopBeats = () => {
    const frames = Math.max(0, ...[...lengths.values()].map((l) => l.loop));
    return (frames * (plan?.bpm ?? 120)) / (60 * sampleRate);
  };
  const setLoop = () =>
    send(command(0, CMD.loop, looping ? 1 : 0, 0, 0, 0, looping ? loopBeats() : 0));

  /** Whether the effect for this model is in the running engine already. */
  const inPlace = (trackId, rack) => {
    const have = session.tracks.get(trackId);
    const at = have?.spec.inserts.findIndex((i) => i.key === `${rack.key}:${rack.model}`) ?? -1;
    return at >= 0 && given.has(have.racks.get(at)?.handle);
  };

  /** The plan as this engine can play it now. A model is only built while nothing plays. */
  function playable() {
    held = false;
    return {
      ...plan,
      tracks: plan.tracks.map((track) => ({
        ...track,
        racks: withStandIns(track.racks, (rack) => {
          if (!found[rack.model] || (failed && !withModels)) return false;
          const can = withModels && (!playing || inPlace(track.id, rack));
          held ||= !can;
          return can;
        }),
      })),
    };
  }

  function giveModels() {
    for (const have of session.tracks.values())
      for (const [index, { handle }] of have.racks) {
        const insert = have.spec.inserts[index];
        if (insert?.rack !== MODEL_RACK || given.has(handle)) continue;
        host.post(modelMessage(handle, found[insert.model]));
        given.add(handle);
      }
  }

  function apply() {
    if (!plan) return;
    const at = { frame: 0, playing };
    planned = mixSong(playable(), lengths, { sampleRate, tails });
    session.update(planned.song, { sources, ...at });
    const out = [];
    const push = (type, a, b, c, x) => out.push(command(0, type, a, b, c, x));
    for (const [id, balance] of planned.balances) {
      const have = session.tracks.get(id);
      if (have) push(CMD.trackParam, have.slot, TRACK.balance, 0, balance);
    }
    const spec = { inserts: planned.master };
    spec.inserts[2].key = `meter:${measure}`;
    session.updateInserts(master, spec, {
      send: (...args) => push(...args),
      reset: false,
    });
    master.spec = spec;
    push(CMD.masterParam, MASTER.limiter, 0, 0, 0);
    push(CMD.masterParam, MASTER.gainDb, 0, 0, planned.monitorDb);
    session.send(out);
    setLoop();
    giveModels();
    // Handles that are gone may be given out again.
    const live = new Set(
      [...session.tracks.values()].flatMap((t) => [...t.racks.values()].map((r) => r.handle))
    );
    given = new Set([...given].filter((handle) => live.has(handle)));
    const handles = [...session.tracks.values()].flatMap((t) =>
      [...t.racks.values()].map((r) => r.handle)
    );
    host.post({ type: 'watch', handles, loudness: master.racks.get(2)?.handle });
    // Replaced effects are freed once the engine has crossfaded away from them.
    const retired = session.retired.length;
    if (retired && timers) setTimeout(() => session.collect(retired), 250);
  }

  const hear = () =>
    host.listen((message) => {
      if (message.type === 'modelFailed') onError?.(new Error(MODEL_FAILED));
      if (message.type !== 'readings') return;
      readings = new Map(message.handles.map((handle, i) => [handle, message.values[i]]));
      if (message.loudness) loudness = message.loudness;
    });
  let stopListening = hear();

  /** Puts `next`'s audio into the engine, beside what it may be playing. */
  async function loadAudio(next) {
    const mine = (loads += 1);
    bank = 1 - bank;
    lengths.clear();
    sources.clear();
    const loading = [];
    Object.entries(next).forEach(([id, track], i) => {
      const slot = bank * (LIMITS.sources / 2) + i;
      const length = track.l.length;
      const loop = track.loop ?? length;
      lengths.set(id, { length, loop });
      sources.set(id, { slot, rate: sampleRate });
      sources.set(`${id}:tail`, { slot, rate: sampleRate });
      loading.push(host.loadSource(slot, [track.l, track.r ?? track.l]));
    });
    await Promise.all(loading);
    return mine;
  }

  /** Over to the engine file with the amp-model code. Only while stopped; the audio, the plan,
   *  the loop and the place are the same after. */
  async function restart() {
    const place = host.mirror()[M.posSamples];
    let made;
    try {
      made = await start(sampleRate, { withModels: true, context });
    } catch (error) {
      console.error(error);
      failed = true;
      apply();
      onError?.(new Error(MODEL_FAILED));
      return;
    }
    stopListening?.();
    (host.dispose ?? (() => {}))();
    ({ host } = made);
    session = newSession();
    master = { slot: MASTER_CHAIN, spec: null, racks: new Map() };
    readings = new Map();
    loudness = null;
    given = new Set();
    withModels = true;
    stopListening = hear();
    if (audio) await loadAudio(audio);
    apply();
    send(command(0, CMD.seek, 0, 0, 0, (place * (plan?.bpm ?? 120)) / (60 * sampleRate)));
  }

  /** What the plan's amp models ask for, once nothing plays. */
  async function settle() {
    if (!held || playing) return;
    if (!withModels) await restart();
    else apply();
  }

  /** A Play uses each model's spare copy; it is made again while nothing plays. */
  const spares = () => given.forEach((handle) => host.post({ type: 'rackModelSpare', handle }));
  const rested = () => new Promise((resolve) => setTimeout(resolve, timers ? 60 : 0));

  function report() {
    const was = playing;
    const mirror = host.mirror();
    if (playing) {
      // Round a second time, what rang out past the last bar is heard over the first bar.
      if (looping && !tails && mirror[M.loopWraps] > report.wraps) {
        tails = true;
        apply();
      }
      const end = Math.max(0, ...[...lengths.values()].map((l) => l.length)) + TAIL * sampleRate;
      if (!looping && mirror[M.posSamples] >= end) {
        playing = false;
        send(command(0, CMD.stop), command(0, CMD.seek, 0, 0, 0, 0));
      }
    }
    const tracks = {};
    for (const [id, have] of session.tracks) {
      const meters = {};
      have.racks.forEach((rack, index) => {
        const key = have.spec.inserts[index]?.key;
        if (key) meters[key] = readings.get(rack.handle) ?? 0;
      });
      tracks[id] = { peak: playing ? mirror[M.chains + 2 * have.slot] : 0, readings: meters };
    }
    if (was && !playing)
      then(async () => {
        await rested();
        spares();
        await settle();
      });
    onState?.({
      type: 'state',
      held,
      playing,
      frame: playing ? mirror[M.posSamples] : 0,
      tracks,
      peak: playing ? Math.max(mirror[M.masterPeakL], mirror[M.masterPeakR]) : 0,
      loudness: loudness && readLoudness(loudness),
    });
  }
  report.wraps = 0;
  const timer = timers ? setInterval(report, REPORT) : null;

  return {
    context,
    /** Effects that did not fit a track's eight slots. */
    get skipped() {
      return planned?.skipped ?? [];
    },
    load: (next) =>
      then(async () => {
        // The audio before this one is given back: at once when nothing is playing, else when
        // the new one has taken over. Kept, it would halve what fits.
        const old = [...new Set([...sources.values()].map((s) => s.slot))];
        const release = () => old.forEach((slot) => host.post({ type: 'sourceFree', slot }));
        if (!playing) release();
        audio = next;
        const mine = await loadAudio(next);
        apply();
        if (playing && timers) setTimeout(() => mine === loads && release(), 250);
      }),
    setPlan: (next) =>
      then(async () => {
        plan = next;
        const ids = modelIdsOf(next.tracks.flatMap((t) => t.racks));
        found = ids.length && models ? await models(ids) : {};
        apply();
        await settle();
      }),
    play: (frame = 0) =>
      then(async () => {
        await context.resume?.();
        tails = false;
        report.wraps = host.mirror()[M.loopWraps];
        send(command(0, CMD.stop));
        if (playing && given.size) await rested();
        playing = false;
        await settle();
        spares();
        measure += 1;
        loudness = null;
        apply();
        const rings = plan?.tracks.some((t) => t.racks.some((r) => RINGING.has(r.type)));
        send(
          command(0, CMD.seek, 0, 0, 0, (frame * (plan?.bpm ?? 120)) / (60 * sampleRate)),
          command(0, CMD.play, 0, 0, 0, rings && frame > 0 ? PREROLL * sampleRate : 0)
        );
        // The meter before this one has been crossfaded out by now.
        const retired = session.retired.length;
        if (retired && timers) setTimeout(() => session.collect(retired), 250);
        playing = true;
      }),
    stop: () =>
      then(() => {
        playing = false;
        send(command(0, CMD.stop));
        if (!given.size && !held) return undefined;
        return rested().then(async () => {
          spares();
          await settle();
        });
      }),
    loop: (on) =>
      then(() => {
        looping = on;
        if (!on && tails) {
          tails = false;
          apply();
        } else setLoop();
      }),
    /** What onState would say now; for tests, which drive the engine themselves. */
    report,
    idle: () => queue,
    dispose: () => {
      clearInterval(timer);
      stopListening?.();
      host.node?.disconnect?.();
      host.dispose?.();
      context.close?.();
    },
  };
}
