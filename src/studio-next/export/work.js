// The page's side of work.worker.js. `stop()` throws the worker and its jobs away (Cancel);
// the next job starts a fresh one.
import { fetchEngineBytes } from '../engine/engineHost.js';
import { fetchFxBytes } from '../fx/fxHost.js';
import { fetchModelsBytes } from '../guitar/modelModule.js';
import { modelsHere, sessionModelIds } from '../guitar/modelPlay.js';
import { modelBank } from '../guitar/modelStore.js';
import { keepUnderZero } from './peaks.js';

export function createWork(sampleRate, sounds, { bank = modelBank } = {}) {
  let worker = null;
  let ready = null;
  let large = false; // the worker has the effects file with the amp-model code
  let next = 0;
  const waiting = new Map();

  const send = (job, args, onProgress) =>
    new Promise((resolve, reject) => {
      next += 1;
      waiting.set(next, { resolve, reject, onProgress });
      worker.postMessage({ id: next, job, args });
    });

  const open = (withModels) => {
    large = withModels;
    worker = new Worker(new URL('./work.worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }) => {
      const job = waiting.get(data.id);
      if (!job) return;
      if (data.progress !== undefined) {
        job.onProgress?.(data.progress);
        return;
      }
      waiting.delete(data.id);
      if (data.error) job.reject(new Error(data.error));
      else job.resolve(data.result);
    };
    const fx = withModels ? fetchModelsBytes() : fetchFxBytes();
    ready = Promise.all([fx, fetchEngineBytes().catch(() => null)]).then(([bytes, engineBytes]) =>
      send('start', { bytes, engineBytes, sampleRate, sounds })
    );
  };

  let encoder = null;

  const openEncoder = () => {
    const thread = new Worker(new URL('./encode.worker.js', import.meta.url), { type: 'module' });
    const asked = new Map();
    let count = 0;
    thread.onmessage = ({ data }) => {
      const job = asked.get(data.id);
      asked.delete(data.id);
      if (data.error) job?.reject(new Error(data.error));
      else job?.resolve(data.result);
    };
    thread.onerror = (event) => {
      const error = new Error(event.message || 'The file could not be encoded.');
      asked.forEach((job) => job.reject(error));
      asked.clear();
    };
    const ask = (job, args) =>
      new Promise((resolve, reject) => {
        count += 1;
        asked.set(count, { resolve, reject });
        thread.postMessage({ id: count, job, args });
      });
    return { ask, terminate: () => thread.terminate() };
  };

  /** What a finished MP3 reads: MP3 moves the peaks, so the file itself is decoded. */
  const meterFile = async (bytes) => {
    const player = new OfflineAudioContext(2, 1, sampleRate);
    const sound = await player.decodeAudioData(bytes.slice().buffer);
    return send('meter', { l: sound.getChannelData(0), r: sound.getChannelData(1) });
  };

  /**
   * An unpacked export, as FLAC or MP3: { name, bytes, report, turnedDown }. An MP3 over
   * 0 dBTP is turned down and made again; `turnedDown` lists those, { name, db }.
   */
  const encode = async (made, format, options, onProgress) => {
    encoder = openEncoder();
    try {
      const files = {};
      const turnedDown = [];
      let report = made.report;
      const names = Object.keys(made.files);
      for (const [i, name] of names.entries()) {
        const wav = made.files[name];
        if (!name.endsWith('.wav')) {
          files[name] = wav; // the project file keeps its own WAVs
          continue;
        }
        const as = name.replace(/wav$/, format);
        const make = (gainDb) =>
          encoder.ask('convert', { wav, format, options: { ...options, gainDb } });
        if (format === 'mp3') {
          const { bytes, read, turnedDownDb } = await keepUnderZero(make, meterFile);
          files[as] = bytes;
          if (turnedDownDb > 0) turnedDown.push({ name: as, db: turnedDownDb });
          report = { ...report, lufs: read.lufs, truePeakDb: read.truePeakDb };
        } else files[as] = await make(0);
        onProgress((i + 1) / names.length);
      }
      // A ZIP holds several files: no one peak is claimed for it.
      if (made.zip && format === 'mp3') report = { ...made.report, truePeakDb: null };
      const name = made.zip ? made.name : made.name.replace(/wav$/, format);
      const bytes = made.zip ? await encoder.ask('zip', { files }) : files[name];
      return { name, bytes, report, turnedDown };
    } finally {
      encoder?.terminate();
      encoder = null;
    }
  };

  const stop = () => {
    encoder?.terminate();
    encoder = null;
    worker?.terminate();
    worker = null;
    waiting.clear(); // a stopped job never answers
  };

  return {
    run: async (wanted, given, onProgress) => {
      const job = wanted;
      let args = given;
      // The amp models the session names, so the worker plays what Mix plays. The first one
      // starts the worker again from the larger effects file, once it has nothing in hand.
      const ids = sessionModelIds(args?.session);
      const models = ids.length ? await modelsHere(ids, bank(), sampleRate) : {};
      const some = Object.keys(models).length > 0;
      if (some) args = { ...args, models };
      if (worker && some && !large) {
        await ready;
        while (waiting.size) await new Promise((resolve) => setTimeout(resolve, 20));
        stop();
      }
      if (!worker) open(some || large);
      await ready;
      const format = job === 'export' ? args.options.format : null;
      if (!format || format === 'wav') return send(job, args, onProgress);
      // Render as 32-bit float, so nothing is rounded twice, then encode. The last tenth of
      // the progress is the encoding.
      const { bits, kbps } = args.options;
      const options = { ...args.options, bits: 32, unpacked: true };
      const made = await send(job, { ...args, options }, (part) => onProgress?.(part * 0.9));
      const out = await encode(made, format, { bits, kbps }, (part) =>
        onProgress?.(0.9 + part * 0.1)
      );
      return { ...made, files: null, ...out };
    },
    stop,
  };
}
