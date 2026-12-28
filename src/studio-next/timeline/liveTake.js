// A take while it is being recorded: samples arrive in pieces and the loudest
// one in each bucket is kept, so the block can be drawn as it grows. A recorder
// (or the bench's generated signal) calls `push`; the timeline only reads.
//
//   recording={{ trackId, start: beats, take }}   on <Timeline>

export const LIVE_BUCKET = 256;

export const createLiveTake = (sampleRate) => {
  let peaks = new Float32Array(1024);
  let length = 0;
  return {
    sampleRate,
    get length() {
      return length;
    },
    get seconds() {
      return length / sampleRate;
    },
    push(samples) {
      const needed = Math.ceil((length + samples.length) / LIVE_BUCKET);
      if (needed > peaks.length) {
        const grown = new Float32Array(Math.max(needed, peaks.length * 2));
        grown.set(peaks);
        peaks = grown;
      }
      for (let i = 0; i < samples.length; i += 1) {
        const at = Math.floor((length + i) / LIVE_BUCKET);
        const v = Math.abs(samples[i]);
        if (v > peaks[at]) peaks[at] = v;
      }
      length += samples.length;
    },
    // The loudest sample between two positions; 0 where nothing has arrived.
    peak(from, to) {
      const first = Math.max(0, Math.floor(from / LIVE_BUCKET));
      const last = Math.min(Math.ceil(length / LIVE_BUCKET), Math.ceil(to / LIVE_BUCKET));
      let top = 0;
      for (let i = first; i < last; i += 1) if (peaks[i] > top) top = peaks[i];
      return top;
    },
  };
};
