// The slow jobs, off the page's thread: Mix help, loudness, Finish and Export.
import { instantiateFx } from '../fx/fxModule.js';
import { listen } from '../mix/help.js';
import { MissingEffect } from '../mix/engineHas.js';
import { modelData } from '../mix/mixCore.js';
import { renderPlanEngine } from '../mix/engineRender.js';
import { buildPlan } from '../mix/plan.js';
import { measure, renderPlan } from '../mix/render.js';
import { checkSong, exportSong, renderSong, zipFiles } from './exportSong.js';
import { finishTo } from './loudness.js';

let x;
let rate;
let sources;
let engine; // the engine's file, when it could be fetched

/** Runs `job` through the engine, and again through the mix core if the engine cannot. */
async function throughEngine(job) {
  if (engine) {
    try {
      const render = (plan, size) => renderPlanEngine(engine, rate, sources, plan, size);
      return { ...(await job(render)), engine: true };
    } catch (error) {
      // An effect the engine does not have yet is expected, not a fault.
      if (!(error instanceof MissingEffect)) {
        console.warn('The engine could not render; using the mix core.', error);
      }
    }
  }
  return { ...(await job(undefined)), engine: false };
}

const jobs = {
  start({ bytes, engineBytes, sampleRate, sounds }) {
    engine = engineBytes;
    x = instantiateFx(new WebAssembly.Module(bytes));
    rate = sampleRate;
    sources = sounds;
    return {};
  },
  loudness({ session }) {
    return { lufs: measure(x, rate, renderPlan(x, rate, sources, buildPlan(session))).lufs };
  },
  // What a finished file reads once decoded again (MP3 changes the peaks).
  meter({ l, r }) {
    return measure(x, rate, { l, r });
  },
  listen({ session, corrections }) {
    return listen(x, rate, sources, session, corrections);
  },
  finish({ session, target, ending }) {
    return throughEngine(async (render) => {
      const mix = await renderSong(x, rate, sources, session, { ending, render });
      const done = finishTo(x, rate, mix, target);
      // How far the loudest hits are pushed down to fit under the ceiling.
      const pushDb = done.finish
        ? Math.max(0, done.before.truePeakDb + done.finish.gainDb - done.finish.ceilingDb)
        : 0;
      return {
        finish: done.finish,
        now: done.before.lufs,
        after: done.after.lufs,
        truePeakDb: done.after.truePeakDb,
        reached: done.reached,
        pushDb,
        checks: checkSong(mix, rate, session, sources),
        seconds: mix.l.length / rate,
      };
    });
  },
  export({ session, options }, progress) {
    return throughEngine(async (render) => {
      const out = await exportSong(x, rate, sources, session, {
        ...options,
        render,
        onProgress: progress,
      });
      // For FLAC or MP3 the files go on unpacked, to be encoded before they are zipped.
      if (options.unpacked) {
        const files = out.files ?? { [out.name]: out.bytes };
        return { name: out.name, zip: out.zip, files, report: out.report };
      }
      const bytes = out.zip ? await zipFiles(out.files) : out.bytes;
      return { name: out.name, bytes, report: out.report };
    });
  },
};

self.onmessage = async ({ data: { id, job, args } }) => {
  try {
    // Amp models come with the job that needs them; the mix core finds them by id.
    for (const [key, model] of Object.entries(args?.models ?? {})) modelData.set(key, model);
    const result = await jobs[job](args, (part) => self.postMessage({ id, progress: part }));
    self.postMessage({ id, result }, result.bytes ? [result.bytes.buffer] : []);
  } catch (error) {
    self.postMessage({ id, error: String(error?.message || error) });
  }
};
