// Compressor, gate, de-esser. Behaviour follows the plug-in suite's CompModule.h,
// GateModule.h and DeEssModule.h (GPLv3, commit be9116a3), in plain C++.
//
// Deliberate differences from the plug-in:
//  - every control is smoothed; gain changes and switches ramp;
//  - the compressor's and gate's key filters work on the signal of each side before it is
//    rectified (the plug-in filters the already rectified level, so its key high-pass removes
//    the level itself);
//  - no outside key input (side chain) yet.
#pragma once

#include "fx_common.h"

namespace satfx
{

inline double beatsOfRate (int choice) noexcept    // "1/1|1/2|1/4|1/8|1/8T|1/16"
{
    static const double b[] = { 4.0, 2.0, 1.0, 0.5, 1.0 / 3.0, 0.25 };
    return b[std::max (0, std::min (5, choice))];
}

// One-pole filters for the detectors.
struct KeyFilter
{
    double x1 = 0.0, hp = 0.0, lp = 0.0;
    void reset() noexcept { x1 = hp = lp = 0.0; }
    double highpass (double x, double a) noexcept
    {
        hp = flush (a * (hp + x - x1));
        x1 = x;
        return hp;
    }
    double lowpass (double x, double a) noexcept
    {
        lp = flush (lp + a * (x - lp));
        return lp;
    }
};

// ------------------------------------------------------------------------- compressor

namespace compdef
{
enum { kThreshold, kRatio, kKnee, kAttack, kRelease, kAutoRelease, kMakeup, kAutoGain, kMix, kKeyHpf,
       kReleaseSync, kListen, kCount };

inline const Param params[] = {
    { "threshold", "Threshold", "dB", -60, 0, -18 },
    { "ratio", "Ratio", ":1", 1, 20, 4, kFloat, nullptr, true },
    { "knee", "Knee", "dB", 0, 24, 6 },
    { "attack", "Attack", "ms", 0.1f, 120, 8, kFloat, nullptr, true },
    { "release", "Release", "ms", 20, 1500, 140, kFloat, nullptr, true },
    { "autoRelease", "Auto release", "", 0, 1, 0, kToggle },
    { "makeup", "Make-up gain", "dB", -12, 24, 0 },
    { "autoGain", "Auto gain", "", 0, 1, 0, kToggle },
    { "mix", "Mix", "%", 0, 100, 100 },
    { "keyHpf", "Key high-pass", "Hz", 20, 400, 20, kFloat, nullptr, true },
    { "releaseSync", "Release to tempo", "", 0, 7, 0, kChoice, "Off|1/16|1/8T|1/8|1/8 dot|1/4|1/4 dot|1/2" },
    { "listen", "Listen to key", "", 0, 1, 0, kToggle },
};
static_assert (sizeof (params) / sizeof (params[0]) == kCount);

inline const Preset presets[] = {
    { "Gentle", "threshold=-18,ratio=2,attack=15,release=180,autoGain=1" },
    { "Vocal level", "threshold=-24,ratio=3.5,knee=10,attack=8,release=120,autoRelease=1,autoGain=1,keyHpf=90" },
    { "Punchy drums", "threshold=-20,ratio=4,attack=25,release=90,makeup=3" },
    { "Parallel crush", "threshold=-38,ratio=12,attack=1,release=110,makeup=12,mix=35" },
    { "Bass hold", "threshold=-22,ratio=5,attack=30,release=220,autoGain=1,keyHpf=60" },
};
}

class Compressor : public FxBase<Compressor>
{
public:
    explicit Compressor (const TypeInfo& i) : FxBase (i) {}

    void onReset() noexcept override
    {
        for (auto& f : key) f.reset();
        gr.reset();
        grNow = 0.0;
    }

