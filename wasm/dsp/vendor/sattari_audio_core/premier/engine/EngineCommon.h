#pragma once
// Shared parts of the two premier sound engines. Pure C++17, no JUCE.
//
// Curve timing: ratio[i], voicing[i] and period[i] given to process() describe in[i]. Each engine delays
// them with the audio, so a correction lands on the sound it was measured from.
#include "../Contract.h"

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <vector>

namespace sattari::premier::engine
{
constexpr double kPi = 3.14159265358979323846;
constexpr int kMaxChannels = 8;

/// leastDelay is for SpliceShifter only (GrainShifter treats it as lowDelay).
enum class Quality { lowDelay, high, leastDelay };

inline double smoothstep (double x) noexcept
{
    x = x < 0 ? 0 : (x > 1 ? 1 : x);
    return x * x * (3 - 2 * x);
}

/// Kaiser-windowed sinc, tabulated by phase for a few cutoffs (lower cutoffs stop aliasing on upward shifts).
class SincTable
{
public:
    static constexpr int kPhases = 512, kLevels = 7, kMaxTaps = 64;

    void prepare (int numTaps)
    {
        taps = numTaps;
        table.assign ((size_t) (kLevels * (kPhases + 1) * taps), 0.0f);
        const double beta = 8.0, norm = bessel (beta);
        for (int level = 0; level < kLevels; ++level)
        {
            const double cutoff = 1.0 - level / 12.0;
            for (int phase = 0; phase <= kPhases; ++phase)
            {
                const double frac = (double) phase / kPhases;
                float* h = row (level, phase);
                double sum = 0;
                for (int k = 0; k < taps; ++k)
                {
                    const double x = (k - taps / 2 + 1) - frac;
                    const double u = x / (taps / 2);
                    const double window = std::abs (u) < 1 ? bessel (beta * std::sqrt (1 - u * u)) / norm : 0;
                    const double arg = kPi * cutoff * x;
                    const double v = cutoff * (std::abs (arg) < 1e-12 ? 1.0 : std::sin (arg) / arg) * window;
                    h[k] = (float) v;
                    sum += v;
                }
                for (int k = 0; k < taps; ++k) h[k] = (float) (h[k] / sum);
            }
        }
    }

    int numTaps() const noexcept { return taps; }
    float* row (int level, int phase) noexcept { return table.data() + (size_t) ((level * (kPhases + 1) + phase) * taps); }
    const float* row (int level, int phase) const noexcept { return table.data() + (size_t) ((level * (kPhases + 1) + phase) * taps); }

private:
    static double bessel (double x) noexcept
    {
        double sum = 1, term = 1;
        for (int i = 1; i < 40; ++i) { term *= (x / (2 * i)) * (x / (2 * i)); sum += term; }
        return sum;
    }
    int taps = 32;
    std::vector<float> table;
};

/// Dot product in eight independent lanes, which compilers turn into SIMD. length is a multiple of 8.
inline float dot (const float* x, const float* y, int length) noexcept
{
    float lane[8] = {};
    for (int k = 0; k < length; k += 8)
        for (int j = 0; j < 8; ++j)
            lane[j] += x[k + j] * y[k + j];
    return ((lane[0] + lane[4]) + (lane[1] + lane[5])) + ((lane[2] + lane[6]) + (lane[3] + lane[7]));
}

/// The interpolation filter for one fractional position, built once and applied to every signal read there.
struct Kernel
{
    int64_t start = 0;
    bool whole = true;   // exactly on a sample at full band: no filtering at all
    float h[SincTable::kMaxTaps] = {};
};

/// A signal ring addressed by absolute sample number. Stored twice so any run of samples is contiguous.
struct Ring
{
    std::vector<float> data;
    int64_t mask = 0;
    void prepare (int size) { data.assign ((size_t) size * 2, 0.0f); mask = size - 1; }
    void clear() noexcept { std::fill (data.begin(), data.end(), 0.0f); }
    void set (int64_t i, float v) noexcept { const auto j = (size_t) (i & mask); data[j] = v; data[j + (size_t) mask + 1] = v; }
    float at (int64_t i) const noexcept { return data[(size_t) (i & mask)]; }
    const float* from (int64_t i) const noexcept { return data.data() + (size_t) (i & mask); }
};

/// Input history, curve history, interpolation and the correlation search. Channels share every decision.
class History
{
public:
    void prepare (double sampleRate, int numChannels, double maxPeriodSamples, int latency, int taps)
    {
        sr = sampleRate;
        channels = std::clamp (numChannels, 1, kMaxChannels);
        maxPeriod = longest = maxPeriodSamples;
        int size = 1;
        while (size < latency + (int) (10 * maxPeriod) + (int) (0.1 * sr)) size <<= 1;
        for (int c = 0; c < channels; ++c) audio[c].prepare (size);
        logRatio.prepare (size);
        period.prepare (size);
        voicing.prepare (size);
        energy.prepare (size);
        power_.prepare (size);
        sinc.prepare (taps);
        energyHalf = std::max (4, (int) (0.0005 * sr));
        curveLag = std::max (1, (int) std::lround (0.001 * sr));
        curveStep = 1.0 - std::exp (-1.0 / curveLag);
        step = std::max (1, (int) std::lround (sr / 48000.0));
        reset();
    }

