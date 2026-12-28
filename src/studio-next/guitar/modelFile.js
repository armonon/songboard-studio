// A player's own amp model file (a ".nam" file), read off the audio thread.
//
// Reading is in two steps, both away from the audio thread (the main thread or a worker):
//
//   1. readModelText / readModelFile: is this a model file at all? Splits it into the small
//      text that describes the network (`head`) and its weights as numbers. Plain JavaScript.
//   2. checkModel: builds the model once in a copy of the effects module, which finds every
//      fault the network code can find, and reads how big it is and what it expects.
//
// Only a file that passed both goes to the engine, as { head, weights }: the audio side then
// has only to build what is already known to build.
//
// Every failure is a ModelFileError whose message is one plain sentence to show as it is.
// The file never leaves the device: nothing here uploads or stores it.

export class ModelFileError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ModelFileError';
  }
}

/** A file larger than this is not read. Real ones are under 1 MB. */
export const MOST_BYTES = 64 * 1024 * 1024;
const MOST_WEIGHTS = 8 * 1024 * 1024;

const fail = (message) => {
  throw new ModelFileError(message);
};

/**
 * The usual sizes, by the channels of a WaveNet's first part. Standard is the shape of the
 * code's own example; the three smaller ones are as recalled, not checked against the trainer.
 */
const SIZES = { 16: 'standard', 12: 'lite', 8: 'feather', 4: 'nano' };

export function modelSize(kind, config) {
  if (kind === 'LSTM') return 'lstm';
  if (kind !== 'WaveNet') return 'other';
  const first = config?.layers?.[0];
  return (first && !first.slimmable && SIZES[first.channels]) || 'other';
}

/**
 * `text`: the file's contents. Returns { head, weights, about } where `head` is the file's text
 * without its top-level weights, `weights` a Float32Array, and `about` what can be shown before
 * the model is built: { kind, version, size, sampleRate, weights, name, loudness }.
 */
export function readModelText(text) {
  if (typeof text !== 'string' || !text.trim()) fail('This file is empty.');
  if (text.length > MOST_BYTES) fail('This file is too big to be an amp model.');
  let file;
  try {
    file = JSON.parse(text);
  } catch {
    fail('This is not an amp model file: it could not be read.');
  }
  if (!file || typeof file !== 'object' || Array.isArray(file))
    fail('This is not an amp model file.');
  for (const key of ['version', 'architecture', 'config', 'weights'])
    if (!(key in file)) fail(`This is not an amp model file: it has no "${key}".`);
  if (typeof file.version !== 'string' || typeof file.architecture !== 'string')
    fail('This is not an amp model file: its version or kind is not text.');
  if (!Array.isArray(file.weights)) fail('This is not an amp model file: it has no "weights".');
  if (file.weights.length > MOST_WEIGHTS) fail('This amp model is too big to load.');
  const weights = new Float32Array(file.weights.length);
  for (let i = 0; i < weights.length; i += 1) {
    const value = file.weights[i];
    if (typeof value !== 'number' || !Number.isFinite(value))
      fail('This amp model file is damaged: one of its weights is not a number.');
    weights[i] = value;
  }
  const meta = file.metadata && typeof file.metadata === 'object' ? file.metadata : {};
  const about = {
    kind: file.architecture,
    version: file.version,
    size: modelSize(file.architecture, file.config),
    sampleRate: Number.isFinite(file.sample_rate) ? file.sample_rate : null,
    weights: weights.length,
    name: typeof meta.name === 'string' ? meta.name.slice(0, 80) : null,
    loudness: Number.isFinite(meta.loudness) ? meta.loudness : null,
  };
  const head = JSON.stringify({ ...file, weights: [] });
  return { head, weights, about };
}

/** `file`: a File or Blob from a drop or a file picker. */
export async function readModelFile(file) {
  if (!file || typeof file.text !== 'function') fail('This is not a file.');
  if (file.size === 0) fail('This file is empty.');
  if (file.size > MOST_BYTES) fail('This file is too big to be an amp model.');
  let text;
  try {
    text = await file.text();
  } catch {
    fail('This file could not be read.');
  }
  return readModelText(text);
}

/** The model files among what was dropped: by name, since browsers give them no type. */
export const modelFilesIn = (files) =>
  Array.from(files || []).filter((file) => /\.nam$/i.test(file.name || ''));

