// What Make asks of whatever makes the sound. Today that is the instruments' own worklet
// (instrumentHost.js). The mixer engine can take its place by giving the same six calls:
//
//   apply(project)                 make the instruments hold this project
//   press(track, note, velocity)   a note or pad now; returns a tag
//   release(track, note)           returns a tag
//   transport(change)              { playing, bpm, loop, stopAt, rewind, countIn, click }
//   sample(track, rate, channels)  the audio a chopped beat plays
//   subscribe(fn)                  fn({ type: 'state' | 'played', ... })
//
// and `latency` (the engine's own delay in samples) and `outputDelay()` (seconds between
// the engine and the ear, as the browser reports it; not measured).
import { createInstrumentHost, loadInstrumentModule } from '../instruments/instrumentHost.js';
import { CMD, command } from '../instruments/instrumentProtocol.js';
import { clickSetup, instrumentOf, sections } from './commands.js';

export async function createInstrumentSound(
  context,
  { library: makeLibrary = loadInstrumentModule, host: makeHost = createInstrumentHost } = {}
) {
  const library = await makeLibrary();
  const listeners = new Set();
  let seq = 0; // of the latest transport change sent
  const host = await makeHost(context, library, (message) => {
    // A state posted before the worklet had that change would show a count-in as not there.
    if (message.type === 'state' && message.seq !== undefined && message.seq < seq) return;
    for (const fn of listeners) fn(message);
  });
  host.send('click', ...clickSetup());
  const sent = new Map();
  let tag = 0;
  return {
    context,
    library,
    latency: host.latency,
    outputDelay: () => (context.outputLatency || 0) + (context.baseLatency || 0),
    apply(project) {
      const now = sections(project);
      // A beat that is no longer in the project (an undone chop) must stop sounding.
      for (const name of sent.keys())
        if (!now[name] && name.endsWith('/content')) {
          sent.delete(name);
          host.send(name.split('/')[0], command(CMD.PATTERN_CLEAR, -1), command(CMD.NOTES_CLEAR));
        }
      for (const [name, { to, list }] of Object.entries(now)) {
        const text = JSON.stringify(list);
        if (sent.get(name) === text) continue;
        sent.set(name, text);
        host.send(to, ...list);
      }
    },
    press(track, note, velocity) {
      context.resume?.();
      tag += 1;
      host.sendTagged(instrumentOf(track), [command(CMD.NOTE_ON, note, 0, -1, 0, velocity)], tag);
      return tag;
    },
    release(track, note) {
      tag += 1;
      host.sendTagged(instrumentOf(track), [command(CMD.NOTE_OFF, note, 0, -1)], tag);
      return tag;
    },
    transport(change) {
      if (change.playing) context.resume?.();
      seq += 1;
      host.transport({ ...change, seq });
    },
    sample(track, rate, channels) {
      for (const name of sent.keys()) if (name.startsWith('chop/')) sent.delete(name);
      host.sample(0, rate, channels, [], instrumentOf(track));
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}
