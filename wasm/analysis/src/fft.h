// The forward FFT the analysis needs: unnormalised, single precision, radix 2. It gives what
// juce::dsp::FFT gives the desktop code (which uses the system's FFT), to within rounding.
#pragma once

#include <cmath>
#include <cstddef>
#include <utility>
#include <vector>

namespace sat_an
{
class Fft
{
public:
    explicit Fft (int order) : n (1 << order), cosT ((size_t) n / 2), sinT ((size_t) n / 2), re ((size_t) n), im ((size_t) n)
    {
        for (int k = 0; k < n / 2; ++k)
        {
            const double a = -2.0 * 3.14159265358979323846 * (double) k / (double) n;
            cosT[(size_t) k] = (float) std::cos (a);
            sinT[(size_t) k] = (float) std::sin (a);
        }
    }

    int size() const noexcept { return n; }

    // `data` has 2n floats, the first n being the signal. Becomes interleaved (re, im) of
    // bins 0 to n - 1, as performRealOnlyForwardTransform leaves it.
    void forward (float* data) noexcept
    {
        for (int i = 0; i < n; ++i) { re[(size_t) i] = data[i]; im[(size_t) i] = 0.0f; }
        for (int i = 1, j = 0; i < n; ++i)
        {
            int bit = n >> 1;
            for (; j & bit; bit >>= 1) j ^= bit;
            j ^= bit;
            if (i < j) std::swap (re[(size_t) i], re[(size_t) j]);
        }
        for (int len = 2; len <= n; len <<= 1)
        {
            const int half = len >> 1, stride = n / len;
            for (int i = 0; i < n; i += len)
                for (int k = 0; k < half; ++k)
                {
                    const float wr = cosT[(size_t) (k * stride)], wi = sinT[(size_t) (k * stride)];
                    const size_t a = (size_t) (i + k), b = a + (size_t) half;
                    const float tr = re[b] * wr - im[b] * wi, ti = re[b] * wi + im[b] * wr;
                    re[b] = re[a] - tr; im[b] = im[a] - ti;
                    re[a] += tr;        im[a] += ti;
                }
        }
        for (int i = 0; i < n; ++i) { data[2 * i] = re[(size_t) i]; data[2 * i + 1] = im[(size_t) i]; }
    }

    // Magnitudes of bins 0 to n/2 in the first n/2 + 1 floats of `data`.
    void magnitudes (float* data) noexcept
    {
        forward (data);
        for (int k = 0; k <= n / 2; ++k)
            data[k] = std::sqrt (data[2 * k] * data[2 * k] + data[2 * k + 1] * data[2 * k + 1]);
    }

private:
    int n;
    std::vector<float> cosT, sinT, re, im;
};
} // namespace sat_an
