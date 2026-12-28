// One song in, its analysis out. The module is fetched once for the life of the Worker.
import { createAnalyzer } from './analysisCore.js';

let ready = null;

self.onmessage = async ({ data: { id, channels, sampleRate } }) => {
  try {
    ready ||= fetch(new URL('./sattari-analysis.wasm', import.meta.url))
      .then((response) => response.arrayBuffer())
      .then(createAnalyzer);
    const analyze = await ready;
    self.postMessage({ id, result: analyze(channels, sampleRate) });
  } catch (error) {
    self.postMessage({ id, error: error.message });
  }
};