    void reset() noexcept
    {
        for (int c = 0; c < channels; ++c) audio[c].clear();
        logRatio.clear(); period.clear(); voicing.clear(); energy.clear(); power_.clear();
        written = 0;
        smoothed = 0;
        lastPeriod = 0;
        boxSum = 0;
    }

    /// Takes one input frame and its curve values. Anything not finite becomes harmless.
    void push (const float* frame, double ratio, float voiced, double periodSamples) noexcept
    {
        float power = 0;
        for (int c = 0; c < channels; ++c)
        {
            float v = frame[c];
            if (! std::isfinite (v)) v = 0;
            v = std::clamp (v, -64.0f, 64.0f);
            audio[c].set (written, v);
            power += v * v;
        }
        // Box-filtered energy, stored at the centre of the box.
        boxSum += (double) power - (double) power_.at (written - 2 * energyHalf);
        power_.set (written, power);
        energy.set (written - energyHalf, (float) std::max (0.0, boxSum));

        if (! (ratio > 0) || ! std::isfinite (ratio)) ratio = 1;
        ratio = std::clamp (ratio, 0.5, 2.0);
        double v = std::isfinite (voiced) ? std::clamp ((double) voiced, 0.0, 1.0) : 0.0;
        double p = std::isfinite (periodSamples) && periodSamples >= 2 ? periodSamples : 0;
        const bool tooLow = p > longest * 1.08;     // a voice below this setting's range is left alone
        if (p > 0 && ! tooLow) lastPeriod = std::min (p, longest);
        const double target = tooLow ? 0.0 : std::log (ratio) * smoothstep ((v - 0.2) / 0.6);
        smoothed += curveStep * (target - smoothed);
        if (std::abs (target - smoothed) < 1e-7 || written == 0) smoothed = target;
        logRatio.set (written, (float) smoothed);
        period.set (written, (float) lastPeriod);
        voicing.set (written, (float) v);
        ++written;
    }

    /// Smoothed log ratio for input time t, read a little ahead to cancel the smoother's lag.
    double logRatioAt (int64_t t) const noexcept
    {
        const int64_t i = std::min (t + curveLag, written - 1);
        return i < 0 ? 0.0 : (double) logRatio.at (i);
    }
    double periodAt (int64_t t) const noexcept
    {
        const int64_t i = std::min (t, written - 1);
        return i < 0 ? 0.0 : (double) period.at (i);
    }
    float voicingAt (int64_t t) const noexcept
    {
        const int64_t i = std::min (t, written - 1);
        return i < 0 ? 0.0f : voicing.at (i);
    }

    void makeKernel (double pos, double cutoffLevel, Kernel& out) const noexcept
    {
        double whole = std::floor (pos);
        double frac = pos - whole;
        if (frac > 1 - 1e-7) { whole += 1; frac = 0; }
        const auto i = (int64_t) whole;
        out.whole = frac < 1e-7 && cutoffLevel <= 0;
        if (out.whole) { out.start = i; return; }
        const int taps = sinc.numTaps();
        out.start = i - taps / 2 + 1;
        const int level = std::min ((int) cutoffLevel, SincTable::kLevels - 2);
        const float blend = (float) std::min (1.0, cutoffLevel - level);
        const double scaled = frac * SincTable::kPhases;
        const int phase = (int) scaled;
        const float t = (float) (scaled - phase);
        const float* a = sinc.row (level, phase);
        const float* b = a + taps;
        for (int k = 0; k < taps; ++k) out.h[k] = a[k] + t * (b[k] - a[k]);
        if (blend > 0)
        {
            const float* c = sinc.row (level + 1, phase);
            const float* d = c + taps;
            for (int k = 0; k < taps; ++k) out.h[k] += blend * (c[k] + t * (d[k] - c[k]) - out.h[k]);
        }
    }

    double apply (const Ring& ring, const Kernel& k) const noexcept
    {
        return k.whole ? ring.at (k.start) : dot (ring.from (k.start), k.h, sinc.numTaps());
    }

    /// The sample at a fractional position. A whole position at full band is the untouched input.
    double read (const Ring& ring, double pos, double cutoffLevel = 0) const noexcept
    {
        Kernel k;
        makeKernel (pos, cutoffLevel, k);
        return apply (ring, k);
    }

