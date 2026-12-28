// Cabinet: the speaker and its box, from an impulse this file generates (chat C2). No recorded
// impulse response is used and none is shipped.
//
// Each cabinet is a list of filter sections written down here: a speaker's low resonance, a
// little box colour, a peak where a guitar speaker is loudest, a dip where its cone breaks up,
// a steep fall above that, and one early reflection. When the module is prepared, the sections
// above 300 Hz and the reflection are rendered into an impulse of about 10.7 ms (512 samples at
// 48 kHz) and played by convolution; the two or three sections below 300 Hz ring for longer
// than that and run as filters beside it. Together they are the cabinet.
//
// One channel, like the amp: the sides are averaged on the way in. Latency: 0 (the impulse
// starts on its first sample).
#pragma once

#include "fx_common.h"

namespace satfx
{

namespace cabdef
{
enum { kType, kMic, kLowCut, kHighCut, kOut, kCount };

inline const Param params[] = {
    { "type", "Cabinet", "", 0, 3, 0, kChoice, "Small open|Two speakers|Big closed|Bass" },
    { "mic", "Microphone", "", 0, 1, 0.35f },        // 0 at the middle of the cone (bright), 1 at its edge (dark)
    { "lowCut", "Low cut", "Hz", 20, 300, 20, kFloat, nullptr, true },
    { "highCut", "High cut", "Hz", 2000, 16000, 16000, kFloat, nullptr, true },
    { "output", "Output", "dB", -24, 12, 0 },
};
static_assert (sizeof (params) / sizeof (params[0]) == kCount);

inline const Preset presets[] = {
    { "Small open", "type=0,mic=0.35" },
    { "Two speakers", "type=1,mic=0.4" },
    { "Big closed", "type=2,mic=0.3" },
    { "Bass", "type=3,mic=0.5" },
};

constexpr int kCabs = 4, kMaxSections = 8, kMaxTaps = 4096;

enum Kind { kEnd = 0, kHigh, kLow, kBell };
struct Section { Kind kind; double hz, q, db; };
struct Cab
{
    Section sections[kMaxSections];
    double echoMs, echoGain;         // the one early reflection
};

inline const Cab cabs[kCabs] = {
    { { { kHigh, 95, 0.9, 0 }, { kBell, 130, 1.0, 2 }, { kBell, 450, 1.0, -2 }, { kBell, 2400, 1.4, 5 },
        { kBell, 3800, 3.0, -6 }, { kLow, 5200, 0.9, 0 }, { kLow, 6500, 0.7, 0 } }, 0.55, -0.25 },
    { { { kHigh, 85, 1.0, 0 }, { kBell, 110, 1.0, 3 }, { kBell, 500, 0.9, -3 }, { kBell, 2000, 1.2, 4 },
        { kBell, 3300, 3.5, -5 }, { kBell, 4300, 3.0, 2 }, { kLow, 5000, 1.0, 0 }, { kLow, 6000, 0.7, 0 } }, 0.80, 0.20 },
    { { { kHigh, 75, 1.2, 0 }, { kBell, 120, 1.2, 4 }, { kBell, 400, 0.8, -4 }, { kBell, 2700, 1.5, 6 },
        { kBell, 4200, 4.0, -8 }, { kLow, 4600, 1.1, 0 }, { kLow, 5600, 0.8, 0 } }, 1.10, -0.20 },
    { { { kHigh, 42, 1.0, 0 }, { kBell, 70, 1.0, 3 }, { kBell, 250, 0.8, -2 }, { kBell, 1200, 1.0, 2 },
        { kLow, 3200, 0.8, 0 }, { kLow, 4500, 0.7, 0 } }, 0.0, 0.0 },
};

constexpr double kSplitHz = 300.0;   // sections below this run as filters, the rest go into the impulse

inline void coeffs (SvfCoeffs& c, const Section& s, double sr) noexcept
{
    if (s.kind == kHigh) c.highpass (sr, s.hz, s.q);
    else if (s.kind == kLow) c.lowpass (sr, s.hz, s.q);
    else c.bell (sr, s.hz, s.q, s.db);
}
}

class Cabinet : public FxBase<Cabinet>
{
public:
    explicit Cabinet (const TypeInfo& i) : FxBase (i) {}

    int taps() const noexcept { return numTaps; }
    const float* impulse (int cab) const noexcept { return table[(size_t) cab].data(); }

