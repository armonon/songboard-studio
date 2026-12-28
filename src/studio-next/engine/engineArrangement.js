// Arrange's project played by the engine: Make's blocks where they are drawn, audio blocks
// and takes. It answers the calls Arrange makes of its `sound` (transport, subscribe), and
// `show` takes the place of `apply`: it is given the timeline's project.
//
//   const engine = createArrangeSound();
//   engine.show(shown.project, shown.sources, toMake(doc));
//
// `sources`: id -> { kind: 'pcm', samples or channels, sampleRate } for audio. Make's own
// sources are taken from `made`, whatever `sources` holds under their ids.
import { clipSources, compileArrangement } from './compileArrangement.js';
import { createEngineHost } from './engineHost.js';
import { EngineSession } from './engineSession.js';
import { CMD, LIMITS, M, command } from './engineProtocol.js';

const REPORT = 50; // ms between state messages

async function startHost() {
  const context = new AudioContext({ latencyHint: 'interactive' });
  const host = await createEngineHost(context, { tracks: LIMITS.tracks });
  host.node.connect(context.destination);
  return { context, host, sampleRate: context.sampleRate };
}

export function createArrangeSound({ start = startHost, timers = true } = {}) {
  let host = null;
  let context = null;
  let session = null;
  let sampleRate = 48000;
  let playing = false;
  let queue = null;
  let timer = null;
  let slot = 0;
  const loaded = new Map(); // source id -> { slot, rate, of }
  const listeners = new Set();
  let unsupported = [];

  const boot = async () => {
    ({ context, host, sampleRate } = await start());
    session = new EngineSession({
      post: (message, transfer) => host.post(message, transfer),
      sampleRate,
    });
    if (timers) timer = setInterval(report, REPORT);
  };
  const then = (work) =>
    (queue = (queue ?? boot()).then(work).catch((error) => console.error(error)));
  const send = (...list) => session.send(list);

  function report() {
    if (!host) return;
    const mirror = host.mirror();
    const message = { type: 'state', playing, beat: mirror[M.posBeats], counting: 0 };
    for (const listener of listeners) listener(message);
  }

  return {
    /** What the last project held that could not be played. */
    get unsupported() {
      return unsupported;
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    /** Make's instruments are told of its project; the engine is shown the timeline's. */
    apply() {},
    show: (project, sources, made) =>
      then(async () => {
        const all = { ...sources };
        for (const track of made?.tracks ?? [])
          all[`make:${track.id}`] = { kind: 'make', track, swing: made.swing ?? 50 };
        const song = compileArrangement(project, all, { sampleRate });
        const loading = [];
        for (const { sourceId } of song.clips) {
          const audio = all[sourceId];
          const channels = audio?.channels ?? (audio?.samples && [audio.samples]);
          if (!channels || loaded.get(sourceId)?.of === channels[0]) continue;
          if (slot >= LIMITS.sources) {
            song.unsupported.push(`more than ${LIMITS.sources} recordings`);
            break;
          }
          loaded.set(sourceId, { slot, rate: audio.sampleRate, of: channels[0] });
          // Mono goes to both sides at full level, as the Record screen plays a take.
          loading.push(
            host.loadSource(slot, [channels[0], channels[1] ?? channels[0]])?.catch(() => {
              loaded.delete(sourceId);
              song.unsupported.push('audio that does not fit in memory');
            })
          );
          slot += 1;
        }
        await Promise.all(loading);
        unsupported = song.unsupported;
        song.clips = song.clips.filter((clip) => loaded.has(clip.sourceId));
        session.update(song, { sources: clipSources(song, loaded), playing });
        const retired = session.retired.length;
        if (retired && timers) setTimeout(() => session.collect(retired), 250);
      }),
    transport: (ask) =>
      then(async () => {
        if (ask.rewind) send(command(0, CMD.seek, 0, 0, 0, 0));
        if (ask.seek !== undefined) send(command(0, CMD.seek, 0, 0, 0, ask.seek));
        if (ask.loop !== undefined)
          send(
            command(0, CMD.loop, ask.loop ? 1 : 0, 0, 0, ask.loop?.[0] ?? 0, ask.loop?.[1] ?? 0)
          );
        if (ask.playing === true) {
          await context.resume?.();
          playing = true;
          send(command(0, CMD.play));
        } else if (ask.playing === false) {
          playing = false;
          send(command(0, CMD.stop));
        }
      }),
    report,
    idle: () => queue,
    dispose() {
      clearInterval(timer);
      host?.node?.disconnect?.();
      context?.close?.();
    },
  };
}
