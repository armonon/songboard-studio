// The whole loop as audio, made off the audio thread from the same commands that play it.
// The click is left out. The instruments' 48 samples of delay are cut off the front.
import { TYPE } from '../instruments/instrumentProtocol.js';
import { tempoCommands } from '../instruments/instrumentProtocol.js';
import { createInstrument, render, send, writeSource } from '../instruments/instrumentRuntime.js';
import { sections } from './commands.js';
import { loopBeats } from './project.js';

export function renderProject(x, project, { sampleRate = 48000, tail = 1 } = {}) {
  const sample = project.tracks.find((t) => t.slices)?.sample;
  const beats = loopBeats(project);
  const body = Math.round((beats * 60 * sampleRate) / project.tempo);
  const frames = body + Math.round(tail * sampleRate);
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  const parts = sections(project);
  for (const to of new Set(Object.values(parts).map((p) => p.to))) {
    const inst = createInstrument(
      x,
      to === 'beat' || to === 'chop' ? TYPE.pads : TYPE.synth,
      sampleRate
    );
    send(x, inst, tempoCommands([{ beat: 0, bpm: project.tempo }]));
    if (to === 'chop' && sample) writeSource(x, inst, 0, sample.channels, sample.rate);
    for (const part of Object.values(parts)) if (part.to === to) send(x, inst, part.list);
    const latency = x.sat_inst_latency(inst);
    // The loop is played once, then the transport stops and what is sounding rings out: the
    // next downbeat must not be in the file.
    const played = render(x, inst, [], body);
    const rest = renderTail(x, inst, frames - body + latency, body);
    for (let i = 0; i < frames; i += 1) {
      const at = i + latency;
      left[i] += at < body ? played.left[at] : rest.left[at - body];
      right[i] += at < body ? played.right[at] : rest.right[at - body];
    }
    x.sat_inst_destroy(inst);
  }
  return { left, right, sampleRate, beats };
}

function renderTail(x, inst, frames, from) {
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  const a = x.sat_inst_buffer_create(128);
  const b = x.sat_inst_buffer_create(128);
  const heap = new Float32Array(x.memory.buffer);
  for (let done = 0; done < frames; done += 128) {
    const n = Math.min(128, frames - done);
    x.sat_inst_process(inst, a, b, n, from + done, 0);
    left.set(heap.subarray(a >> 2, (a >> 2) + n), done);
    right.set(heap.subarray(b >> 2, (b >> 2) + n), done);
  }
  x.sat_inst_buffer_destroy(a);
  x.sat_inst_buffer_destroy(b);
  return { left, right };
}

/** 24-bit stereo WAV. */
export function wavBytes({ left, right, sampleRate }) {
  const data = left.length * 6;
  const bytes = new ArrayBuffer(44 + data);
  const view = new DataView(bytes);
  const text = (at, s) => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  text(0, 'RIFF');
  view.setUint32(4, 36 + data, true);
  text(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 2, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 6, true);
  view.setUint16(32, 6, true);
  view.setUint16(34, 24, true);
  text(36, 'data');
  view.setUint32(40, data, true);
  let at = 44;
  for (let i = 0; i < left.length; i += 1)
    for (const channel of [left, right]) {
      const v = Math.round(Math.max(-1, Math.min(1, channel[i])) * 8388607);
      view.setUint8(at, v & 255);
      view.setUint8(at + 1, (v >> 8) & 255);
      view.setUint8(at + 2, (v >> 16) & 255);
      at += 3;
    }
  return bytes;
}