    void update() noexcept
    {
        using namespace compdef;
        threshold = v (kThreshold);
        const double ratio = std::max (1.0f, v (kRatio));
        slope = 1.0 - 1.0 / ratio;
        knee = v (kKnee);
        bpm = transport.bpm;

        double release = v (kRelease);
        const int sync = choice (kReleaseSync);
        if (sync > 0)
        {
            static const double beats[] = { 0.25, 1.0 / 3.0, 0.5, 0.75, 1.0, 1.5, 2.0 };
            release = std::max (20.0, std::min (3000.0, beats[std::min (7, sync) - 1] * 60000.0 / bpm));
        }
        release *= 1.0 + 0.8 * v (kAutoRelease);
        gr.times (sr, v (kAttack), std::max (20.0, std::min (3000.0, release)));

        makeup = dbToGain (v (kMakeup) + v (kAutoGain) * 0.5 * slope * -threshold);
        mix = v (kMix) * 0.01;
        keyOn = v (kKeyHpf) > 20.5f;
        const double rc = 1.0 / (2.0 * kPi * v (kKeyHpf));
        keyA = rc / (rc + 1.0 / sr);
        listen = v (kListen);
    }

    void tick (float& l, float& r) noexcept
    {
        if (transport.bpm != bpm) update();

        const double fl = key[0].highpass (l, keyA), fr = key[1].highpass (r, keyA);
        const double kl = keyOn ? fl : (double) l, kr = keyOn ? fr : (double) r;
        const double det = std::max (std::abs (kl), std::abs (kr));
        const double over = gainToDb (det + 1.0e-9) - threshold;

        double target = 0.0;                                     // gain change in dB, <= 0
        const double half = 0.5 * knee;
        if (knee > 0.0001 && over > -half && over < half)
            target = -slope * (over + half) * (over + half) / (2.0 * knee);
        else if (over >= half)
            target = -over * slope;

        grNow = gr.down (target);
        const double g = dbToGain (grNow) * makeup;
        const double wet = 1.0 + mix * (g - 1.0);
        double ol = l * wet, or_ = r * wet;
        if (listen > 0.0)
        {
            ol += listen * (kl - ol);
            or_ += listen * (kr - or_);
        }
        l = (float) ol;
        r = (float) or_;
    }

    double reading (int i) const noexcept override { return i == 0 ? -grNow : 0.0; }   // dB of reduction

private:
    std::array<KeyFilter, 2> key;
    Follower gr;
    double threshold = -18, slope = 0.75, knee = 6, makeup = 1, mix = 1, keyA = 1, listen = 0, bpm = 120, grNow = 0;
    bool keyOn = false;
};

// ------------------------------------------------------------------------- gate

namespace gatedef
{
enum { kThreshold, kRange, kRatio, kAttack, kHold, kRelease, kLookahead, kHysteresis, kKeyHpf, kKeyLpf,
       kDetector, kExpander, kRate, kDuty, kListen, kCount };

inline const Param params[] = {
    { "threshold", "Threshold", "dB", -80, 0, -40 },
    { "range", "Range", "dB", 0, 90, 60 },
    { "ratio", "Expander ratio", ":1", 1, 20, 2, kFloat, nullptr, true },
    { "attack", "Attack", "ms", 0.05f, 100, 1, kFloat, nullptr, true },
    { "hold", "Hold", "ms", 0, 500, 40 },
    { "release", "Release", "ms", 5, 2000, 120, kFloat, nullptr, true },
    { "lookahead", "Look-ahead", "ms", 0, 10, 2 },
    { "hysteresis", "Hysteresis", "dB", 0, 24, 4 },
    { "keyHpf", "Key high-pass", "Hz", 20, 2000, 20, kFloat, nullptr, true },
    { "keyLpf", "Key low-pass", "Hz", 500, 20000, 20000, kFloat, nullptr, true },
    { "detector", "Detector", "", 0, 1, 0, kChoice, "Peak|RMS" },
    { "expander", "Expander", "", 0, 1, 0, kToggle },
    { "rate", "Rhythm gate", "", 0, 6, 0, kChoice, "Off|1/1|1/2|1/4|1/8|1/8T|1/16" },
    { "duty", "Rhythm open time", "%", 5, 95, 50 },
    { "listen", "Listen to key", "", 0, 1, 0, kToggle },
};
static_assert (sizeof (params) / sizeof (params[0]) == kCount);

inline const Preset presets[] = {
    { "Quiet the room", "threshold=-48,range=18,expander=1,ratio=2,release=200" },
    { "Close between lines", "threshold=-42,range=40,attack=1,hold=120,release=180,hysteresis=6" },
    { "Tight drums", "threshold=-30,range=60,attack=0.2,hold=30,release=80,lookahead=1.5" },
    { "Guitar noise", "threshold=-55,range=50,hold=80,release=150" },
    { "Eighth-note chop", "rate=4,duty=50,range=60,attack=2,release=30,lookahead=0" },
};
}

class Gate : public FxBase<Gate>
{
public:
    explicit Gate (const TypeInfo& i) : FxBase (i) {}

