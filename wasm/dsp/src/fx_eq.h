// EQ: high-pass, low-pass, low shelf, three bells with a "dynamic" amount, high shelf, output.
//
// The high-pass, low-pass, bells and dynamic detector follow the plug-in suite's EqModule.h
// (GPLv3, commit be9116a3). Added here: the two shelves, smoothing, and state variable filters
// in place of cookbook biquads (the same response at a fixed setting, no zipper while moving).
#pragma once

#include "fx_common.h"

namespace satfx
{

namespace eqdef
{
enum { kHpf, kLpf, kLsF, kLsG, kBand1, kHsF = kBand1 + 12, kHsG, kOut, kCount };

inline const Param params[] = {
    { "hpf", "High-pass", "Hz", 20, 500, 20, kFloat, nullptr, true },          // 20 = off
    { "lpf", "Low-pass", "Hz", 2000, 20000, 20000, kFloat, nullptr, true },    // 20000 = off
    { "lowShelfFreq", "Low shelf frequency", "Hz", 30, 600, 100, kFloat, nullptr, true },
    { "lowShelfGain", "Low shelf gain", "dB", -15, 15, 0 },
    { "f1", "Band 1 frequency", "Hz", 30, 18000, 120, kFloat, nullptr, true },
    { "g1", "Band 1 gain", "dB", -15, 15, 0 },
    { "q1", "Band 1 width (Q)", "Q", 0.3f, 8, 0.9f, kFloat, nullptr, true },
    { "d1", "Band 1 dynamic", "", 0, 1, 0 },
    { "f2", "Band 2 frequency", "Hz", 30, 18000, 1000, kFloat, nullptr, true },
    { "g2", "Band 2 gain", "dB", -15, 15, 0 },
    { "q2", "Band 2 width (Q)", "Q", 0.3f, 8, 0.9f, kFloat, nullptr, true },
    { "d2", "Band 2 dynamic", "", 0, 1, 0 },
    { "f3", "Band 3 frequency", "Hz", 30, 18000, 6000, kFloat, nullptr, true },
    { "g3", "Band 3 gain", "dB", -15, 15, 0 },
    { "q3", "Band 3 width (Q)", "Q", 0.3f, 8, 0.9f, kFloat, nullptr, true },
    { "d3", "Band 3 dynamic", "", 0, 1, 0 },
    { "highShelfFreq", "High shelf frequency", "Hz", 1500, 18000, 8000, kFloat, nullptr, true },
    { "highShelfGain", "High shelf gain", "dB", -15, 15, 0 },
    { "output", "Output", "dB", -12, 12, 0 },
};
static_assert (sizeof (params) / sizeof (params[0]) == kCount);

inline const Preset presets[] = {
    { "Flat", "" },
    { "Clean vocal", "hpf=90,f2=300,g2=-3,q2=1.2,f3=4500,g3=2,highShelfFreq=11000,highShelfGain=2" },
    { "Acoustic guitar", "hpf=80,f1=200,g1=-2.5,f3=5000,g3=2,highShelfFreq=10000,highShelfGain=1.5" },
    { "Warm bass", "hpf=35,lowShelfFreq=80,lowShelfGain=3,f2=700,g2=-2,lpf=8000" },
    { "Telephone", "hpf=400,lpf=3400,f2=1500,g2=4,q2=1" },
    { "Less mud", "f2=280,g2=-4,q2=1.1,d2=0.6" },
};
}

class Eq : public FxBase<Eq>
{
public:
    explicit Eq (const TypeInfo& i) : FxBase (i) {}

    void onReset() noexcept override
    {
        for (auto& ch : filters) for (auto& f : ch) f.reset();
        for (auto& d : detector) d.reset();
        for (auto& e : env) e.reset();
        for (auto& a : activity) a = 1.0;
        hpAmount = goal (eqdef::kHpf) > 21.0f ? 1.0 : 0.0;
        lpAmount = goal (eqdef::kLpf) < 19900.0f ? 1.0 : 0.0;
    }

    void onPrepare() override
    {
        for (auto& e : env) e.times (sr, 5.0, 80.0);
        fade = 1.0 / (sr * kSmoothSeconds);
    }

    void update() noexcept
    {
        using namespace eqdef;
        coeffs[0].highpass (sr, v (kHpf), 0.707);
        coeffs[1].lowpass (sr, v (kLpf), 0.707);
        coeffs[2].lowShelf (sr, v (kLsF), 0.707, v (kLsG));
        for (int b = 0; b < 3; ++b)
        {
            const int at = kBand1 + 4 * b;
            coeffs[(size_t) (3 + b)].bell (sr, v (at), v (at + 2), v (at + 1));
            detCoeffs[(size_t) b].bandpass (sr, v (at), 2.0);
            dyn[(size_t) b] = v (at + 3);
        }
        coeffs[6].highShelf (sr, v (kHsF), 0.707, v (kHsG));
        out = dbToGain (v (kOut));
    }

    void tick (float& l, float& r) noexcept
    {
        using namespace eqdef;
        approach (hpAmount, goal (kHpf) > 21.0f ? 1.0 : 0.0);
        approach (lpAmount, goal (kLpf) < 19900.0f ? 1.0 : 0.0);

        const double mono = 0.5 * ((double) l + (double) r);
        double k[3];
        for (size_t b = 0; b < 3; ++b)
        {
            const double e = env[b].up (std::abs (detector[b].run (detCoeffs[b], mono)));
            double a = 1.0;
            if (dyn[b] > 0.0f)     // -45 dB and under: idle; -15 dB and over: the full band gain
                a = std::max (0.0, std::min (1.0, (20.0 * std::log10 (e + 1.0e-6) + 45.0) / 30.0));
            k[b] = 1.0 - dyn[b] * (1.0 - a);
            activity[b] = k[b];
        }

        float* io[2] { &l, &r };
        for (int c = 0; c < 2; ++c)
        {
            auto& f = filters[(size_t) c];
            double x = *io[c];
            x += hpAmount * (f[0].run (coeffs[0], x) - x);
            x += lpAmount * (f[1].run (coeffs[1], x) - x);
            x = f[2].run (coeffs[2], x);
            for (size_t b = 0; b < 3; ++b)
                x += k[b] * (f[3 + b].run (coeffs[3 + b], x) - x);
            x = f[6].run (coeffs[6], x);
            *io[c] = (float) (x * out);
        }
    }

    // 0..2: how much of each band's gain is in use now (1 unless the band is dynamic).
    double reading (int i) const noexcept override { return i >= 0 && i < 3 ? activity[(size_t) i] : 0.0; }

private:
    void approach (double& x, double to) const noexcept
    {
        if (x < to) x = std::min (to, x + fade);
        else if (x > to) x = std::max (to, x - fade);
    }

    std::array<SvfCoeffs, 7> coeffs;
    std::array<std::array<Svf, 7>, 2> filters;
    std::array<SvfCoeffs, 3> detCoeffs;
    std::array<Svf, 3> detector;
    std::array<Follower, 3> env;
    std::array<float, 3> dyn {};
    std::array<double, 3> activity { 1.0, 1.0, 1.0 };
    double hpAmount = 0.0, lpAmount = 0.0, out = 1.0, fade = 0.001;
};

} // namespace satfx