    /// Table level for a playback speed. Under +26 cents anything that could fold back is above 23 kHz.
    static double cutoffFor (double ratio) noexcept
    {
        return ratio <= 1.015 ? 0.0 : std::min (6.0, 12.0 * (1.0 - 1.015 / ratio));
    }

    /// Normalised correlation between [a, a+length) and [a+lag, a+lag+length), all channels together.
    double correlate (int64_t a, int length, double lag, int stride) const noexcept
    {
        double xy = 0, xx = 0, yy = 0;
        const double whole = std::floor (lag);
        const double frac = lag - whole;
        for (int c = 0; c < channels; ++c)
        {
            const float* x = audio[c].from (a);
            if (frac < 1e-7)
                accumulate (x, audio[c].from (a + (int64_t) whole), length, stride, xy, xx, yy);
            else
            {
                // The fraction is the same all along the window, so one filter serves every sample.
                Kernel k;
                makeKernel ((double) a + lag, 0, k);
                const int64_t first = k.start;
                for (int i = 0; i < length; i += stride)
                {
                    k.start = first + i;
                    const double v = x[i], y = apply (audio[c], k);
                    xy += v * y; xx += v * v; yy += y * y;
                }
            }
        }
        return xx > 1e-12 && yy > 1e-12 ? xy / std::sqrt (xx * yy) : 0.0;
    }

    /// The lag in [lo, hi] where the waveform best repeats, to a fraction of a sample.
    double bestLag (int64_t a, int length, double lo, double hi, double preferred, double& score) const noexcept
    {
        const int64_t first = (int64_t) std::floor (lo), last = (int64_t) std::ceil (hi);
        double best = preferred;
        score = -2;
        for (int64_t lag = first; lag <= last; lag += step)
        {
            const double r = correlate (a, length, (double) lag, 2 * step);
            if (r > score) { score = r; best = (double) lag; }
        }
        {
            const double centre = best;
            score = -2;
            for (int k = -step; k <= step; ++k)
            {
                const double r = correlate (a, length, centre + k, 1);
                if (r > score) { score = r; best = centre + k; }
            }
        }
        if (score <= 0) { score = 0; return preferred; }
        // Sub-sample: a parabola through three whole lags (no interpolation needed), then once more on a
        // quarter-sample spacing with real interpolation, which removes the parabola's bias.
        double spacing = 1.0;
        for (int pass = 0; pass < 3; ++pass)
        {
            const int stride = pass == 0 ? 1 : step;
            const double l = correlate (a, length, best - spacing, stride);
            const double m = correlate (a, length, best, stride);
            const double h = correlate (a, length, best + spacing, stride);
            const double curve = l - 2 * m + h;
            if (curve < -1e-12) best += spacing * std::clamp (0.5 * (l - h) / curve, -1.0, 1.0);
            spacing = pass == 0 ? 0.25 : 0.0625;
            score = std::max (m, score);
        }
        return best;
    }

    /// Sums for a correlation over two contiguous runs, four lanes so the compiler can vectorise.
    static void accumulate (const float* x, const float* y, int length, int stride, double& xy, double& xx, double& yy) noexcept
    {
        float sxy[4] = {}, sxx[4] = {}, syy[4] = {};
        int i = 0;
        for (; i + 3 * stride < length; i += 4 * stride)
            for (int k = 0; k < 4; ++k)
            {
                const float u = x[i + k * stride], v = y[i + k * stride];
                sxy[k] += u * v; sxx[k] += u * u; syy[k] += v * v;
            }
        for (; i < length; i += stride) { sxy[0] += x[i] * y[i]; sxx[0] += x[i] * x[i]; syy[0] += y[i] * y[i]; }
        for (int k = 0; k < 4; ++k) { xy += sxy[k]; xx += sxx[k]; yy += syy[k]; }
    }

    double sr = 48000, maxPeriod = 800;
    double longest = 800;       // the longest cycle that is still corrected; maxPeriod unless raised
    int channels = 1, step = 1, curveLag = 48, energyHalf = 24;
    int64_t written = 0;
    Ring audio[kMaxChannels];
    Ring energy;
    SincTable sinc;

private:
    Ring logRatio, period, voicing, power_;
    double smoothed = 0, curveStep = 1, lastPeriod = 0, boxSum = 0;
};

/// Fade gains that keep the loudness steady whatever the two signals' correlation is.
inline void fadeGains (double u, double correlation, double& from, double& to) noexcept
{
    to = 0.5 - 0.5 * std::cos (kPi * std::clamp (u, 0.0, 1.0));
    from = 1 - to;
    const double power = from * from + to * to + 2 * from * to * std::clamp (correlation, 0.0, 1.0);
    const double g = 1.0 / std::sqrt (std::max (0.25, power));
    from *= g;
    to *= g;
}
}