    int latency() const noexcept override
    {
        return (int) std::lround (goal (gatedef::kLookahead) * 0.001 * sr);
    }
    int maxLatency() const noexcept override { return (int) std::ceil (0.010 * sr); }

    void onPrepare() override
    {
        for (auto& d : line) d.size (maxLatency());
        tap.prepare (sr);
        peak.times (sr, 0.5, 5.0);
        rmsCoeff = onePole (sr, 5.0);
    }

    void onReset() noexcept override
    {
        for (auto& d : line) d.clear();
        for (auto& f : key) f.reset();
        tap.snap (latency());
        peak.reset();
        square = 0.0;
        gain = 0.0;
        hold = 0;
        open = false;
        freePhase = 0.0;
    }

    void update() noexcept
    {
        using namespace gatedef;
        attack = onePole (sr, v (kAttack));
        release = onePole (sr, v (kRelease));
        holdSamples = (int) std::lround (v (kHold) * 0.001 * sr);
        floorGain = dbToGain (-v (kRange));
        hpOn = v (kKeyHpf) > 20.5f;
        lpOn = v (kKeyLpf) < sr * 0.475;
        const double rcH = 1.0 / (2.0 * kPi * v (kKeyHpf)), rcL = 1.0 / (2.0 * kPi * v (kKeyLpf));
        hpA = rcH / (rcH + 1.0 / sr);
        lpA = (1.0 / sr) / (rcL + 1.0 / sr);
    }

    void tick (float& l, float& r) noexcept
    {
        using namespace gatedef;
        double k[2] { l, r };
        for (int c = 0; c < 2; ++c)
        {
            auto& f = key[(size_t) c];
            const double h = f.highpass (k[c], hpA);
            if (hpOn) k[c] = h;
            const double lo = f.lowpass (k[c], lpA);
            if (lpOn) k[c] = lo;
        }
        const double rectified = std::max (std::abs (k[0]), std::abs (k[1]));
        const double p = peak.up (rectified);
        square = flush (rectified * rectified + rmsCoeff * (square - rectified * rectified));
        const double level = choice (kDetector) == 1 ? std::sqrt (std::max (0.0, square)) : p;
        const double levelDb = gainToDb (level + 1.0e-9);

        double target = 1.0;
        const int rate = choice (kRate);
        if (rate > 0)
        {
            const double cycle = beatsOfRate (rate - 1);
            double phase;
            if (transport.playing) phase = transport.beat / cycle;
            else
            {
                freePhase += transport.bpm / 60.0 / sr / cycle;
                phase = freePhase;
            }
            phase -= std::floor (phase);
            open = phase < v (kDuty) * 0.01;
            target = open ? 1.0 : floorGain;
        }
        else
        {
            const double openAt = v (kThreshold);
            if (! open)
            {
                if (levelDb >= openAt) { open = true; hold = holdSamples; }
            }
            else if (levelDb >= openAt - v (kHysteresis)) hold = holdSamples;
            else if (hold > 0) --hold;
            else open = false;

            if (! open)
            {
                target = floorGain;
                const double e = v (kExpander);
                if (e > 0.0)
                {
                    const double below = std::max (0.0, openAt - levelDb);
                    const double soft = dbToGain (-std::min ((double) v (kRange), below * (v (kRatio) - 1.0)));
                    target += e * (soft - target);
                }
            }
        }

        const double c = target > gain ? attack : release;
        gain = std::max (0.0, std::min (1.0, target + c * (gain - target)));

        tap.set (latency());
        line[0].push (l);
        line[1].push (r);
        double ol = tap.read (line[0]) * gain, or_ = tap.read (line[1]) * gain;
        tap.advance();
        const double listen = v (kListen);
        if (listen > 0.0)
        {
            ol += listen * (k[0] - ol);
            or_ += listen * (k[1] - or_);
        }
        l = (float) ol;
        r = (float) or_;
    }

