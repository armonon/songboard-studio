// Recording through the engine: the input goes into the mixer, the engine counts in and clicks
// on its own clock, and the take starts on its exact sample. No screen and no browser devices
// here: `host` is the worklet (engineHost) or the engine in this thread (directEngine), with
// post, listen and send.
//
//   const capture = createEngineCapture({ host, rate, tempoMap });
//   capture.arm({ track, channels, hear: 'off' | 'effects' | 'direct' });
//   capture.start({ beat, countIn, offset, click, loop })   beats; offset in frames
//   await capture.stop()  -> { data, right, rate, seconds, passes, lost }
//   await capture.measure(render?)  -> the frames from the transport to the input
import { CMD, command } from './engineProtocol.js';
import { beatToSeconds, normalizeTempoMap } from '../project/tempoMap.js';

const HEAR = { off: 0, effects: 1, direct: 2 };
const CHECK_BEATS = 4; // clicks the timing check listens for
const CHECK_BPM = 90; // one every 0.67 s, longer than any round trip worth keeping

const join = (parts) => {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};

/** The median distance from each click's place to where it was heard, in frames; else null. */
export function clickOffset(data, expected) {
  let top = 0;
  for (let i = 0; i < data.length; i += 1) top = Math.max(top, Math.abs(data[i]));
  if (top < 0.01) return null; // nothing was heard
  const found = [];
  for (let i = 0, quiet = Infinity; i < data.length; i += 1) {
    if (Math.abs(data[i]) > top / 3) {
      if (quiet > 2000) found.push(i);
      quiet = 0;
    } else quiet += 1;
  }
  if (found.length !== expected.length) return null;
  const off = found.map((at, i) => at - expected[i]).sort((a, b) => a - b);
  if (off[off.length - 1] - off[0] > 200) return null; // they do not agree
  return off[Math.floor(off.length / 2)];
}

export function createEngineCapture({ host, rate, tempoMap = [{ beat: 0, bpm: 120 }], onPiece }) {
  let tempo = normalizeTempoMap(tempoMap);
  let parts = [[], []];
  let finish = null;
  let ended = null; // a take that ended by itself (told to end, or the transport stopped)
  let running = false;

  const send = (...commands) => host.send(commands);
  const sendTempo = () =>
    send(
      command(0, CMD.tempoBegin),
      ...tempo.map(({ beat, bpm }) => command(0, CMD.tempoPoint, 0, 0, 0, beat, bpm)),
      command(0, CMD.tempoEnd)
    );

  host.listen((message) => {
    if (message.type === 'take') {
      parts[0].push(message.left);
      parts[1].push(message.right);
      onPiece?.(message.left);
    } else if (message.type === 'takeEnd') {
      const data = join(parts[0]);
      const edges = [0, ...message.marks, data.length];
      const take = {
        data,
        right: join(parts[1]),
        rate,
        seconds: data.length / rate,
        // One entry per time round a loop: where it starts in `data`, and how long it is.
        passes: edges.slice(0, -1).map((from, i) => ({ from, frames: edges[i + 1] - from })),
        lost: message.lost,
      };
      running = false;
      if (finish) finish(take);
      else ended = take;
      finish = null;
    }
  });
  host.post({ type: 'recordPrepare' });
  sendTempo();

  const capture = {
    get recording() {
      return running;
    },
    setTempoMap(points) {
      tempo = normalizeTempoMap(points);
      sendTempo();
    },
    arm({ track = 0, channels = 1, hear = 'off' } = {}) {
      send(command(0, CMD.arm, track, channels, HEAR[hear] ?? 0));
    },
    metronome(on, level = 0.5) {
      // The level is the count-in's too: 0 when something else is playing the click.
      send(command(0, CMD.click, on ? 1 : 0, 0, 0, level));
    },
    start({ beat = 0, countIn = 0, offset = 0, click = false, level = 0.5, loop = null } = {}) {
      if (running) return false;
      parts = [[], []];
      ended = null;
      running = true;
      capture.metronome(click, level);
      send(
        command(0, CMD.loop, loop ? 1 : 0, 0, 0, loop?.[0] ?? 0, loop?.[1] ?? 0),
        command(0, CMD.record, 0, 0, 0, beat, offset, countIn)
      );
      return true;
    },
    /** Ends the take and the transport. Resolves with the take, or null when none began. */
    stop() {
      if (ended) {
        const take = ended;
        ended = null;
        send(command(0, CMD.stop));
        return Promise.resolve(take);
      }
      if (!running) return Promise.resolve(null);
      return new Promise((resolve) => {
        finish = resolve;
        send(command(0, CMD.stop));
      });
    },
    /**
     * The timing check: clicks go out, the input listens. Returns the frames between the
     * transport and the input (the engine's own latency included), which is what `start`
     * takes as `offset`; null when the clicks were not heard. `wait(seconds)` lets that much
     * audio happen.
     */
    async measure(wait) {
      const before = tempo;
      capture.setTempoMap([{ beat: 0, bpm: CHECK_BPM }]);
      capture.start({ beat: 0, click: true });
      const seconds = beatToSeconds(tempo, CHECK_BEATS);
      // Half a beat short, so that a fifth click is not asked for.
      await wait(seconds - 30 / CHECK_BPM);
      capture.metronome(false);
      await wait(30 / CHECK_BPM);
      const done = capture.stop();
      await wait(0.05);
      const take = await done;
      capture.setTempoMap(before);
      const expected = Array.from({ length: CHECK_BEATS }, (_, i) =>
        Math.round((i * 60 * rate) / CHECK_BPM)
      );
      return take && clickOffset(take.data, expected);
    },
  };
  return capture;
}
