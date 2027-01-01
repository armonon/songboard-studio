import { drumPhase } from '../live/transients.js';
// One song in, its analysis out. The module is fetched once for the life of the Worker.
import { createAnalyzer } from './analysisCore.js';

let ready = null;

self.onmessage = async ({ data: { id, channels, sampleRate, drums } }) => {
  try {
    ready ||= fetch(new URL('./sattari-analysis.wasm', import.meta.url))
      .then((response) => response.arrayBuffer())
      .then(createAnalyzer);
    const analyze = await ready;
    const result = analyze(channels, sampleRate);
    if (drums && result?.bpm)
      result.downbeat = drumPhase(drums, sampleRate, result.bpm, result.downbeat);
    self.postMessage({ id, result });
  } catch (error) {
    self.postMessage({ id, error: error.message });
  }
};
