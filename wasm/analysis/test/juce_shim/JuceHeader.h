// Only what the desktop's TrackAnalysis.cpp takes from JUCE, so that the file can be compiled
// as it is and its answers set beside the port's. Its FFT is the port's own (src/fft.h).
#pragma once
#include <cmath>
#include <cstdint>
#include <cstring>
#include <string>
#include <vector>
#include "fft.h"

namespace juce
{
template <typename T> T jmax (T a, T b) { return a < b ? b : a; }
template <typename T> T jmin (T a, T b) { return b < a ? b : a; }
template <typename T> T jlimit (T lo, T hi, T v) { return v < lo ? lo : (hi < v ? hi : v); }
template <typename T> struct MathConstants
{
    static constexpr T pi = (T) 3.141592653589793238L;
    static constexpr T twoPi = (T) 6.283185307179586477L;
};
struct Decibels
{
    static float gainToDecibels (float g, float floor) { return g > 0.0f ? jmax (floor, 20.0f * std::log10 (g)) : floor; }
};
struct String
{
    std::string s;
    String() = default;
    String (const char* t) : s (t) {}
    String operator+ (const char* t) const { String r = *this; r.s += t; return r; }
};
template <typename T> struct AudioBuffer
{
    const T* data; int channels, frames;
    int getNumSamples() const noexcept { return frames; }
    int getNumChannels() const noexcept { return channels; }
    const T* getReadPointer (int c) const noexcept { return data + (size_t) c * (size_t) frames; }
    T getSample (int c, int i) const noexcept { return getReadPointer (c)[i]; }
};
namespace dsp
{
struct FFT
{
    sat_an::Fft f;
    explicit FFT (int order) : f (order) {}
    void performRealOnlyForwardTransform (float* d) { f.forward (d); }
    void performFrequencyOnlyForwardTransform (float* d) { f.magnitudes (d); }
};
}
}
