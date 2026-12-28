// Small maths used on the audio path. Written out (no libm) so the native and WebAssembly builds
// give the same bits: with -ffp-contract=off both do the same float operations in the same order.
#pragma once

#include <cmath>
#include <cstdint>
#include <cstring>

namespace sattari::inst
{

inline float clampf (float v, float lo, float hi) noexcept { return v < lo ? lo : (v > hi ? hi : v); }
inline float tiny (float v) noexcept { return (v < 1.0e-20f && v > -1.0e-20f) ? 0.0f : v; }

// sin(2*pi*p) for p in [0, 1). Error below 3e-7.
inline float sin2pi (float p) noexcept
{
    float x = p - 0.5f;                        // sin(2 pi p) = -sin(2 pi x), x in [-0.5, 0.5)
    if (x > 0.25f) x = 0.5f - x;
    else if (x < -0.25f) x = -0.5f - x;
    const float t = x * 6.28318530717958647f;  // [-pi/2, pi/2]
    const float t2 = t * t;
    return -t * (1.0f + t2 * (-0.166666567f + t2 * (8.33302538e-3f + t2 * (-1.98074182e-4f + t2 * 2.60190306e-6f))));
}

// 2^x. Relative error below 2e-7.
inline float exp2f_ (float x) noexcept
{
    x = clampf (x, -60.0f, 60.0f);
    const float whole = std::floor (x + 0.5f);
    const float f = x - whole;                 // [-0.5, 0.5]
    const float p = 1.0f + f * (0.693147182f + f * (0.240226462f + f * (0.0555035733f
                  + f * (9.61812910e-3f + f * (1.33335581e-3f + f * 1.54035304e-4f)))));
    const std::int32_t bits = ((std::int32_t) whole + 127) << 23;
    float scale;
    std::memcpy (&scale, &bits, sizeof scale);
    return p * scale;
}

inline float dbToGain (float db) noexcept { return exp2f_ (db * 0.166096404744368f); }

// The per-sample factor of an exponential with time constant `seconds`.
inline float decayCoeff (float seconds, float sampleRate) noexcept
{
    return seconds > 0.0f ? exp2f_ (-1.44269504089f / (seconds * sampleRate)) : 0.0f;
}

// A repeatable number in [0, 1) from three whole numbers (step probability).
inline float hashUnit (std::uint32_t a, std::uint32_t b, std::uint32_t c) noexcept
{
    std::uint32_t h = a * 0x9e3779b1u;
    h = (h ^ (h >> 15) ^ b) * 0x85ebca77u;
    h = (h ^ (h >> 13) ^ c) * 0xc2b2ae3du;
    h ^= h >> 16;
    return (float) (h >> 8) * (1.0f / 16777216.0f);
}

} // namespace sattari::inst