const FACT = { rate: 0, anyRate: 1, warm: 2, weights: 3, hasLoudness: 4, loudness: 5 };

function textAt(x, at) {
  const bytes = new Uint8Array(x.memory.buffer);
  let end = at;
  while (bytes[end]) end += 1;
  return new TextDecoder().decode(bytes.slice(at, end));
}

/** The model into the module's memory; `run(headAt, length, weightsAt, count)`; then freed. */
function withModel(x, { head, weights }, run) {
  const text = new TextEncoder().encode(head);
  const headAt = x.malloc(text.length + 1);
  const weightsAt = x.malloc(Math.max(4, weights.length * 4));
  if (!headAt || !weightsAt) {
    for (const at of [headAt, weightsAt]) if (at) x.free(at);
    fail('This amp model is too big to load.');
  }
  try {
    new Uint8Array(x.memory.buffer).set(text, headAt);
    new Float32Array(x.memory.buffer, weightsAt, weights.length).set(weights);
    return run(headAt, text.length, weightsAt, weights.length);
  } finally {
    x.free(headAt);
    x.free(weightsAt);
  }
}

/**
 * How long this model takes to build without its warm-up, in milliseconds: the quickest of
 * `times` builds in `x` (not the audio thread's copy). The audio side builds a model between
 * two blocks only when this is a small part of one block (modelStore.js, quickEnough).
 */
export function buildTime(x, model, sampleRate, times = 5, clock = () => performance.now()) {
  return withModel(x, model, (headAt, length, weightsAt, count) => {
    let best = Infinity;
    for (let i = 0; i < times; i += 1) {
      const from = clock();
      const made = x.sat_model_build(headAt, length, weightsAt, count, sampleRate, 0, 0, 0);
      best = Math.min(best, clock() - from);
      if (!made) fail('This amp model could not be loaded.');
      x.sat_model_free(made);
    }
    return best;
  });
}

/**
 * Builds the model once in `x` (the effects module's exports, from instantiateFx in
 * ../fx/fxModule.js; not the audio thread's copy), then frees it. Returns what the network
 * says of itself: { modelRate, anyRate, suitsRate, warmSamples, warmMs, weights, loudness }.
 * Throws a ModelFileError with the module's own sentence when it cannot be played.
 */
export function checkModel(x, { head, weights }, sampleRate) {
  if (typeof x.sat_model_build !== 'function') fail('Amp models are not part of this build.');
  const text = new TextEncoder().encode(head);
  const room = 320;
  const headAt = x.malloc(text.length + 1);
  const weightsAt = x.malloc(Math.max(4, weights.length * 4));
  const messageAt = x.malloc(room);
  if (!headAt || !weightsAt || !messageAt) {
    for (const at of [headAt, weightsAt, messageAt]) if (at) x.free(at);
    fail('This amp model is too big to load.');
  }
  let model = 0;
  try {
    new Uint8Array(x.memory.buffer).set(text, headAt);
    new Float32Array(x.memory.buffer, weightsAt, weights.length).set(weights);
    try {
      model = x.sat_model_build(
        headAt,
        text.length,
        weightsAt,
        weights.length,
        sampleRate,
        1,
        messageAt,
        room
      );
    } catch {
      // The module stopped (a trap): whatever the file asked for, it cannot be played.
      fail('This amp model could not be loaded.');
    }
    if (!model) fail(textAt(x, messageAt) || 'This amp model could not be loaded.');
    const fact = (which) => x.sat_model_info(model, FACT[which]);
    const modelRate = fact('rate');
    const anyRate = fact('anyRate') > 0;
    const warmSamples = fact('warm');
    return {
      modelRate: modelRate > 0 ? modelRate : null,
      anyRate,
      suitsRate: anyRate || !(modelRate > 0) || Math.abs(modelRate - sampleRate) < 0.5,
      warmSamples,
      warmMs: Math.round((10000 * warmSamples) / sampleRate) / 10,
      weights: fact('weights'),
      loudness: fact('hasLoudness') > 0 ? fact('loudness') : null,
    };
  } finally {
    if (model) x.sat_model_free(model);
    x.free(headAt);
    x.free(weightsAt);
    x.free(messageAt);
  }
}
