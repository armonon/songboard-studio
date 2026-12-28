// Where a block's sound comes from. A source descriptor is plain data, so it can
// go to the peaks worker:
//   { id, sampleRate, length, kind: 'pcm', samples: Float32Array }
//   { id, sampleRate, length, kind: 'generated', seed, quiet: [[from, to]] }
// Generated sources stand in for real audio on the bench and in tests: any
// sample can be made on its own, so an hour costs no memory. It is not music.

const TABLE_SIZE = 65536;
const tables = new Map();

const stream = (seed) => {
  let state = seed >>> 0 || 1;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
};

const tableFor = (seed) => {
  let made = tables.get(seed);
  if (made) return made;
  const next = stream(seed);
  const noise = new Float32Array(TABLE_SIZE);
  for (let i = 0; i < TABLE_SIZE; i += 1)
    noise[i] = (next() * 2 - 1) * 0.3 + Math.sin(i / 17) * 0.7;
  const levels = new Float32Array(1024);
  for (let i = 0; i < 1024; i += 1) levels[i] = 0.25 + next() * 0.75;
  made = { noise, levels };
  if (tables.size > 64) tables.clear();
  tables.set(seed, made);
  return made;
};

// Fills `into` with the source's samples from `start`; returns how many.
export const readSource = (source, start, into) => {
  const from = Math.max(0, Math.floor(start));
  const count = Math.max(0, Math.min(into.length, source.length - from));
  if (source.kind === 'pcm') {
    into.set(source.samples.subarray(from, from + count));
    return count;
  }
  const { noise, levels } = tableFor(source.seed);
  // The loudness changes about ten times a second.
  const step = Math.max(1, Math.round(source.sampleRate * (source.step ?? 0.107)));
  const quiet = (source.quiet ?? []).map(([a, b]) => [a * source.length, b * source.length]);
  let i = 0;
  while (i < count) {
    const at = from + i;
    const slot = Math.floor(at / step);
    let end = Math.min(count, (slot + 1) * step - from);
    let level = levels[slot & 1023];
    for (const [a, b] of quiet) {
      if (at >= a && at < b) {
        level = 0.02;
        end = Math.min(end, Math.ceil(b) - from);
      } else if (at < a) end = Math.min(end, Math.ceil(a) - from);
    }
    for (; i < end; i += 1) into[i] = level * noise[(from + i) & 65535];
  }
  return count;
};

export const secondsOf = (source) => (source ? source.length / source.sampleRate : Infinity);

// What names a source's peaks in the cache: the same sound gets the same key.
export const peaksKey = (source) =>
  source.kind === 'generated'
    ? `g:${source.seed}:${source.length}:${source.step ?? ''}:${JSON.stringify(source.quiet ?? [])}`
    : `p:${source.contentId ?? source.id}:${source.length}`;
