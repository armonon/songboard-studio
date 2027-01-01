// The key of a whole song, by the newest Sattari key detector. `samples` is one channel; it is
// copied, so the caller keeps it. Null when the song has no clear key or the detector failed:
// a song without a key can still be played.
export function songKey(
  samples,
  sampleRate,
  makeWorker = () => new Worker(new URL('./key.worker.js', import.meta.url), { type: 'module' })
) {
  return new Promise((resolve) => {
    const worker = makeWorker();
    const done = (result) => {
      worker.terminate();
      resolve(result);
    };
    worker.onmessage = ({ data }) => done(data.result ?? null);
    worker.onerror = () => done(null);
    const copy = samples.slice();
    worker.postMessage({ samples: copy, sampleRate }, [copy.buffer]);
  });
}
