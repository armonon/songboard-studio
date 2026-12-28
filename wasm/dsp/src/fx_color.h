// Saturation (8x oversampled), stereo width, transient shaper. Curves and envelope design
// follow the plug-in suite's HeatModule.h, ImageModule.h and TransientModule.h (GPLv3, commit
// be9116a3).
//
// The plug-in oversamples with juce::dsp::Oversampling (polyphase IIR). Here it is a linear
// phase 257-tap windowed sinc (Kaiser, beta 8) at 8x, written for this project: whole-sample
// latency of 32 samples. The soft ceiling sits inside the oversampled section (the plug-in has
// it at the base rate), so what it squares off folds back far less. The price: the band limit
// that follows can ring above full scale, to about 1.2.
#pragma once

#include "fx_common.h"

namespace satfx
{

// ------------------------------------------------------------------------- oversampling

class Oversampler8
{
public:
    static constexpr int kFactor = 8, kPerPhase = 32, kTaps = kFactor * kPerPhase + 1, kLatency = kPerPhase;

    void prepare() noexcept
    {
        auto bessel = [] (double x) { double s = 1.0, t = 1.0; for (int i = 1; i < 50; ++i) { t *= (x / 2.0) / i; s += t * t; } return s; };
        const double beta = 8.0, norm = bessel (beta);
        double sum = 0.0, c[kTaps];
        for (int n = 0; n < kTaps; ++n)
        {
            const double t = n - (kTaps - 1) / 2.0, ratio = t / ((kTaps - 1) / 2.0);
            const double sinc = t == 0.0 ? 1.0 / kFactor : std::sin (kPi * t / kFactor) / (kPi * t);
            c[n] = sinc * bessel (beta * std::sqrt (std::max (0.0, 1.0 - ratio * ratio))) / norm;
            sum += c[n];
        }
        for (int n = 0; n < kTaps; ++n) h[n] = (float) (c[n] / sum);
        reset();
    }

    void reset() noexcept { in.fill (0.0f); over.fill (0.0f); inAt = overAt = 0; }

    // One sample in, one out; `shape` is applied to the eight samples in between.
    template <typename F>
    float run (float x, F&& shape) noexcept
    {
        constexpr int kIn = kPerPhase + 1;
        inAt = inAt == 0 ? kIn - 1 : inAt - 1;                 // newest first
        in[(size_t) inAt] = in[(size_t) (inAt + kIn)] = x;
        const float* newest = in.data() + inAt;
        float y = 0.0f;
        for (int p = 0; p < kFactor; ++p)
        {
            float u = 0.0f;
            for (int k = 0; kFactor * k + p < kTaps; ++k) u += h[kFactor * k + p] * newest[k];
            overAt = overAt == 0 ? kTaps - 1 : overAt - 1;
            over[(size_t) overAt] = over[(size_t) (overAt + kTaps)] = shape ((float) kFactor * u);
            if (p == 0)
            {
                const float* o = over.data() + overAt;
                for (int j = 0; j < kTaps; ++j) y += h[j] * o[j];
            }
        }
        return y;
    }

private:
    float h[kTaps] {};
    std::array<float, 2 * (kPerPhase + 1)> in {};
    std::array<float, 2 * kTaps> over {};
    int inAt = 0, overAt = 0;
};

// ------------------------------------------------------------------------- saturation

namespace satdef
{
enum { kModel, kDrive, kTone, kBias, kMix, kOut, kCount };

inline const Param params[] = {
    { "model", "Type", "", 0, 3, 0, kChoice, "Tube|Tape|Transformer|Transistor" },
    { "drive", "Drive", "dB", 0, 36, 0 },
    { "tone", "Tone", "", -1, 1, 0 },
    { "bias", "Bias", "", -1, 1, 0 },
    { "mix", "Mix", "", 0, 1, 1 },
    { "output", "Output", "dB", -24, 12, 0 },
};
static_assert (sizeof (params) / sizeof (params[0]) == kCount);

inline const Preset presets[] = {
    { "Warmth", "model=0,drive=8,output=-2" },
    { "Tape glue", "model=1,drive=10,tone=-0.15,output=-3" },
    { "Thick bass", "model=2,drive=16,bias=0.2,mix=0.7,output=-5" },
    { "Edge", "model=3,drive=24,tone=0.3,mix=0.6,output=-6" },
};

// `pre` is the driven sample; `off` shifts the curve for asymmetry and is taken out again.
inline float shape (int model, float pre, float off) noexcept
{
    switch (model)
    {
        case 0: return std::tanh (pre + off) - std::tanh (off);
        case 1:
        {
            const float s = (float) (2.0 / kPi);
            return s * std::atan (1.5f * (pre + off)) - s * std::atan (1.5f * off);
        }
        case 2:
        {
            auto cubic = [] (float x)
            {
                x = std::max (-1.5f, std::min (1.5f, x));
                return std::max (-1.0f, std::min (1.0f, x - (x * x * x) / 3.0f * 0.9f));
            };
            return cubic (pre + off) - cubic (off);
        }
        default:
        {
            auto clip = [] (float x) { const float a = std::abs (x); return x / (1.0f + a + 0.25f * a * a); };
            return clip (pre + off) - clip (off);
        }
    }
}

// Unchanged below 0.9; above it, squeezed so it never reaches past 1.
inline float softCeiling (float x) noexcept
{
    const float a = std::abs (x);
    if (a <= 0.9f) return x;
    return std::copysign (0.9f + 0.1f * std::tanh ((a - 0.9f) / 0.1f), x);
}
}

class Saturation : public FxBase<Saturation>
{
public:
    explicit Saturation (const TypeInfo& i) : FxBase (i) {}