    double reading (int i) const noexcept override
    {
        if (i == 0) return -gainToDb (std::max (1.0e-6, gain));      // dB of reduction
        if (i == 1) return open ? 1.0 : 0.0;
        return 0.0;
    }

private:
    std::array<Delay, 2> line;
    std::array<KeyFilter, 2> key;
    SwitchableTap tap;
    Follower peak;
    double rmsCoeff = 0, square = 0, gain = 0, attack = 0, release = 0, floorGain = 0, hpA = 1, lpA = 1, freePhase = 0;
    int hold = 0, holdSamples = 0;
    bool open = false, hpOn = false, lpOn = false;
};

// ------------------------------------------------------------------------- de-esser

namespace deessdef
{
enum { kFreq, kThreshold, kRange, kMode, kListen, kOut, kCount };

inline const Param params[] = {
    { "freq", "Frequency", "Hz", 2500, 11000, 6500, kFloat, nullptr, true },
    { "threshold", "Threshold", "dB", -60, 0, -28 },
    { "range", "Most reduction", "dB", 0, 24, 8 },
    { "mode", "Mode", "", 0, 1, 0, kChoice, "Highs only|Whole voice" },
    { "listen", "Listen to the band", "", 0, 1, 0, kToggle },
    { "output", "Output", "dB", -12, 12, 0 },
};
static_assert (sizeof (params) / sizeof (params[0]) == kCount);

inline const Preset presets[] = {
    { "Light", "threshold=-28,range=5" },
    { "Harsh mic", "freq=5500,threshold=-34,range=10" },
    { "Bright voice", "freq=7500,threshold=-30,range=8" },
};
}

class DeEsser : public FxBase<DeEsser>
{
public:
    explicit DeEsser (const TypeInfo& i) : FxBase (i) {}

    void onPrepare() override { env.times (sr, 0.8, 45.0); fade = 1.0 / (sr * kSwitchSeconds); }

    void onReset() noexcept override
    {
        for (auto& f : hp) f.reset();
        for (auto& f : shelf) f.reset();
        env.reset();
        reduction = 0.0;
        wide = choice (deessdef::kMode);
    }

    void update() noexcept
    {
        using namespace deessdef;
        hpC.highpass (sr, v (kFreq), 0.707);
        shelfC.highShelf (sr, v (kFreq), 0.707, -v (kRange));
        threshold = v (kThreshold);
        range = v (kRange);
        listen = v (kListen);
        out = dbToGain (v (kOut));
    }

    void tick (float& l, float& r) noexcept
    {
        const double bl = hp[0].run (hpC, l), br = hp[1].run (hpC, r);
        const double e = env.up (std::max (std::abs (bl), std::abs (br)));
        reduction = 0.0;
        if (range > 0.0 && e > 0.0)
            reduction = std::max (0.0, std::min (range, gainToDb (e) - threshold));
        const double k = range > 0.0 ? reduction / range : 0.0;
        const double g = dbToGain (-reduction);

        const double to = choice (deessdef::kMode);
        if (wide < to) wide = std::min (to, wide + fade);
        else if (wide > to) wide = std::max (to, wide - fade);

        const double sl = shelf[0].run (shelfC, l), sr_ = shelf[1].run (shelfC, r);
        double ol = (1.0 - wide) * (l + k * (sl - l)) + wide * l * g;
        double or_ = (1.0 - wide) * (r + k * (sr_ - r)) + wide * r * g;
        if (listen > 0.0)
        {
            ol += listen * (bl - ol);
            or_ += listen * (br - or_);
        }
        l = (float) (ol * out);
        r = (float) (or_ * out);
    }

    double reading (int i) const noexcept override { return i == 0 ? reduction : 0.0; }

private:
    SvfCoeffs hpC, shelfC;
    std::array<Svf, 2> hp, shelf;
    Follower env;
    double threshold = -28, range = 8, listen = 0, out = 1, reduction = 0, wide = 0, fade = 0.002;
};

} // namespace satfx
