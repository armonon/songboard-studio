// The call for the screens:
//
//   const found = await analyzeSong(audioBuffer);
//   // { bpm, secondBpm, firstBeat, downbeat, beatsPerBar, key, keyConfidence, seconds, beats }
//
// Times are seconds from the start of the audio. `bpm` and `key` are null when none was
// found; `secondBpm` is the other likely reading (double, half, 3:2), to offer beside it.
// The work is done in a Worker, started for the call and ended with it.
//
// The analysis was fitted on 44.1 kHz audio: decode the file there for the closest answer,
// with new OfflineAudioContext(2, 1, 44100).decodeAudioData(bytes).
export function analyzeSong(
  buffer,
  {
    drums,
    transferChannels = false,
    makeWorker = () =>
      new Worker(new URL('./analysis.worker.js', import.meta.url), { type: 'module' }),
  } = {}
) {
  // Live can surrender its temporary mono mix. Always retain the editable stems.
  const channels = Array.from({ length: Math.min(2, buffer.numberOfChannels) }, (_, c) =>
    transferChannels ? buffer.getChannelData(c) : buffer.getChannelData(c).slice()
  );
  return new Promise((resolve, reject) => {
    const worker = makeWorker();
    const done = (fn, value) => {
      worker.terminate();
      fn(value);
    };
    worker.onmessage = ({ data }) =>
      data.error ? done(reject, new Error(data.error)) : done(resolve, data.result);
    worker.onerror = (event) => done(reject, new Error(event.message || 'The analysis stopped.'));
    const percussion = drums?.map((channel) => channel.slice());
    worker.postMessage(
      {
        id: 1,
        channels,
        sampleRate: buffer.sampleRate,
        ...(percussion ? { drums: percussion } : {}),
      },
      channels.concat(percussion || []).map((data) => data.buffer)
    );
  });
}
