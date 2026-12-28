// Make's sound on the engine: the same six calls as sound.js, so the beat, the click and a take
// are all on one clock. The engine holds one bank of pads and three synths: the beat (or a chop)
// is instrument 0, bass 1, keys 2. A project with a beat and a chop at once needs two banks,
// which it does not have (sharedSound.js then uses sound.js).
//
// `rig` is the rest, for the recorder: the host, and a way to hold the transport while a take
// runs, so that the screen's own seek does not end the take.
import { createEngineHost } from '../engine/engineHost.js';
import {
  LIMITS,
  BYPASS,
  CMD,
  FX,
  M,
  RACK,
  SOURCE,
  TRACK,
  command,
  instrumentCommand,
} from '../engine/engineProtocol.js';
import { createChainPlace } from '../engine/chainPlace.js';
import { loadInstrumentModule } from '../instruments/instrumentHost.js';
import { CMD as INST, command as inst } from '../instruments/instrumentProtocol.js';
import { instrumentOf, sections } from './commands.js';

// Three for the instruments, one for takes as they are, one for the microphone, and the rest
// for recorded tracks that have effects of their own.
export const TRACKS = 32;
const FIRST_CHAIN = 5;
const CHAIN_HANDLES = 199; // rack handles 1 to 199; the monitoring's own start at 200
export const TAKE_TRACK = 3; // tracks 0 to 2 play the instruments; recorded takes play here
export const INPUT_TRACK = 4; // the microphone is heard here ("Hear myself"), never recorded from
const REVERB = 0; // the rack handle of the reverb in the ears
// The last insert of the input's track: the voice's own chain (engineRecorder's monitoring,
// which shares the track) fills the ones before it, so the reverb comes after.
const REVERB_SLOT = 7;
const REVERB_PARAMS = [
  [0, 1.2], // decay, seconds
  [8, 0.25], // mix
];
const SLOT = { beat: 0, chop: 0, bass: 1, keys: 2 };
const CLICK_LEVEL = 0.5;
const TICK = 30; // ms between state messages
const BLOCK = 128; // frames the audio thread renders at a time
const SOON = 0.05; // seconds before `stopAt` at which the stop is put on its exact frame

