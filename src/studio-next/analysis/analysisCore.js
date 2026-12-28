// The WebAssembly side of the song analysis (wasm/analysis), for the Worker and for tests.
// It takes a whole song at once and takes a second or more: never on the audio thread, and
// not on the page's own thread either.
const HEADER = 11; // wasm/analysis/include/sattari_analysis.h
const NOTES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];

export async function createAnalyzer(bytes) {
  const { instance } = await WebAssembly.instantiate(bytes, {
    // What a standalone module may ask of its host; none of it does anything here.
    env: { emscripten_notify_memory_growth: () => {} },
    wasi_snapshot_preview1: {
      proc_exit: () => {},
      fd_close: () => 0,
      fd_write: () => 0,
      fd_seek: () => 0,
    },
  });
  const x = instance.exports;
  x._initialize?.();
  if (x.sat_analysis_abi() !== 1) throw new Error('This analysis module is from another version.');

  /** `channels`: one Float32Array for each channel, all of one length. */
  return function analyze(channels, sampleRate) {
    const frames = channels[0].length;
    const capacity = HEADER + Math.ceil((frames / sampleRate) * 5) + 16; // 300 BPM at most
    const audio = x.malloc(4 * frames * channels.length);
    const out = x.malloc(8 * capacity);
    try {
      if (!audio || !out) throw new Error('There is not enough memory to read this song.');
      channels.forEach((data, c) =>
        new Float32Array(x.memory.buffer, audio + 4 * frames * c, frames).set(data)
      );
      const total = x.sat_analysis_run(audio, channels.length, frames, sampleRate, out, capacity);
      // The memory may have grown during the run, so it is looked at again here.
      const v = new Float64Array(x.memory.buffer, out, Math.min(total, capacity));
      return total ? result(v) : null;
    } finally {
      x.free(audio);
      x.free(out);
    }
  };
}

function result(v) {
  const [bpm, second, firstBeat, downbeat, beatsPerBar, pitch, minor, confidence, seconds] = v;
  return {
    bpm: bpm || null,
    secondBpm: second || null,
    firstBeat,
    downbeat,
    beatsPerBar,
    key: pitch < 0 ? null : `${NOTES[pitch]} ${minor ? 'minor' : 'major'}`,
    keyConfidence: confidence,
    seconds,
    beats: Array.from(v.subarray(HEADER)),
  };
}
