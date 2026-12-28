// The desktop's analysis behind the port's C call, for comparing them. Built only where the
// desktop source is at hand; see build-native.sh.
#include "TrackAnalysis.h"
#include "sattari_analysis.h"

int sat_analysis_run (const float* data, int channels, int frames, double rate, double* out, int capacity)
{
    const juce::AudioBuffer<float> audio { data, channels, frames };
    const auto r = TrackAnalyzer::analyze (audio, rate);
    const int total = SAT_AN_HEADER + (int) r.beatGridSamples.size();
    if (capacity < SAT_AN_HEADER) return 0;
    for (int i = 0; i < SAT_AN_HEADER; ++i) out[i] = 0.0;
    out[SAT_AN_BPM] = r.detectedBpm;
    out[SAT_AN_FIRST_BEAT] = r.beatGridSamples.empty() ? 0.0 : r.beatGridSamples.front() / rate;
    out[SAT_AN_DOWNBEAT] = r.downbeatSample / rate;
    out[SAT_AN_BEATS_PER_BAR] = r.beatsPerBar;
    out[SAT_AN_KEY] = r.keyPitchClass;
    out[SAT_AN_MINOR] = r.keyIsMinor ? 1.0 : 0.0;
    out[SAT_AN_KEY_CONFIDENCE] = r.keyConfidence;
    out[SAT_AN_SECONDS] = r.durationSeconds;
    out[SAT_AN_BEATS] = (double) r.beatGridSamples.size();
    for (int i = SAT_AN_HEADER; i < total && i < capacity; ++i)
        out[i] = r.beatGridSamples[(size_t) (i - SAT_AN_HEADER)] / rate;
    return total;
}
