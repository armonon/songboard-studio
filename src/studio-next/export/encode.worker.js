// FLAC and MP3 off the page's thread: one file at a time, so that the page can read an MP3
// back before the next is made; then the ZIP.
import { fromWav } from './encode.js';
import { zipFiles } from './exportSong.js';

let lame = null;

const jobs = {
  async convert({ wav, format, options }) {
    if (format === 'mp3') lame ??= await import('./vendor/lamejs/lamejs.js');
    return fromWav(wav, format, { ...options, lame });
  },
  zip({ files }) {
    return zipFiles(files);
  },
};

self.onmessage = async ({ data: { id, job, args } }) => {
  try {
    const result = await jobs[job](args);
    self.postMessage({ id, result }, [result.buffer]);
  } catch (error) {
    self.postMessage({ id, error: String(error?.message || error) });
  }
};
