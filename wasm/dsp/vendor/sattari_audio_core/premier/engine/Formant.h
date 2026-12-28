#pragma once
// Vowel colour for variable-speed playback: take the vowel's resonances off the input (leaving the
// excitation), resample the excitation, then put the ORIGINAL resonances back. Lattice form, so the
// filters stay stable while their coefficients move. Uses only the singer's own audio.
#include "EngineCommon.h"

namespace sattari::premier::engine
{
class Formant
{
public:
    static constexpr int kMaxOrder = 64, kBlock = 32;

    void prepare (const History& h, int latency, int taps, double maxPeriod)
    {
        order = std::clamp ((int) std::lround (h.sr / 1000.0), 16, kMaxOrder);
        windowLength = (int) (0.040 * h.sr);
        hop = (int) (0.005 * h.sr);
        // Analyse around the sample when the latency leaves room for it.
        delay = std::clamp (latency - (int) (0.8 * maxPeriod) - taps, 0, windowLength / 2);
        fadeIn = 0.005 * h.sr;
        margin = order + taps;
        channels = h.channels;
        window.resize ((size_t) windowLength);
        for (int i = 0; i < windowLength; ++i)
            window[(size_t) i] = (float) (0.54 - 0.46 * std::cos (2 * kPi * i / (windowLength - 1)));
        frame.assign ((size_t) windowLength, 0.0f);
        const int size = (int) h.audio[0].mask + 1;
        for (int c = 0; c < h.channels; ++c) residual[c].prepare (size);
        blocks = size / kBlock;
        coefficients.assign ((size_t) (blocks * kMaxOrder), 0.0f);
        reset();
    }

    void reset() noexcept
    {
        for (auto& r : residual) if (! r.data.empty()) r.clear();
        std::fill (coefficients.begin(), coefficients.end(), 0.0f);
        std::fill (std::begin (previous), std::end (previous), 0.0);
        std::fill (std::begin (latest), std::end (latest), 0.0);
        clearStates();
        running = false;
        validFrom = 0;
    }

    /// Call after every History::push. While `wanted` is false nothing is computed; when it turns true the
    /// excitation is rebuilt from `delay` samples back, ahead of the read point that will need it.
    void push (const History& h, bool wanted) noexcept
    {
        const int64_t newest = h.written - 1;
        const int64_t t = newest - delay;
        if (! wanted || t < 0) { running = false; return; }
        const bool starting = ! running;
        if (starting)
        {
            running = true;
            clearStates();
            analyse (h);
            std::copy (std::begin (latest), std::end (latest), std::begin (previous));
            validFrom = t + margin;
        }
        else if (newest % hop == 0)
        {
            analyse (h);
        }
        if (starting || t % kBlock == 0)
        {
            const double u = std::clamp ((double) ((newest % hop) + 1) / hop, 0.0, 1.0);
            float* k = block (t);
            for (int i = 0; i < order; ++i) k[i] = (float) (previous[i] + u * (latest[i] - previous[i]));
        }
        const float* k = block (t);
        // Whitening lattice, all channels side by side so their serial chains run in parallel.
        double forward[kMaxChannels], carried[kMaxChannels];
        for (int c = 0; c < channels; ++c) forward[c] = carried[c] = h.audio[c].at (t);
        for (int i = 0; i < order; ++i)
        {
            const double ki = k[i];
            for (int c = 0; c < channels; ++c)
            {
                const double delayed = analysis[i][c];
                analysis[i][c] = carried[c];
                carried[c] = delayed + ki * forward[c];
                forward[c] += ki * delayed;
            }
        }
        for (int c = 0; c < channels; ++c) residual[c].set (t, (float) forward[c]);
    }

    bool available (int64_t t) const noexcept { return running && t >= validFrom; }

    /// How far the resynthesis at input time t can be trusted, 0..1.
    double readiness (int64_t t) const noexcept
    {
        return running ? std::clamp ((double) (t - validFrom) / fadeIn, 0.0, 1.0) : 0.0;
    }

    /// Put the resonances of input time t back on one sample of resampled excitation, every channel.
    void restore (double* sample, int64_t t) noexcept
    {
        const float* k = block (std::max<int64_t> (0, t));
        for (int i = order - 1; i >= 0; --i)
        {
            const double ki = k[i];
            for (int c = 0; c < channels; ++c)
            {
                sample[c] -= ki * synthesis[i][c];
                synthesis[i + 1][c] = synthesis[i][c] + ki * sample[c];
            }
        }
        for (int c = 0; c < channels; ++c)
        {
            if (! (std::abs (sample[c]) < 1e6))
            {
                sample[c] = 0;
                for (auto& s : synthesis) s[c] = 0;
            }
            synthesis[0][c] = sample[c];
        }
    }

    Ring residual[kMaxChannels];
    int delay = 0;

private:
    float* block (int64_t t) noexcept { return coefficients.data() + (size_t) (((t / kBlock) % blocks) * kMaxOrder); }

    void clearStates() noexcept
    {
        for (auto& s : analysis) std::fill (std::begin (s), std::end (s), 0.0);
        for (auto& s : synthesis) std::fill (std::begin (s), std::end (s), 0.0);
    }

    void analyse (const History& h) noexcept
    {
        double r[kMaxOrder + 1] = {};
        for (int c = 0; c < channels; ++c)
        {
            const float* x = h.audio[c].from (h.written - windowLength);
            float* f = frame.data();
            for (int i = 0; i < windowLength; ++i) f[i] = x[i] * window[(size_t) i];
            for (int lag = 0; lag <= order; ++lag)
            {
                const int count = windowLength - lag, blocked = count & ~7;
                double sum = dot (f + lag, f, blocked);
                for (int i = blocked; i < count; ++i) sum += f[lag + i] * f[i];
                r[lag] += sum;
            }
        }
        std::copy (std::begin (latest), std::end (latest), std::begin (previous));
        std::fill (std::begin (latest), std::end (latest), 0.0);
        if (r[0] < 1e-9) return;
        r[0] *= 1.0001;
        for (int lag = 1; lag <= order; ++lag)
        {
            const double w = 2 * kPi * 40.0 * lag / h.sr;
            r[lag] *= std::exp (-0.5 * w * w);
        }
        double a[kMaxOrder + 1] = { 1.0 }, tmp[kMaxOrder + 1] = {};
        double error = r[0];
        for (int i = 1; i <= order; ++i)
        {
            double acc = r[i];
            for (int j = 1; j < i; ++j) acc += a[j] * r[i - j];
            const double k = std::clamp (-acc / error, -0.999, 0.999);
            latest[i - 1] = k;
            for (int j = 1; j < i; ++j) tmp[j] = a[j] + k * a[i - j];
            for (int j = 1; j < i; ++j) a[j] = tmp[j];
            a[i] = k;
            error *= 1 - k * k;
        }
    }

    int order = 32, windowLength = 1200, hop = 240, blocks = 1, channels = 1, margin = 0;
    bool running = false;
    int64_t validFrom = 0;
    double fadeIn = 240;
    std::vector<float> window, frame;
    std::vector<float> coefficients;
    double previous[kMaxOrder] = {}, latest[kMaxOrder] = {};
    double analysis[kMaxOrder][kMaxChannels] = {}, synthesis[kMaxOrder + 1][kMaxChannels] = {};
};
}