    void onPrepare() override
    {
        using namespace cabdef;
        numTaps = std::max (64, std::min (kMaxTaps, (int) std::lround (sr * 512.0 / 48000.0)));
        numTaps = (numTaps + 7) & ~7;
        history.assign ((size_t) (2 * numTaps), 0.0f);
        fade = 1.0f / (float) std::max (1.0, sr * kSmoothSeconds);
        for (int c = 0; c < kCabs; ++c)
        {
            // The impulse: a click through the sections above the split, in double.
            std::vector<double> h ((size_t) numTaps, 0.0);
            h[0] = 1.0;
            const int late = (int) std::lround (cabs[c].echoMs * 0.001 * sr);
            if (late > 0 && late < numTaps) h[(size_t) late] = cabs[c].echoGain;
            int low = 0;
            for (const Section& s : cabs[c].sections)
            {
                if (s.kind == kEnd) break;
                SvfCoeffs k;
                coeffs (k, s, sr);
                if (s.hz < kSplitHz) { if (low < kMaxLow) lowC[c][low++] = k; continue; }
                Svf f;
                for (double& x : h) x = f.run (k, x);
            }
            lowCount[c] = low;
            // The last quarter fades out, so the cut end is not a step.
            for (int n = numTaps * 3 / 4; n < numTaps; ++n)
            {
                const double t = (double) (n - numTaps * 3 / 4) / (double) (numTaps / 4);
                h[(size_t) n] *= 0.5 + 0.5 * std::cos (kPi * t);
            }
            // The same loudness for every cabinet: the mean power from 100 Hz to 4 kHz, at 25
            // frequencies spaced evenly in pitch, is set to 1.
            double power = 0.0;
            for (int step = 0; step < 25; ++step)
            {
                const double w = 2.0 * kPi * 100.0 * std::pow (40.0, step / 24.0) / sr;
                double re = 0.0, im = 0.0;
                for (int n = 0; n < numTaps; ++n) { re += h[(size_t) n] * std::cos (w * n); im -= h[(size_t) n] * std::sin (w * n); }
                power += (re * re + im * im) / 25.0;
            }
            const double scale = power > 0.0 ? 1.0 / std::sqrt (power) : 1.0;
            table[(size_t) c].resize ((size_t) numTaps);
            for (int n = 0; n < numTaps; ++n) table[(size_t) c][(size_t) n] = (float) (h[(size_t) n] * scale);
        }
    }

    void onReset() noexcept override
    {
        std::fill (history.begin(), history.end(), 0.0f);
        at = 0;
        for (auto& perCab : lowState) for (auto& f : perCab) f.reset();
        tilt.reset(); lowCut.reset(); highCut.reset();
        for (int c = 0; c < cabdef::kCabs; ++c) weight[(size_t) c] = c == choice (cabdef::kType) ? 1.0f : 0.0f;
        fresh = true;
    }

    void update() noexcept
    {
        using namespace cabdef;
        tiltC.highShelf (sr, 2500.0, 0.707, 12.0 * (0.35 - v (kMic)));
        lowCutC.highpass (sr, v (kLowCut), 0.707);
        highCutC.lowpass (sr, v (kHighCut), 0.707);
        out = dbToGain (v (kOut));
    }

    void tick (float& l, float& r) noexcept
    {
        using namespace cabdef;
        const int wanted = choice (kType);
        if (fresh)
        {
            // Whatever was chosen before the first sample is simply there: nothing to fade from.
            fresh = false;
            for (int c = 0; c < kCabs; ++c) weight[(size_t) c] = c == wanted ? 1.0f : 0.0f;
        }
        at = at == 0 ? numTaps - 1 : at - 1;
        history[(size_t) at] = history[(size_t) (at + numTaps)] = 0.5f * (l + r);
        const float* newest = history.data() + at;
        double y = 0.0;
        for (int c = 0; c < kCabs; ++c)
        {
            float& w = weight[(size_t) c];
            const float to = c == wanted ? 1.0f : 0.0f;
            w = w < to ? std::min (to, w + fade) : std::max (to, w - fade);
            if (w <= 0.0f)
            {
                // A cabinet that is not heard keeps no ringing for when it comes back.
                for (int k = 0; k < lowCount[c]; ++k) lowState[(size_t) c][(size_t) k].reset();
                continue;
            }
            const float* h = table[(size_t) c].data();
            float a[8] = {};                                    // eight sums: a fixed order, short chains
            for (int n = 0; n < numTaps; n += 8)
                for (int j = 0; j < 8; ++j) a[j] += h[n + j] * newest[n + j];
            double part = (double) (((a[0] + a[1]) + (a[2] + a[3])) + ((a[4] + a[5]) + (a[6] + a[7])));
            for (int k = 0; k < lowCount[c]; ++k) part = lowState[(size_t) c][(size_t) k].run (lowC[c][k], part);
            y += (double) w * part;
        }
        y = tilt.run (tiltC, y);
        y = highCut.run (highCutC, lowCut.run (lowCutC, y));
        l = r = (float) (y * out);
    }

private:
    static constexpr int kMaxLow = 3;
    std::array<std::vector<float>, cabdef::kCabs> table;
    std::vector<float> history;
    SvfCoeffs lowC[cabdef::kCabs][kMaxLow];
    std::array<std::array<Svf, kMaxLow>, cabdef::kCabs> lowState;
    int lowCount[cabdef::kCabs] {};
    std::array<float, cabdef::kCabs> weight {};
    Svf tilt, lowCut, highCut;
    SvfCoeffs tiltC, lowCutC, highCutC;
    double out = 1.0;
    float fade = 0.001f;
    int numTaps = 512, at = 0;
    bool fresh = true;
};

} // namespace satfx
