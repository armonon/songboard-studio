// Waveform peaks: the lowest and highest sample in each bucket, at several
// bucket sizes, so any zoom reads only a few values per column drawn. Kept as
// signed bytes (a waveform on screen is a few dozen pixels tall), which makes an
// hour of audio about 1.8 MB.

export const BUCKETS = [256, 1024, 4096, 16384, 65536];
export const CHUNK = 65536;

const toByte = (v) => Math.max(-127, Math.min(127, Math.round(v * 127)));

// read(start, into) fills `into` from sample `start` and returns how many it gave.
export const buildPeaks = (length, read, onProgress) => {
  const base = BUCKETS[0];
  const count = Math.ceil(length / base);
  const first = new Int8Array(count * 2);
  const chunk = new Float32Array(CHUNK);
  let done = 0;
  while (done < length) {
    const got = read(done, chunk.subarray(0, Math.min(CHUNK, length - done)));
    if (!(got > 0)) break;
    for (let from = 0; from < got; from += base) {
      const to = Math.min(got, from + base);
      let low = 0;
      let high = 0;
      for (let i = from; i < to; i += 1) {
        const v = chunk[i];
        if (v < low) low = v;
        else if (v > high) high = v;
      }
      const at = ((done + from) / base) * 2;
      first[at] = toByte(low);
      first[at + 1] = toByte(high);
    }
    done += got;
    onProgress?.(done / length);
  }
  const levels = [first];
  for (let level = 1; level < BUCKETS.length; level += 1) {
    const under = levels[level - 1];
    const ratio = BUCKETS[level] / BUCKETS[level - 1];
    const size = Math.ceil(under.length / 2 / ratio);
    const here = new Int8Array(size * 2);
    for (let i = 0; i < size; i += 1) {
      let low = 127;
      let high = -127;
      const end = Math.min(under.length / 2, (i + 1) * ratio);
      for (let j = i * ratio; j < end; j += 1) {
        if (under[j * 2] < low) low = under[j * 2];
        if (under[j * 2 + 1] > high) high = under[j * 2 + 1];
      }
      here[i * 2] = low;
      here[i * 2 + 1] = high;
    }
    levels.push(here);
  }
  return { length, levels };
};

export const peakBytes = (peaks) => peaks.levels.reduce((sum, level) => sum + level.byteLength, 0);

// The loudest sample (0 to 1) between two sample positions, from the coarsest
// level whose buckets are no wider than the stretch. null: the stretch is finer
// than the base bucket, and only the samples themselves can say.
export const peakBetween = (peaks, from, to) => {
  const span = to - from;
  if (span < BUCKETS[0]) return null;
  let level = 0;
  while (level + 1 < BUCKETS.length && BUCKETS[level + 1] <= span) level += 1;
  const data = peaks.levels[level];
  const size = BUCKETS[level];
  const first = Math.max(0, Math.floor(from / size));
  const last = Math.min(data.length / 2, Math.ceil(to / size));
  let top = 0;
  for (let i = first; i < last; i += 1) {
    const low = -data[i * 2];
    const high = data[i * 2 + 1];
    if (low > top) top = low;
    if (high > top) top = high;
  }
  return top / 127;
};
