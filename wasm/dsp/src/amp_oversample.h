// 8x oversampling for the amp, one channel. Written for this project (chat C2).
//
// A linear-phase 257-tap windowed sinc (Kaiser, beta 10), used to go up and to come down.
// Its corner is at 0.4 of the sample rate, not at half: flat to 0.3 (14.4 kHz at 48 kHz), fully
// down by 0.5 (24 kHz). A guitar amp has nothing to say above 14 kHz, and the lower corner means
// that what the drive makes between 0.5 and 0.6 of the rate does not fold back under 0.4.
// Delay: 32 samples at the base rate, at any sample rate.
#pragma once

#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>

namespace satamp
{

class Oversampler
{
public:
    static constexpr int kFactor = 8, kPerPhase = 32, kTaps = kFactor * kPerPhase + 1, kLatency = kPerPhase;

    void prepare() noexcept
    {
        const double pi = 3.14159265358979323846;
        const auto bessel = [] (double x)
        {
            double sum = 1.0, term = 1.0;
            for (int i = 1; i < 60; ++i) { term *= (x / 2.0) / i; sum += term * term; }
            return sum;
        };
        const double beta = 10.0, norm = bessel (beta), corner = 0.4 / kFactor;   // cycles per oversampled sample
        double c[kTaps], sum = 0.0;
        for (int n = 0; n < kTaps; ++n)
        {
            const double t = n - (kTaps - 1) / 2.0, ratio = t / ((kTaps - 1) / 2.0);
            const double sinc = t == 0.0 ? 2.0 * corner : std::sin (2.0 * pi * corner * t) / (pi * t);
            c[n] = sinc * bessel (beta * std::sqrt (std::max (0.0, 1.0 - ratio * ratio))) / norm;
            sum += c[n];
        }
        for (int n = 0; n < kTaps; ++n) h[n] = (float) (c[n] / sum);
        // The same taps laid out by phase for the way up, newest input first.
        for (int p = 0; p < kFactor; ++p)
            for (int k = 0; k <= kPerPhase; ++k)
                up[p][k] = kFactor * k + p < kTaps ? (float) kFactor * h[kFactor * k + p] : 0.0f;
        reset();
    }

    void reset() noexcept { in.fill (0.0f); over.fill (0.0f); inAt = overAt = 0; }

    // One sample in, one out. `shape` is called for each of the eight samples in between, in order.
    template <typename F>
    float run (float x, F&& shape) noexcept
    {
        constexpr int kIn = kPerPhase + 1;
        inAt = inAt == 0 ? kIn - 1 : inAt - 1;
        in[(size_t) inAt] = in[(size_t) (inAt + kIn)] = x;
        const float* newest = in.data() + inAt;
        float y = 0.0f;
        for (int p = 0; p < kFactor; ++p)
        {
            const float* taps = up[p];
            float a0 = 0.0f, a1 = 0.0f, a2 = 0.0f, a3 = 0.0f;       // four sums: the order is fixed, the chain is short
            for (int k = 0; k < kPerPhase; k += 4)
            {
                a0 += taps[k] * newest[k];
                a1 += taps[k + 1] * newest[k + 1];
                a2 += taps[k + 2] * newest[k + 2];
                a3 += taps[k + 3] * newest[k + 3];
            }
            const float u = ((a0 + a1) + (a2 + a3)) + taps[kPerPhase] * newest[kPerPhase];
            overAt = overAt == 0 ? kTaps - 1 : overAt - 1;
            over[(size_t) overAt] = over[(size_t) (overAt + kTaps)] = shape (u);
            if (p == 0)
            {
                const float* o = over.data() + overAt;
                float b0 = 0.0f, b1 = 0.0f, b2 = 0.0f, b3 = 0.0f;
                for (int j = 0; j < kTaps - 1; j += 4)
                {
                    b0 += h[j] * o[j];
                    b1 += h[j + 1] * o[j + 1];
                    b2 += h[j + 2] * o[j + 2];
                    b3 += h[j + 3] * o[j + 3];
                }
                y = ((b0 + b1) + (b2 + b3)) + h[kTaps - 1] * o[kTaps - 1];
            }
        }
        return y;
    }

private:
    float h[kTaps] {};
    float up[kFactor][kPerPhase + 1] {};
    std::array<float, 2 * (kPerPhase + 1)> in {};
    std::array<float, 2 * kTaps> over {};
    int inAt = 0, overAt = 0;
};

} // namespace satamp
