// Notes from a MIDI keyboard or pad controller, where the browser has Web MIDI.

/** A note on or off from one MIDI message, or null for anything else. */
export function parseMidi(data) {
  const [status, note, velocity] = data;
  const kind = status & 0xf0;
  if (kind === 0x90 && velocity > 0) return { on: true, note, velocity: velocity / 127 };
  if (kind === 0x80 || kind === 0x90) return { on: false, note, velocity: 0 };
  return null;
}

export const midiAvailable = (nav = globalThis.navigator) =>
  typeof nav?.requestMIDIAccess === 'function';

/**
 * Listens to every MIDI input, also ones plugged in later. Asks the browser for permission.
 * Returns { names(), close() }.
 */
export async function openMidi(onNote, nav = globalThis.navigator) {
  if (!midiAvailable(nav)) throw new Error('This browser cannot read a MIDI keyboard.');
  const access = await nav.requestMIDIAccess();
  const handle = ({ data }) => {
    const note = parseMidi(data);
    if (note) onNote(note);
  };
  const connect = () => access.inputs.forEach((input) => (input.onmidimessage = handle));
  connect();
  access.onstatechange = connect;
  return {
    names: () => [...access.inputs.values()].map((input) => input.name),
    close() {
      access.onstatechange = null;
      access.inputs.forEach((input) => (input.onmidimessage = null));
    },
  };
}
