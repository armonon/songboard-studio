// One song in, its key out, by Sattari V2 (src/utils/sattariAutoKey.js). It runs beside the
// tempo analysis, not inside it, so that neither waits for the other.
import { analyzeStemKey } from './songKeyCore.js';

self.onmessage = ({ data: { samples, sampleRate } }) => {
  try {
    self.postMessage({ result: analyzeStemKey(samples, sampleRate) });
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
