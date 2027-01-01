import { analyzeAutoKey, AUTO_KEY_MIN_MARGIN } from '../../utils/sattariAutoKey.js';

/** { key: 'C# minor', other, sure } for a whole song in one channel, or null when unknown. */
export function analyzeStemKey(samples, sampleRate) {
  if (samples.length < 3 * sampleRate) return null;
  const { reviewed } = analyzeAutoKey(samples, samples, sampleRate, null, true);
  if (!reviewed?.key) return null;
  return {
    key: reviewed.key,
    other: reviewed.alternative?.key || null,
    sure: !reviewed.tentative && reviewed.confidence >= AUTO_KEY_MIN_MARGIN,
  };
}