    int latency() const noexcept override { return Oversampler8::kLatency; }

    void onPrepare() override
    {
        for (auto& o : os) o.prepare();
        for (auto& d : dryLine) d.size (Oversampler8::kLatency);
        dcR = std::exp (-2.0f * (float) kPi * 5.0f / (float) sr);
        fade = 1.0f / (float) (sr * kSmoothSeconds);
        biasEase = 1.0 - onePole (sr, 120.0);
    }

    void onReset() noexcept override
    {
        for (auto& o : os) o.reset();
        for (auto& d : dryLine) d.clear();
        for (auto& f : low) f.reset();
        for (auto& f : high) f.reset();
        dcX = dcY = { 0.0f, 0.0f };
        bias.snap (goal (satdef::kBias));
        for (int m = 0; m < 4; ++m) weight[(size_t) m] = m == choice (satdef::kModel) ? 1.0f : 0.0f;
    }

    void update() noexcept
    {
        using namespace satdef;
        pre = (float) dbToGain (v (kDrive));
        comp = std::max (0.7f, 1.0f / (1.0f + 0.05f * (std::sqrt (pre) - 1.0f)));
        const double tilt = 9.0 * v (kTone);
        lowC.lowShelf (sr, 250.0, 0.707, -tilt);
        highC.highShelf (sr, 3500.0, 0.707, tilt);
        out = (float) dbToGain (v (kOut));
    }

