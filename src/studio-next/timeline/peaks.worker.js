// Builds waveform peaks away from the page's thread.
import { buildPeaks } from './peaks.js';
import { readSource } from './sources.js';

self.onmessage = ({ data }) => {
  const { key, source } = data;
  try {
    const peaks = buildPeaks(source.length, (start, into) => readSource(source, start, into));
    self.postMessage(
      { key, peaks },
      peaks.levels.map((level) => level.buffer)
    );
  } catch (error) {
    self.postMessage({ key, error: String(error?.message ?? error) });
  }
};
