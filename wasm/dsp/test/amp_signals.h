// Generated test signals for the amp checks. None of this is a recording of a guitar.
#pragma once

#include <cmath>
#include <cstdint>
#include <vector>

namespace ampsig
{
struct Rand
{
    uint32_t s;
    explicit Rand (uint32_t seed) : s (seed) {}
    float next() { s = s * 1664525u + 1013904223u; return (float) ((s >> 8) & 0xffffff) / 8388608.0f - 1.0f; }
};

// A plucked string (Karplus and Strong's averaging loop): noise in a delay line, fed back
// through a two-point average. `hz` is approximate (whole-sample period).
inline void pluck (std::vector<float>& out, double sr, int at, double hz, float level, uint32_t seed)
{
    const int period = (int) std::lround (sr / hz);
    std::vector<float> line ((size_t) period);
    Rand r (seed);
    float low = 0.0f;
    for (float& x : line) { low += 0.45f * (r.next() - low); x = low * 2.0f; }
    int i = 0;
    float previous = 0.0f;
    for (size_t n = (size_t) at; n < out.size(); ++n)
    {
        const float x = line[(size_t) i];
        out[n] += level * x;
        line[(size_t) i] = 0.996f * 0.5f * (x + previous);
        previous = x;
        if (++i >= period) i = 0;
    }
}

// Guitar-like material: single notes, then two- and three-note chords, peaks near `level`.
inline std::vector<float> guitar (double sr, double seconds, float level = 0.25f)
{
    std::vector<float> out ((size_t) (sr * seconds), 0.0f);
    const double notes[] = { 82.41, 110.0, 146.83, 196.0, 246.94, 329.63, 440.0, 659.26 };
    Rand r (7);
    int at = (int) (0.05 * sr), k = 0;
    while (at < (int) out.size())
    {
        const int voices = 1 + (k / 4) % 3;
        for (int v = 0; v < voices; ++v)
            pluck (out, sr, at + v * (int) (0.004 * sr), notes[(k * 3 + v * 2) % 8], 0.5f / (float) voices, (uint32_t) (100 + k * 7 + v));
        at += (int) ((0.22 + 0.2 * (0.5f + 0.5f * r.next())) * sr);
        ++k;
    }
    float peak = 1.0e-9f;
    for (float x : out) peak = std::max (peak, std::abs (x));
    for (float& x : out) x *= level / peak;
    return out;
}

inline std::vector<float> sine (double sr, double seconds, double hz, float level)
{
    std::vector<float> out ((size_t) (sr * seconds));
    for (size_t n = 0; n < out.size(); ++n) out[n] = level * (float) std::sin (2.0 * 3.14159265358979323846 * hz * (double) n / sr);
    return out;
}
}