    void tick (float& l, float& r) noexcept
    {
        const int model = choice (satdef::kModel);
        for (int m = 0; m < 4; ++m)
        {
            float& w = weight[(size_t) m];
            const float to = m == model ? 1.0f : 0.0f;
            w = w < to ? std::min (to, w + fade) : std::max (to, w - fade);
        }
        // The curve's offset moves slowly: a quick move pushes a DC step into the ceiling.
        const float off = 0.6f * (float) bias.step (goal (satdef::kBias), biasEase);
        const float inverse = 1.0f / out;
        auto curve = [this, off, inverse] (float x) noexcept
        {
            float y = 0.0f;
            for (int m = 0; m < 4; ++m)
                if (weight[(size_t) m] > 0.0f) y += weight[(size_t) m] * satdef::shape (m, x * pre, off);
            // The ceiling is at the output's level, so the output gain is taken into it.
            return satdef::softCeiling (y * comp * out) * inverse;
        };
        const float mix = v (satdef::kMix);
        float* io[2] { &l, &r };
        for (int c = 0; c < 2; ++c)
        {
            const size_t k = (size_t) c;
            const float x = *io[c];
            const float tilted = (float) high[k].run (highC, low[k].run (lowC, x));
            const float wet = os[k].run (tilted, curve);
            const float blocked = flush (wet - dcX[k] + dcR * dcY[k]);
            dcX[k] = wet;
            dcY[k] = blocked;
            dryLine[k].push (x);
            const float dry = dryLine[k].read (Oversampler8::kLatency);
            *io[c] = (dry + mix * (blocked - dry)) * out;
        }
    }

private:
    std::array<Oversampler8, 2> os;
    std::array<Delay, 2> dryLine;
    std::array<Svf, 2> low, high;
    SvfCoeffs lowC, highC;
    std::array<float, 2> dcX {}, dcY {};
    std::array<float, 4> weight {};
    Glide bias;
    double biasEase = 0.001;
    float pre = 1, comp = 1, out = 1, dcR = 0.999f, fade = 0.001f;
};

// ------------------------------------------------------------------------- width

namespace widthdef
{
enum { kWidth, kLow, kMid, kHigh, kXoverLow, kXoverHigh, kLowMono, kLowMonoFreq, kHaas, kSpread, kMono, kCount };

inline const Param params[] = {
    { "width", "Width", "", 0, 2, 1 },
    { "widthLow", "Low width", "", 0, 2, 1 },
    { "widthMid", "Middle width", "", 0, 2, 1 },
    { "widthHigh", "High width", "", 0, 2, 1 },
    { "xoverLow", "Low to middle", "Hz", 60, 800, 250, kFloat, nullptr, true },
    { "xoverHigh", "Middle to high", "Hz", 1200, 12000, 4000, kFloat, nullptr, true },
    { "lowMono", "Low end in mono", "", 0, 1, 0, kToggle },
    { "lowMonoFreq", "Mono below", "Hz", 40, 400, 120, kFloat, nullptr, true },
    { "haas", "Early side delay", "", 0, 1, 0 },
    { "spread", "Spread a mono source", "", 0, 1, 0 },
    { "monoListen", "Listen in mono", "", 0, 1, 0, kToggle },
};
static_assert (sizeof (params) / sizeof (params[0]) == kCount);

inline const Preset presets[] = {
    { "Wider", "width=1.35" },
    { "Tight low end", "lowMono=1,lowMonoFreq=130,widthHigh=1.2" },
    { "Open up a mono track", "spread=0.6" },
    { "Narrow", "width=0.5" },
};
}

class Width : public FxBase<Width>
{
public:
    explicit Width (const TypeInfo& i) : FxBase (i) {}

    void onPrepare() override
    {
        haasLine.size ((int) std::ceil (sr * 0.02) + 4);
        spreadLine.size ((int) std::ceil (sr * 0.012) + 4);
        corrA = 1.0 - onePole (sr, 300.0);
    }

    void onReset() noexcept override
    {
        haasLine.clear();
        spreadLine.clear();
        for (auto& f : filters) f.reset();
        ll = rr = lr = 0.0;
    }

    void update() noexcept
    {
        using namespace widthdef;
        lowC.lowpass (sr, v (kXoverLow), 0.70710678118654752);
        highC.highpass (sr, v (kXoverHigh), 0.70710678118654752);
        monoC.highpass (sr, v (kLowMonoFreq), 0.70710678118654752);
        spreadC.highpass (sr, 200.0, 0.70710678118654752);
    }

