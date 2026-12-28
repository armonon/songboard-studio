// The engine in this thread, without an AudioWorklet: the same messages the worklet takes,
// applied to the same WebAssembly module, rendered on demand. The export worker runs it, and
// so do the tests. Commands are pushed exactly as the worklet pushes them: in order, as many
// as fit, the rest before the next block.
import { createEngine, instantiate } from './engineRuntime.js';
import { CMD, INST_SOURCE_VALID, M, command, instrumentCommand } from './engineProtocol.js';

const BLOCK = 128;
const RECORD = 8;

export async function createDirectEngine(bytes, config) {
  const x = instantiate(await WebAssembly.compile(bytes));
  const engine = createEngine(x, config);
  const left = x.sat_buffer_create(BLOCK);
  const right = x.sat_buffer_create(BLOCK);
  if (!left || !right) throw new Error('Out of memory.');
  const backlog = [];
  let at = 0;
  let frame = 0;

  const floats = (pointer, length) => new Float32Array(x.memory.buffer, pointer, length);

  function post(message) {
    const { type, slot, index } = message;
    if (type === 'commands') backlog.push(message.list);
    else if (type === 'srcOpen') {
      if (!x.sat_engine_source_open(engine, slot, message.channels, message.frames))
        throw new Error('Out of memory for audio.');
    } else if (type === 'srcChunk') {
      const pointer = x.sat_engine_source_chunk(engine, slot, index);
      if (!pointer) return;
      message.data.forEach((data, c) =>
        floats(pointer + 4 * c * data.length, data.length).set(data)
      );
      x.sat_engine_source_chunk_ready(engine, slot, index);
    } else if (type === 'srcDrop') x.sat_engine_source_chunk_drop(engine, slot, index);
    else if (type === 'sourceFree') x.sat_engine_source_free(engine, slot);
    else if (type === 'env') {
      const pointer = x.sat_engine_env_alloc(engine, slot, message.points.length / 2);
      if (!pointer) throw new Error('Out of memory for automation.');
      new Float64Array(x.memory.buffer, pointer, message.points.length).set(message.points);
    } else if (type === 'envFree') x.sat_engine_env_free(engine, slot);
    else if (type === 'rackCreate') {
      const { handle, rackType, params, bypass } = message;
      if (!x.sat_engine_rack_create(engine, handle, rackType))
        throw new Error('Out of memory for an effect.');
      for (const [id, value] of params) x.sat_engine_rack_param(engine, handle, id, value);
      if (bypass) x.sat_engine_rack_param(engine, handle, -1, 1);
      if (!x.sat_engine_rack_prepare(engine, handle))
        throw new Error('Out of memory for an effect.');
    } else if (type === 'rackModel') {
      const { handle, head, weights } = message;
      const text = x.sat_buffer_create(Math.ceil(head.length / 4) + 1);
      const data = x.sat_buffer_create(weights.length);
      new Uint8Array(x.memory.buffer).set(head, text);
      floats(data, weights.length).set(weights);
      const done = x.sat_engine_rack_model?.(
        engine,
        handle,
        text,
        head.length,
        data,
        weights.length,
        0,
        0
      );
      x.sat_buffer_destroy(text);
      x.sat_buffer_destroy(data);
      if (done !== 1) tell({ type: 'modelFailed', handle });
    } else if (type === 'rackModelSpare') x.sat_engine_rack_model_spare?.(engine, message.handle);
    else if (type === 'rackFree') x.sat_engine_rack_free(engine, message.handle);
    else if (type === 'recordPrepare') prepareRecord();
    else if (type === 'watch') {
      watched = message.handles;
      meter = message.loudness;
    } else if (type === 'padSource') {
      const { instrument, channels, rate } = message;
      const length = channels[0].length;
      const pointer = x.sat_engine_inst_source_alloc(
        engine,
        instrument,
        slot,
        channels.length,
        length,
        rate
      );
      if (!pointer) throw new Error('Out of memory for audio.');
      channels.forEach((data, c) => floats(pointer + 4 * c * length, length).set(data));
      backlog.push(
        Float64Array.from(instrumentCommand(0, instrument, INST_SOURCE_VALID, slot, 0, length))
      );
    } else if (type === 'padSourceFree')
      x.sat_engine_inst_source_free(engine, message.instrument, slot);
  }

  let takes = null; // { inLeft, inRight, out, recording }
  let watched = [];
  let meter;
  const listeners = new Set();
  const tell = (message) => listeners.forEach((listener) => listener(message));

  function prepareRecord() {
    if (takes) return;
    if (!x.sat_engine_record_prepare(engine, 2)) throw new Error('Out of memory for recording.');
    const inLeft = x.sat_buffer_create(BLOCK);
    const inRight = x.sat_buffer_create(BLOCK);
    const out = x.sat_buffer_create(2 * BLOCK);
    if (!inLeft || !inRight || !out) throw new Error('Out of memory for recording.');
    takes = { inLeft, inRight, out, recording: false };
  }

  // The same messages the worklet sends.
  function drainTake() {
    let n;
    while ((n = x.sat_engine_record_read(engine, takes.out, BLOCK)) > 0)
      tell({
        type: 'take',
        left: floats(takes.out, n).slice(),
        right: floats(takes.out + 4 * BLOCK, n).slice(),
      });
    const state = mirror();
    if (takes.recording && state[M.recState] === 0) {
      const count = x.sat_engine_record_marks(engine, takes.out, BLOCK);
      tell({
        type: 'takeEnd',
        frames: state[M.recFrames],
        lost: state[M.recLost],
        marks: Array.from(new Float64Array(x.memory.buffer, takes.out, count)),
      });
    }
    takes.recording = state[M.recState] !== 0;
  }

  function feed() {
    while (backlog.length) {
      const list = backlog[0];
      while (at < list.length) {
        if (!x.sat_engine_push(engine, ...list.subarray(at, at + RECORD))) return;
        at += RECORD;
      }
      backlog.shift();
      at = 0;
    }
  }

  /** The next `frames` of output; `input` is what comes in meanwhile (once recording is on). */
  function render(frames, input = null) {
    const out = [new Float32Array(frames), new Float32Array(frames)];
    for (let done = 0; done < frames; done += BLOCK) {
      const n = Math.min(BLOCK, frames - done);
      feed();
      if (takes) {
        const block = input?.subarray(done, done + n);
        if (block) floats(takes.inLeft, n).set(block);
        x.sat_engine_process_in(engine, block ? takes.inLeft : 0, 0, left, right, n);
        drainTake();
      } else x.sat_engine_process(engine, left, right, n);
      out[0].set(floats(left, n), done);
      out[1].set(floats(right, n), done);
      frame += n;
    }
    if (watched.length || meter !== undefined)
      tell({
        type: 'readings',
        handles: watched,
        values: watched.map((handle) => x.sat_engine_rack_get(engine, handle, 0)),
        loudness:
          meter === undefined
            ? null
            : Array.from({ length: 8 }, (_, i) => x.sat_engine_rack_get(engine, meter, i)),
      });
    return out;
  }

  const mirror = () =>
    new Float64Array(x.memory.buffer, x.sat_engine_mirror(engine), M.size).slice();

  /** Commands as arrays of 8 numbers, as engineHost.send takes them. */
  const send = (commands) => post({ type: 'commands', list: Float64Array.from(commands.flat()) });

  /** As engineHost.loadSource: audio at the engine's own rate, into a source slot. */
  function loadSource(slot, channels) {
    const length = channels[0].length;
    const pointer = x.sat_engine_source_alloc(engine, slot, channels.length, length);
    if (!pointer) return Promise.reject(new Error('Out of memory for audio.'));
    channels.forEach((data, c) => floats(pointer + 4 * c * length, length).set(data));
    backlog.push(Float64Array.from(command(0, CMD.sourceValid, slot, 0, 0, length)));
    return Promise.resolve();
  }

  return {
    send,
    post,
    loadSource,
    listen: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    render,
    mirror,
    frame: () => frame,
    bytes: () => x.sat_engine_memory_bytes(engine),
    dispose: () => x.sat_engine_destroy(engine),
  };
}
