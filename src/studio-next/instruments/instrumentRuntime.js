// Runs the instruments' WebAssembly module outside an AudioWorklet: on the page (chop, cost)
// and in Node (wasm/dsp/test/inst_compare.mjs). No DOM, no audio API.

export function instantiate(module) {
  const imports = {};
  for (const { module: from, name } of WebAssembly.Module.imports(module)) {
    imports[from] ??= {};
    imports[from][name] = () => 0;
  }
  const exports = new WebAssembly.Instance(module, imports).exports;
  exports._initialize?.();
  return exports;
}

export function createInstrument(x, type, sampleRate) {
  const inst = x.sat_inst_create(type);
  if (!inst || !x.sat_inst_prepare(inst, sampleRate, 128))
    throw new Error('The instrument could not be created (out of memory).');
  return inst;
}

export function send(x, inst, commands) {
  for (const c of commands) x.sat_inst_command(inst, ...c);
}

/** Copies the user's audio (1 or 2 Float32Arrays) into a source slot and marks it ready. */
export function writeSource(x, inst, slot, channels, sourceRate) {
  const frames = channels[0].length;
  const at = x.sat_inst_source_alloc(inst, slot, channels.length, frames, sourceRate);
  if (!at) throw new Error('Out of memory for audio.');
  const heap = new Float32Array(x.memory.buffer, at, frames * channels.length);
  channels.forEach((data, index) => heap.set(data, index * frames));
  x.sat_inst_command(inst, 50, slot, 0, frames, 0, 0);
}

/**
 * Renders `frames` in blocks of up to 128. `commands` are [frame, cmd, a, b, x, y, z] in rising
 * frame order; a block is split where one falls. With `time` (returns ms), times every block.
 */
export function render(x, inst, commands, frames, { time = null } = {}) {
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  const a = x.sat_inst_buffer_create(128);
  const b = x.sat_inst_buffer_create(128);
  const heap = new Float32Array(x.memory.buffer);
  const micros = [];
  let next = 0;
  for (let done = 0; done < frames; ) {
    while (next < commands.length && commands[next][0] <= done)
      x.sat_inst_command(inst, ...commands[next++].slice(1));
    let n = Math.min(128, frames - done);
    if (next < commands.length) n = Math.min(n, commands[next][0] - done);
    const before = time ? time() : 0;
    x.sat_inst_process(inst, a, b, n, done, 1);
    if (time) micros.push((time() - before) * 1000);
    left.set(heap.subarray(a >> 2, (a >> 2) + n), done);
    right.set(heap.subarray(b >> 2, (b >> 2) + n), done);
    done += n;
  }
  x.sat_inst_buffer_destroy(a);
  x.sat_inst_buffer_destroy(b);
  return { left, right, micros, latency: x.sat_inst_latency(inst) };
}

/** The frames at which `mono` should be cut: the engine's onset finder. */
export function findSlices(x, mono, sampleRate, sensitivity = 0.6) {
  const slices = x.sat_slices_create(sampleRate);
  const at = x.sat_inst_buffer_create(mono.length);
  if (!slices || !at) throw new Error('Out of memory for audio.');
  new Float32Array(x.memory.buffer, at, mono.length).set(mono);
  const count = x.sat_slices_detect(slices, at, mono.length, sensitivity);
  const found = [];
  for (let i = 0; i < count; i += 1) found.push(x.sat_slices_at(slices, i));
  x.sat_inst_buffer_destroy(at);
  x.sat_slices_destroy(slices);
  return found;
}

/** [start, end] frames for up to 16 pads; end 0 means the end of the audio. */
export const slicesToPads = (markers, pads = 16) =>
  markers.slice(0, pads).map((start, i) => ({ start, end: markers[i + 1] ?? 0 }));