    void tick (float& l, float& r) noexcept
    {
        using namespace widthdef;
        const double mid = 0.5 * ((double) l + r), side = 0.5 * ((double) l - r);

        const double low = filters[1].run (lowC, filters[0].run (lowC, side));
        const double high = filters[3].run (highC, filters[2].run (highC, side));
        const double middle = side - low - high;
        double s = side + low * (v (kLow) - 1.0) + middle * (v (kMid) - 1.0) + high * (v (kHigh) - 1.0);
        s += s * (v (kWidth) - 1.0);

        const double monoed = filters[5].run (monoC, filters[4].run (monoC, s));
        s += v (kLowMono) * (monoed - s);

        const float haas = v (kHaas);
        haasLine.push ((float) s);
        const double delayed = haasLine.readLinear (haas * 0.012 * sr);
        s += 0.5 * haas * (delayed - s);

        // Only the side gets this, so the mono sum does not change.
        spreadLine.push ((float) filters[6].run (spreadC, mid));
        s += 0.6 * v (kSpread) * spreadLine.readLinear (0.011 * sr);

        const double change = s - side;
        double ol = l + change, or_ = r - change;
        const double mono = v (kMono);
        ol += mono * (mid - ol);
        or_ += mono * (mid - or_);

        ll = flush (ll + corrA * (ol * ol - ll));
        rr = flush (rr + corrA * (or_ * or_ - rr));
        lr = flush (lr + corrA * (ol * or_ - lr));
        l = (float) ol;
        r = (float) or_;
    }

    // Correlation of left and right: 1 mono, 0 unrelated, -1 opposite.
    double reading (int i) const noexcept override
    {
        if (i != 0) return 0.0;
        const double den = std::sqrt (ll * rr);
        return den > 1.0e-12 ? std::max (-1.0, std::min (1.0, lr / den)) : 1.0;
    }

private:
    std::array<Svf, 7> filters;
    SvfCoeffs lowC, highC, monoC, spreadC;
    Delay haasLine, spreadLine;
    double ll = 0, rr = 0, lr = 0, corrA = 0.001;
};

// ------------------------------------------------------------------------- transient shaper

namespace transdef
{
enum { kAttack, kSustain, kOut, kCount };

inline const Param params[] = {
    { "attack", "Attack", "", -1, 1, 0 },
    { "sustain", "Sustain", "", -1, 1, 0 },
    { "output", "Output", "dB", -12, 12, 0 },
};
static_assert (sizeof (params) / sizeof (params[0]) == kCount);

inline const Preset presets[] = {
    { "More snap", "attack=0.5" },
    { "Softer hits", "attack=-0.5" },
    { "Longer ring", "sustain=0.5" },
    { "Dry it up", "sustain=-0.6" },
};
}

class Transient : public FxBase<Transient>
{
public:
    explicit Transient (const TypeInfo& i) : FxBase (i) {}

    void onPrepare() override
    {
        attackFast.times (sr, 0.2, 120.0);
        attackSlow.times (sr, 18.0, 120.0);
        sustainFast.times (sr, 8.0, 40.0);
        sustainSlow.times (sr, 8.0, 320.0);
    }

    void onReset() noexcept override
    {
        for (auto* e : { &attackFast, &attackSlow, &sustainFast, &sustainSlow }) e->reset();
        now = 1.0;
    }

    void update() noexcept { out = dbToGain (v (transdef::kOut)); }

    void tick (float& l, float& r) noexcept
    {
        using namespace transdef;
        const double x = std::max (std::abs (l), std::abs (r));
        const double aF = attackFast.up (x), aS = attackSlow.up (x);
        const double sF = sustainFast.up (x), sS = sustainSlow.up (x);
        const double ref = aS + 1.0e-4;
        const double onset = std::max (0.0, std::min (1.0, (aF - aS) / ref));
        const double tail = std::max (0.0, std::min (1.0, (sS - sF) / ref));
        now = std::max (0.05, std::min (4.0, 1.0 + 2.0 * v (kAttack) * onset + 1.5 * v (kSustain) * tail));
        l = (float) (l * now * out);
        r = (float) (r * now * out);
    }

    double reading (int i) const noexcept override { return i == 0 ? gainToDb (now) : 0.0; }

private:
    Follower attackFast, attackSlow, sustainFast, sustainSlow;
    double now = 1.0, out = 1.0;
};

} // namespace satfx
