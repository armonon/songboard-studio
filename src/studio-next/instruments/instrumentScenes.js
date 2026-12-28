// Busy scenes for the native-against-WebAssembly comparison and the cost figures. All
// material is generated here; nothing is a recording.
import {
  CMD,
  P,
  PAD,
  TYPE,
  command,
  noteCommand,
  stepCommand,
  tempoCommands,
} from './instrumentProtocol.js';

export function testSample(sampleRate = 44100, seconds = 1.5) {
  const data = new Float32Array(Math.round(seconds * sampleRate));
  let seed = 12345;
  for (let i = 0; i < data.length; i += 1) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const beat = (i % Math.round(sampleRate * 0.25)) / sampleRate;
    const noise = (seed >>> 9) / 4194304 - 1;
    data[i] =
      0.4 * Math.exp(-beat / 0.04) * noise +
      0.3 * Math.sin((2 * Math.PI * 220 * i) / sampleRate) * Math.exp(-beat / 0.2);
  }
  return data;
}

const tempo = tempoCommands([
  { beat: 0, bpm: 92 },
  { beat: 6.5, bpm: 133.3 },
  { beat: 14, bpm: 71.7 },
]);
const at = (frame, list) => list.map((c) => [frame, ...c]);

function padsScene(kit) {
  const setup = [...tempo, command(CMD.KIT, kit), command(CMD.PARAM, P.SWING, 0, 0.5)];
  for (let step = 0; step < 16; step += 1)
    for (let pad = 0; pad < 16; pad += 1)
      if ((step * 7 + pad * 5) % 11 < 3)
        setup.push(stepCommand(0, step, pad, 0.3 + 0.04 * pad, pad % 3 === 0 ? 0.6 : 1));
  setup.push(command(CMD.PAD_SAMPLE, 8, 0, 3000, 30000), command(CMD.PAD_PARAM, 8, PAD.PITCH, 3.3));
  setup.push(command(CMD.PAD_PARAM, 3, PAD.DECAY, 0.2), command(CMD.PAD_PARAM, 0, PAD.DECAY, 1));
  return [...at(0, setup), ...at(96000, [command(CMD.KIT, (kit + 1) % 3)])];
}

function synthScene(preset) {
  const setup = [
    ...tempo,
    command(CMD.PRESET, preset),
    command(CMD.PARAM, P.KEY, 0, 9),
    command(CMD.PARAM, P.SCALE, 0, 1),
    command(CMD.PARAM, P.SCALE_LOCK, 0, 1),
    command(CMD.PARAM, P.CHORD, 0, preset >= 3 && preset <= 5 ? 2 : 0),
  ];
  for (let i = 0; i < 40; i += 1)
    setup.push(
      noteCommand(40 + ((i * 5) % 30), i * 0.37, 0.2 + (i % 5) * 0.3, 0.5 + (i % 3) * 0.2)
    );
  setup.push(command(CMD.NOTES_LOOP, 0, 0, 16));
  return [
    ...at(0, setup),
    ...at(48000, [command(CMD.NOTE_ON, 62, 0, -1, 0, 0.7)]),
    ...at(96000, [command(CMD.NOTE_OFF, 62, 0, -1), command(CMD.PARAM, P.CUTOFF_HZ, 0, 900)]),
  ];
}

export function scenes(seconds = 12) {
  const sample = { slot: 0, rate: 44100, data: testSample() };
  const frames = seconds * 48000;
  return [
    ...[0, 1, 2].map((kit) => ({
      name: `pads, kit ${kit} then ${(kit + 1) % 3}, one resampled slice`,
      type: TYPE.pads,
      frames,
      sources: [sample],
      commands: padsScene(kit),
    })),
    ...[0, 1, 2, 3, 4, 5, 6].map((preset) => ({
      name: `synth, preset ${preset}`,
      type: TYPE.synth,
      frames,
      sources: [],
      commands: synthScene(preset),
    })),
  ];
}