export async function createEngineSound(
  context,
  { host: makeHost = createEngineHost, library: makeLibrary = loadInstrumentModule } = {}
) {
  const [host, library] = await Promise.all([makeHost(context, { tracks: TRACKS }), makeLibrary()]);
  host.node.connect(context.destination);
  host.post({ type: 'recordPrepare' }); // the count-in without a take uses the same buffers
  const send = (...commands) => host.send(commands);
  for (const slot of [0, 1, 2])
    send(command(0, CMD.trackParam, slot, TRACK.source, 0, SOURCE.instrument(slot)));

  const rate = context.sampleRate;
  const listeners = new Set();
  const sent = new Map();
  let tag = 0;
  let bpm = null;
  let click = false;
  let loop = null;
  let stopAt = null;
  let stopping = false;
  let taking = false; // a take is running; its record command started the transport
  let counting = false; // counting in with no take: the record command is only for the count

  // What the engine says is stale until it has run a block that began after a command was
  // sent: the one under way may have read its commands already.
  let fresh = 0;
  const sending = () => {
    fresh = host.mirror()[M.frame] + 2 * BLOCK;
  };

  const tempo = (next) => {
    bpm = next;
    send(
      command(0, CMD.tempoBegin),
      command(0, CMD.tempoPoint, 0, 0, 0, 0, bpm),
      command(0, CMD.tempoEnd)
    );
  };
  tempo(120);
  // What I hear: parts of 1. `me` and the reverb are "Hear myself" only; no take holds them.
  const ears = { music: 1, click: CLICK_LEVEL, me: 1, reverb: false };
  let armed = { channels: 1, hear: 0 };
  let reverbMade = false;
  const clickNow = () => send(command(0, CMD.click, click ? 1 : 0, 0, 0, ears.click));
  const gain = (track, value) => command(0, CMD.trackParam, track, TRACK.gain, 0, value);
  const MUSIC = [0, 1, 2, TAKE_TRACK];
  /**
   * The engine's arm command for "Hear myself", always on its own track. `armed.hear` is what
   * was asked: 1 through the track's effects (the voice's chain), 2 direct, which still goes
   * through the track when the reverb is on.
   */
  const hearing = () => {
    const mode = armed.hear === 2 && ears.reverb ? 1 : armed.hear;
    return command(0, CMD.arm, INPUT_TRACK, armed.channels, mode);
  };
  const reverbBypass = () =>
    command(0, CMD.insertParam, INPUT_TRACK, REVERB_SLOT, BYPASS, ears.reverb ? 0 : 1);

  // Recorded tracks with effects, each on an engine track of its own.
  const chains = new Map(); // track id -> { track, place }
  const handles = Array.from({ length: CHAIN_HANDLES }, (_, i) => CHAIN_HANDLES - i);
  const post = (list) =>
    list.length && host.post({ type: 'commands', list: Float64Array.from(list.flat()) });
  /**
   * `wanted`: recorded track id -> its racks, as mix/plan.js gives them. Returns track id ->
   * the engine track its takes are to play on; a track without effects is not in it.
   */
  function takeChains(wanted = {}) {
    for (const [id, have] of chains) {
      if (wanted[id]?.length) continue;
      post(have.place.set([], { track: have.track }));
      chains.delete(id);
    }
    for (const [id, all] of Object.entries(wanted)) {
      const racks = all.slice(0, LIMITS.slots);
      if (!racks.length) continue;
      let have = chains.get(id);
      if (!have) {
        const used = new Set([...chains.values()].map((c) => c.track));
        let track = FIRST_CHAIN;
        while (used.has(track)) track += 1;
        if (track >= TRACKS) continue;
        have = { track, place: createChainPlace({ host, handles }) };
        chains.set(id, have);
        post([gain(track, ears.music)]);
      }
      post(have.place.set(racks, { track: have.track }));
    }
    return Object.fromEntries([...chains].map(([id, c]) => [id, c.track]));
  }

  /** Percentages, as the faders say them. The click's 100 is the engine's full level. */
  function levels({ music = 100, click: clickAt = 50, me = 100, reverb = false }) {
    ears.music = music / 100;
    ears.click = clickAt / 100;
    ears.me = me / 100;
    if (reverb && !reverbMade) {
      reverbMade = true;
      host.post({
        type: 'rackCreate',
        handle: REVERB,
        rackType: RACK.reverb,
        params: REVERB_PARAMS,
        bypass: false,
      });
      send(command(0, CMD.insertSet, INPUT_TRACK, REVERB_SLOT, FX.rack, REVERB));
    }
    const changed = ears.reverb !== reverb;
    ears.reverb = reverb;
    if (changed && reverbMade) send(reverbBypass());
    const playing = [...MUSIC, ...[...chains.values()].map((c) => c.track)];
    send(...playing.map((t) => gain(t, ears.music)), gain(INPUT_TRACK, ears.me));
    clickNow();
    if (changed && armed.hear) send(hearing());
  }

  host.listen((message) => {
    if (message.type === 'takeEnd') taking = false;
  });

  const now = () => {
    const mirror = host.mirror();
    const state = mirror[M.recState];
    return {
      mirror,
      beat: mirror[M.posBeats],
      playing: Boolean(mirror[M.playing]),
      counting: state === 1 ? (mirror[M.countIn] / rate) * ((bpm || 120) / 60) : 0,
      recState: state,
    };
  };

  const timer = setInterval(() => {
    const at = now();
    if (at.mirror[M.frame] < fresh) return;
    if (counting && at.recState === 3) {
      // Counted in: the transport runs on, and the empty take is ended.
      counting = false;
      send(command(0, CMD.recordStop, 0, 0, 0, -1));
    }
    if (stopAt !== null && at.playing && !stopping) {
      const end = Math.round((stopAt * 60 * rate) / bpm);
      const left = end - at.mirror[M.posSamples];
      if (left <= SOON * rate) {
        // On its own frame; nothing else is due before it.
        stopping = true;
        send(command(at.mirror[M.frame] + Math.max(0, left), CMD.stop));
      }
    }
    for (const fn of listeners)
      fn({
        type: 'state',
        beat: at.beat,
        playing: at.playing || at.recState === 1,
        counting: at.counting,
      });
  }, TICK);

  const put = (instrument, list) =>
    send(
      ...list.map(([cmd, a, b, x, y, z]) => instrumentCommand(0, instrument, cmd, a, b, x, y, z))
    );

  function transport(change) {
    if (change.playing) context.resume?.();
    const out = [];
    if (change.bpm && change.bpm !== bpm) tempo(change.bpm);
    if (change.click !== undefined) click = change.click;
    if (change.stopAt !== undefined) {
      stopAt = change.stopAt;
      stopping = false;
    }
    if (change.click !== undefined || change.countIn) clickNow();
    if (change.loop !== undefined) {
      loop = change.loop;
      out.push(command(0, CMD.loop, loop ? 1 : 0, 0, 0, loop?.[0] ?? 0, loop?.[1] ?? 0));
    }
    const at = now();
    let beat = change.seek ?? (change.rewind ? 0 : null);
    // A loop that got shorter while playing folds the position back inside it.
    if (beat === null && loop && at.beat >= loop[1] && loop[1] > loop[0])
      beat = loop[0] + ((at.beat - loop[0]) % (loop[1] - loop[0]));
    if (change.playing === false) {
      counting = false;
      out.push(command(0, CMD.stop));
    }
    if (beat !== null && !taking) {
      stopping = false;
      out.push(command(0, CMD.seek, 0, 0, 0, beat));
    }
    if (change.playing && !taking) {
      stopping = false;
      if (change.countIn) {
        counting = true;
        out.unshift(command(0, CMD.stop));
        out.push(command(0, CMD.record, 0, 0, 0, beat ?? at.beat, 0, change.countIn));
      } else out.push(command(0, CMD.play));
    }
    if (out.length) {
      sending();
      host.send(out);
    }
  }

  const sound = {
    context,
    library,
    get latency() {
      return host.mirror()[M.latency] || 0;
    },
    outputDelay: () => (context.outputLatency || 0) + (context.baseLatency || 0),
    apply(project) {
      const next = sections(project);
      for (const name of sent.keys())
        if (!next[name]) {
          sent.delete(name);
          if (name.endsWith('/content'))
            put(SLOT[name.split('/')[0]], [inst(INST.PATTERN_CLEAR, -1), inst(INST.NOTES_CLEAR)]);
        }
      for (const [name, { to, list }] of Object.entries(next)) {
        const text = JSON.stringify(list);
        if (sent.get(name) === text) continue;
        sent.set(name, text);
        put(SLOT[to], list);
      }
    },
    press(track, note, velocity) {
      context.resume?.();
      tag += 1;
      put(SLOT[instrumentOf(track)], [inst(INST.NOTE_ON, note, 0, -1, 0, velocity)]);
      const at = now();
      const message = {
        type: 'played',
        tag,
        beat: at.beat,
        playing: at.playing,
        counting: at.counting,
      };
      queueMicrotask(() => listeners.forEach((fn) => fn(message)));
      return tag;
    },
    release(track, note) {
      tag += 1;
      put(SLOT[instrumentOf(track)], [inst(INST.NOTE_OFF, note, 0, -1)]);
      return tag;
    },
    transport,
    levels,
    sample(track, sampleRate, channels) {
      for (const name of sent.keys()) if (name.startsWith('chop/')) sent.delete(name);
      host.loadPadAudio(SLOT[instrumentOf(track)], 0, channels, sampleRate);
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    close() {
      clearInterval(timer);
    },
  };

  sound.rig = {
    host,
    /** The host as the take's capture is to see it: what it sends is noted here first. */
    captureHost: {
      ...host,
      send(commands) {
        const out = commands.map((one) => {
          const [, type, , b, c, , y] = one;
          if (type === CMD.record) {
            taking = true;
            counting = false;
          } else if (type === CMD.tempoPoint) bpm = y;
          else if (type === CMD.arm) {
            armed = { channels: b, hear: c };
            return hearing();
          }
          return one;
        });
        sending();
        return host.send(out);
      },
    },
    get bpm() {
      return bpm;
    },
    takeChains,
    /** Instruments silent while the timing check listens for its clicks. */
    mute(on) {
      for (const slot of [0, 1, 2]) send(gain(slot, on ? 0 : ears.music));
    },
  };
  return sound;
}
