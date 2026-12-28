// Generated test material. None of it is real music.
#pragma once

#include "fx_api.h"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <vector>

namespace sig
{
constexpr double kPi = 3.14159265358979323846;

struct Stereo
{
    std::vector<float> l, r;
    Stereo() = default;
    explicit Stereo (size_t n) : l (n, 0.0f), r (n, 0.0f) {}
    size_t size() const { return l.size(); }
};

struct Noise
{
    std::uint32_t s;
    explicit Noise (std::uint32_t seed = 12345) : s (seed) {}
    float next()    // -1 .. 1
    {
        s = s * 1664525u + 1013904223u;
        return (float) (s / 2147483648.0 - 1.0);
    }
};

inline Stereo sine (double sr, double hz, double secs, double amp, double phase = 0.0)
{
    Stereo x ((size_t) std::llround (sr * secs));
    for (size_t i = 0; i < x.size(); ++i)
        x.l[i] = x.r[i] = (float) (amp * std::sin (phase + 2.0 * kPi * hz * (double) i / sr));
    return x;
}

// A sung-like tone, kick-like thumps, short bright noise bursts and a little hiss; the two
// sides differ.
inline Stereo mixture (double sr, double secs, std::uint32_t seed = 7)
{
    Stereo x ((size_t) std::llround (sr * secs));
    Noise a (seed), b (seed + 1);
    double phase = 0.0;
    for (size_t i = 0; i < x.size(); ++i)
    {
        const double t = (double) i / sr;
        const double note = std::fmod (t, 2.0) < 1.4 ? 220.0 * (std::fmod (t, 4.0) < 2.0 ? 1.0 : 1.5) : 0.0;
        phase += 2.0 * kPi * note * (1.0 + 0.004 * std::sin (2.0 * kPi * 5.5 * t)) / sr;
        double voice = 0.0;
        if (note > 0.0)
            for (int h = 1; h <= 8; ++h) voice += std::sin (phase * h) / h;
        const double beat = std::fmod (t, 0.5);
        const double kick = 0.5 * std::exp (-beat * 18.0) * std::sin (2.0 * kPi * 55.0 * beat);
        const double hat = std::fmod (t + 0.25, 0.5) < 0.03 ? 0.2 : 0.002;
        x.l[i] = (float) (0.16 * voice + kick + hat * a.next());
        x.r[i] = (float) (0.13 * voice + kick + hat * b.next());
    }
    return x;
}

// Runs a whole signal through an effect in blocks of `block`.
inline Stereo run (sat_rack* fx, const Stereo& in, int block = 128)
{
    Stereo out (in.size());
    for (size_t at = 0; at < in.size(); at += (size_t) block)
    {
        const int n = (int) std::min ((size_t) block, in.size() - at);
        sat_rack_process (fx, in.l.data() + at, in.r.data() + at, out.l.data() + at, out.r.data() + at, n);
    }
    return out;
}
} // namespace sig
