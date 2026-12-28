// Echo, reverb, chorus, doubler.
//
// Echo follows the plug-in suite's EchoModule.h (GPLv3, commit be9116a3). Different here: a
// change of time crossfades from the old read point to the new one over 50 ms (the plug-in
// glides there, which sweeps the pitch hard on a large change); in
// ping-pong the input enters the left line only, so it also bounces with a mono voice; the
// output is not clipped.
//
// Reverb is written from scratch for this project (it does not use or copy juce::Reverb or
// Freeverb): pre-delay, four series all-passes per side, then an eight-line feedback delay
// network with a Hadamard feedback matrix, one high damping filter per line and slowly moving
// line lengths. The structure is the textbook one (Stautner and Puckette 1982; Jot and
// Chaigne 1991).
//
// Chorus and doubler are written from scratch. The doubler is not the plug-in's (which shifts
// pitch period by period): its two extra voices are slowly swept delays.
#pragma once

#include "fx_common.h"

namespace satfx
{

// ------------------------------------------------------------------------- echo

namespace echodef
{
enum { kSync, kDivision, kTime, kFeedback, kPingPong, kWidth, kTone, kDiffusion, kDuck, kMix, kOut, kCount };

inline const Param params[] = {
    { "sync", "Follow tempo", "", 0, 1, 1, kToggle },
    { "division", "Note length", "", 0, 8, 3, kChoice, "1/4|1/4 dot|1/4 trip|1/8|1/8 dot|1/8 trip|1/16|1/16 trip|1/32" },
    { "time", "Time", "ms", 10, 2000, 350, kFloat, nullptr, true },
    { "feedback", "Repeats", "", 0, 0.95f, 0.4f },
    { "pingPong", "Ping-pong", "", 0, 1, 0, kToggle },
    { "width", "Width", "", 0, 1, 1 },
    { "tone", "Tone", "", -1, 1, -0.2f },
    { "diffusion", "Smear", "", 0, 1, 0 },
    { "duck", "Duck under the input", "", 0, 1, 0 },
    { "mix", "Mix", "", 0, 1, 0.3f },
    { "output", "Output", "dB", -24, 12, 0 },
};
static_assert (sizeof (params) / sizeof (params[0]) == kCount);

inline const Preset presets[] = {
    { "Eighth notes", "division=3,feedback=0.35,mix=0.25" },
    { "Dotted bounce", "division=4,feedback=0.45,pingPong=1,mix=0.3" },
    { "Slapback", "sync=0,time=110,feedback=0.08,tone=-0.3,mix=0.25" },
    { "Dub tail", "division=1,feedback=0.75,tone=-0.6,diffusion=0.5,duck=0.5,mix=0.35" },
    { "Vocal throw", "division=0,feedback=0.5,duck=0.8,mix=0.4" },
};
}

class Echo : public FxBase<Echo>
{
public:
    explicit Echo (const TypeInfo& i) : FxBase (i) {}

    void onPrepare() override
    {
        longest = (int) std::ceil (sr * 4.6);        // a dotted quarter at 20 bpm
        for (auto& d : line) d.size (longest + 4);
        for (auto& d : smear) d.size ((int) std::ceil (sr * 0.007) + 4);
        smearLength = std::max (16, (int) std::ceil (sr * 0.007));
        duckEnv.times (sr, 5.0, 150.0);
        fadeLength = std::max (1, (int) (sr * 0.05));
    }

    void onReset() noexcept override
    {
        for (auto& d : line) d.clear();
        for (auto& d : smear) d.clear();
        lp = { 0.0f, 0.0f };
        duckEnv.reset();
        current = previous = 0.0;
        fading = 0;
    }

    void update() noexcept
    {
        using namespace echodef;
        bpm = transport.bpm;
        static const double beats[] = { 1.0, 1.5, 2.0 / 3.0, 0.5, 0.75, 1.0 / 3.0, 0.25, 1.0 / 6.0, 0.125 };
        const double free = goal (kTime) * 0.001 * sr;
        const double synced = beats[std::max (0, std::min (8, choice (kDivision)))] * 60.0 / bpm * sr;
        wanted = std::max (1.0, std::min ((double) longest, goal (kSync) > 0.5f ? synced : free));
        out = (float) dbToGain (v (kOut));
    }

    void tick (float& l, float& r) noexcept
    {
        using namespace echodef;
        if (transport.bpm != bpm) update();
        if (current <= 0.0) current = wanted;
        else if (fading == 0 && std::abs (wanted - current) > 0.5)
        {
            previous = current;
            current = wanted;
            fading = fadeLength;
        }

        const float fb = v (kFeedback), pp = v (kPingPong), tone = v (kTone);
        const float diffusion = v (kDiffusion), mix = v (kMix);
        float delayed[2] { line[0].readLinear (current - 1.0), line[1].readLinear (current - 1.0) };
        if (fading > 0)
        {
            const float a = (float) fading-- / (float) fadeLength;
            for (int c = 0; c < 2; ++c)
                delayed[c] += a * (line[(size_t) c].readLinear (previous - 1.0) - delayed[c]);
        }
        const float duck = 1.0f - v (kDuck) * std::min (1.0f, (float) duckEnv.up (std::max (std::abs (l), std::abs (r))) * 4.0f);

        const float coeff = 0.5f - 0.45f * tone;
        const float g = 0.7f * diffusion;
        const float smeared = std::min (1.0f, diffusion * 20.0f);
        const float in[2] { l + pp * (0.5f * (l + r) - l), r * (1.0f - pp) };
        for (int c = 0; c < 2; ++c)
        {
            float loop = delayed[c] + pp * (delayed[1 - c] - delayed[c]);
            lp[(size_t) c] = flush (lp[(size_t) c] + coeff * (loop - lp[(size_t) c]));
            const float low = lp[(size_t) c], high = loop - low;
            loop += std::max (0.0f, -tone) * (low - loop) + std::max (0.0f, tone) * high;

            const float held = smear[(size_t) c].read (smearLength - 1);
            const float passed = -g * loop + held;
            smear[(size_t) c].push (loop + g * passed);
            loop += smeared * (passed - loop);

            line[(size_t) c].push (in[c] + std::max (-4.0f, std::min (4.0f, loop * fb)));
        }

        const float mid = 0.5f * (delayed[0] + delayed[1]);
        const float side = 0.5f * (delayed[0] - delayed[1]) * v (kWidth);
        l = (l * (1.0f - mix) + (mid + side) * duck * mix) * out;
        r = (r * (1.0f - mix) + (mid - side) * duck * mix) * out;
    }

private:
    std::array<Delay, 2> line, smear;
    std::array<float, 2> lp {};
    Follower duckEnv;
    double wanted = 1, current = 0, previous = 0, bpm = 120;
    int longest = 1, smearLength = 16, fadeLength = 1, fading = 0;
    float out = 1.0f;
};

// ------------------------------------------------------------------------- reverb

namespace revdef
{
enum { kDecay, kSize, kPreDelay, kDamping, kLowCut, kDiffusion, kModulation, kWidth, kMix, kOut, kCount };

inline const Param params[] = {
    { "decay", "Decay time", "s", 0.2f, 12, 1.8f, kFloat, nullptr, true },
    { "size", "Size", "", 0, 1, 0.5f },
    { "preDelay", "Pre-delay", "ms", 0, 200, 15 },
    { "damping", "Damping frequency", "Hz", 1000, 18000, 7000, kFloat, nullptr, true },
    { "lowCut", "Low cut", "Hz", 20, 800, 120, kFloat, nullptr, true },
    { "diffusion", "Diffusion", "", 0, 1, 0.7f },
    { "modulation", "Movement", "", 0, 1, 0.3f },
    { "width", "Width", "", 0, 1, 1 },
    { "mix", "Mix", "", 0, 1, 0.25f },
    { "output", "Output", "dB", -24, 12, 0 },
};
static_assert (sizeof (params) / sizeof (params[0]) == kCount);

inline const Preset presets[] = {
    { "Small room", "decay=0.6,size=0.15,preDelay=4,damping=8000,mix=0.18" },
    { "Vocal plate", "decay=1.6,size=0.35,preDelay=25,damping=9500,lowCut=200,diffusion=0.85,mix=0.22" },
    { "Warm hall", "decay=2.8,size=0.7,preDelay=30,damping=5000,mix=0.28" },
    { "Large hall", "decay=5,size=1,preDelay=45,damping=4500,lowCut=150,modulation=0.45,mix=0.3" },
    { "Drum room", "decay=0.9,size=0.3,preDelay=0,damping=6000,lowCut=180,mix=0.2" },
};

inline constexpr int kLines = 8, kStages = 4;
inline constexpr double kLineMs[kLines] = { 31.3, 37.9, 43.1, 47.9, 53.7, 61.3, 68.9, 79.3 };
inline constexpr double kStageMs[2][kStages] = { { 4.7, 3.6, 12.7, 9.3 }, { 5.1, 3.3, 11.9, 9.9 } };
}

class Reverb : public FxBase<Reverb>
{
public:
    explicit Reverb (const TypeInfo& i) : FxBase (i) {}

    void onPrepare() override
    {
        using namespace revdef;
        for (int i = 0; i < kLines; ++i)
            line[(size_t) i].size ((int) std::ceil (sr * kLineMs[i] * 0.001 * 1.6) + (int) (sr * 0.001) + 8);
        for (int c = 0; c < 2; ++c)
        {
            pre[(size_t) c].size ((int) std::ceil (sr * 0.2) + 8);
            for (int s = 0; s < kStages; ++s)
            {
                stageLength[c][s] = std::max (2, (int) std::lround (sr * kStageMs[c][s] * 0.001));
                stage[(size_t) c][(size_t) s].size (stageLength[c][s] + 4);
            }
        }
        for (int i = 0; i < kLines; ++i)
        {
            const double w = 2.0 * kPi * (0.31 + 0.13 * i) / sr;
            turnC[(size_t) i] = std::cos (w);
            turnS[(size_t) i] = std::sin (w);
        }
        glide = onePole (sr, 120.0);
    }

    void onReset() noexcept override
    {
        for (auto& d : line) d.clear();
        for (auto& d : pre) d.clear();
        for (auto& c : stage) for (auto& d : c) d.clear();
        for (auto& f : cut) f.reset();
        for (int i = 0; i < revdef::kLines; ++i)
        {
            lfoC[(size_t) i] = std::cos (i * kPi / 4.0);
            lfoS[(size_t) i] = std::sin (i * kPi / 4.0);
        }
        for (auto& f : damp) f.reset();
        counter = 0;
        scale = preSamples = -1.0;
    }

    void update() noexcept
    {
        using namespace revdef;
        wantedScale = 0.4 + 1.2 * v (kSize);
        wantedPre = std::max (1.0, v (kPreDelay) * 0.001 * sr);
        // Second order, so that below the damping frequency the loop loses next to nothing and
        // the decay there is the time that was set.
        dampC.lowpass (sr, v (kDamping), 0.707);
        if (v (kDamping) >= 17900.0f) { dampC.m0 = 1.0; dampC.m1 = dampC.m2 = 0.0; }   // fully open: off
        cutC.highpass (sr, v (kLowCut), 0.707);
        out = (float) dbToGain (v (kOut));
        decayDirty = true;
    }

    void tick (float& l, float& r) noexcept
    {
        using namespace revdef;
        if (scale < 0.0) { scale = wantedScale; preSamples = wantedPre; decayDirty = true; }
        if (scale != wantedScale)
        {
            scale = wantedScale + glide * (scale - wantedScale);
            if (std::abs (scale - wantedScale) < 1.0e-6) scale = wantedScale;
            decayDirty = true;
        }
        if (preSamples != wantedPre)
        {
            preSamples = wantedPre + glide * (preSamples - wantedPre);
            if (std::abs (preSamples - wantedPre) < 1.0e-3) preSamples = wantedPre;
        }
        if (decayDirty) solveDecay();

        const float g = 0.75f * v (kDiffusion);
        float fed[2] { l, r };
        for (int c = 0; c < 2; ++c)
        {
            pre[(size_t) c].push (fed[c]);
            float x = pre[(size_t) c].readLinear (preSamples);
            for (int s = 0; s < kStages; ++s)
            {
                Delay& d = stage[(size_t) c][(size_t) s];
                const float held = d.read (stageLength[c][s] - 1);
                const float y = held - g * x;
                d.push (x + g * y);
                x = y;
            }
            fed[c] = x;
        }

        const double depth = v (kModulation) * 0.00035 * sr;
        float y[kLines];
        for (int i = 0; i < kLines; ++i)
        {
            const size_t k = (size_t) i;
            const double c = lfoC[k] * turnC[k] - lfoS[k] * turnS[k];
            lfoS[k] = lfoS[k] * turnC[k] + lfoC[k] * turnS[k];
            lfoC[k] = c;
            y[i] = line[k].readCubic (length[k] + depth * lfoS[k] - 1.0);
        }
        if (++counter >= 1024)     // keep the oscillators on the unit circle
        {
            counter = 0;
            for (int i = 0; i < kLines; ++i)
            {
                const size_t k = (size_t) i;
                const double n = 1.0 / std::sqrt (lfoC[k] * lfoC[k] + lfoS[k] * lfoS[k]);
                lfoC[k] *= n;
                lfoS[k] *= n;
            }
        }

        float wetL = 0.0f, wetR = 0.0f;
        float m[kLines];
        for (int i = 0; i < kLines; ++i)
        {
            wetL += (i & 1) ? -y[i] : y[i];
            wetR += (i & 2) ? -y[i] : y[i];
            const size_t k = (size_t) i;
            m[i] = (float) (damp[k].run (dampC, y[i]) * gain[k]);
        }
        for (int step = 1; step < kLines; step <<= 1)        // Hadamard
            for (int i = 0; i < kLines; i += step << 1)
                for (int j = i; j < i + step; ++j)
                {
                    const float a = m[j], b = m[j + step];
                    m[j] = a + b;
                    m[j + step] = a - b;
                }
        for (int i = 0; i < kLines; ++i)
            line[(size_t) i].push (fed[i & 1] * inGain + m[i] * 0.35355339f);

        wetL = wetL * 0.5f + 0.25f * fed[0];
        wetR = wetR * 0.5f + 0.25f * fed[1];
        wetL = (float) cut[0].run (cutC, wetL);
        wetR = (float) cut[1].run (cutC, wetR);
        const float mid = 0.5f * (wetL + wetR), side = 0.5f * (wetL - wetR) * v (kWidth);
        const float mix = v (kMix);
        l = (l * (1.0f - mix) + (mid + side) * mix) * out;
        r = (r * (1.0f - mix) + (mid - side) * mix) * out;
    }

private:
    void solveDecay() noexcept
    {
        using namespace revdef;
        const double k = -3.0 * std::log (10.0) / (sr * v (kDecay));   // -60 dB after `decay` seconds
        double mean = 0.0;
        for (int i = 0; i < kLines; ++i)
        {
            const double exact = kLineMs[i] * 0.001 * sr * scale;
            // Whole samples once the size has settled: reading between samples dulls every pass.
            length[(size_t) i] = scale == wantedScale ? std::round (exact) : exact;
            gain[(size_t) i] = std::exp (k * length[(size_t) i]);
            mean += length[(size_t) i] / kLines;
        }
        inGain = (float) (0.7 * std::sqrt (1.0 - std::exp (2.0 * k * mean)));   // about level whatever the decay
        decayDirty = false;
    }

    std::array<Delay, revdef::kLines> line;
    std::array<Delay, 2> pre;
    std::array<std::array<Delay, revdef::kStages>, 2> stage;
    int stageLength[2][revdef::kStages] {};
    std::array<double, revdef::kLines> length {}, gain {}, lfoC {}, lfoS {}, turnC {}, turnS {};
    std::array<Svf, 2> cut;
    std::array<Svf, revdef::kLines> damp;
    SvfCoeffs cutC, dampC;
    double wantedScale = 1, scale = -1, wantedPre = 1, preSamples = -1, glide = 0;
    float inGain = 0.5f, out = 1.0f;
    int counter = 0;
    bool decayDirty = true;
};

// ------------------------------------------------------------------------- chorus

namespace chorusdef
{
enum { kRate, kDepth, kDelay, kWidth, kMix, kOut, kCount };

inline const Param params[] = {
    { "rate", "Speed", "Hz", 0.05f, 5, 0.8f, kFloat, nullptr, true },
    { "depth", "Depth", "ms", 0, 8, 2.5f },
    { "delay", "Delay", "ms", 3, 30, 12 },
    { "width", "Width", "", 0, 1, 1 },
    { "mix", "Mix", "", 0, 1, 0.5f },
    { "output", "Output", "dB", -24, 12, 0 },
};
static_assert (sizeof (params) / sizeof (params[0]) == kCount);

inline const Preset presets[] = {
    { "Gentle", "rate=0.5,depth=1.8,mix=0.35" },
    { "Wide", "rate=0.8,depth=3,delay=15,width=1,mix=0.5" },
    { "Wobble", "rate=3,depth=2,delay=6,mix=0.6" },
};
}

class Chorus : public FxBase<Chorus>
{
public:
    explicit Chorus (const TypeInfo& i) : FxBase (i) {}

    void onPrepare() override
    {
        for (auto& d : line) d.size ((int) std::ceil (sr * 0.045) + 8);
        ease = 1.0 - onePole (sr, 80.0);
    }

    void onReset() noexcept override
    {
        for (auto& d : line) d.clear();
        phase = 0.0;
        delayTime.snap (goal (chorusdef::kDelay));
    }

    void update() noexcept { out = (float) dbToGain (v (chorusdef::kOut)); }

    void tick (float& l, float& r) noexcept
    {
        using namespace chorusdef;
        line[0].push (l);
        line[1].push (r);
        phase += v (kRate) / sr;
        if (phase >= 1.0) phase -= 1.0;
        const double ms = delayTime.step (goal (kDelay), ease);
        const double base = ms * 0.001 * sr, depth = std::min ((double) v (kDepth), ms - 1.0) * 0.001 * sr;
        const double a = 2.0 * kPi * phase;
        const float wl = line[0].readCubic (base + depth * std::sin (a));
        const float wr = line[1].readCubic (base + depth * std::sin (a + 0.5 * kPi * v (kWidth)));
        const float mix = v (kMix);
        l = (l * (1.0f - mix) + wl * mix) * out;
        r = (r * (1.0f - mix) + wr * mix) * out;
    }

private:
    std::array<Delay, 2> line;
    Glide delayTime;
    double phase = 0.0, ease = 0.001;
    float out = 1.0f;
};

// ------------------------------------------------------------------------- doubler

namespace doubledef
{
enum { kDetune, kTiming, kDrift, kWidth, kLevel, kOut, kCount };

inline const Param params[] = {
    { "detune", "Detune", "cents", 0, 30, 12 },
    { "timing", "Timing", "ms", 3, 45, 18 },
    { "drift", "Drift", "", 0, 1, 0.4f },
    { "width", "Width", "", 0, 1, 0.85f },
    { "level", "Doubles", "", 0, 1, 0.7f },
    { "output", "Output", "dB", -24, 12, 0 },
};
static_assert (sizeof (params) / sizeof (params[0]) == kCount);

inline const Preset presets[] = {
    { "Subtle", "detune=7,timing=14,drift=0.25,level=0.5" },
    { "Two takes", "detune=12,timing=22,drift=0.5,width=1,level=0.75" },
    { "Loose crowd", "detune=22,timing=35,drift=0.9,width=1,level=0.8" },
};
}

class Doubler : public FxBase<Doubler>
{
public:
    explicit Doubler (const TypeInfo& i) : FxBase (i) {}

    void onPrepare() override
    {
        line.size ((int) std::ceil (sr * 0.12) + 8);
        ease = 1.0 - onePole (sr, 150.0);
    }

    void onReset() noexcept override
    {
        line.clear();
        voices = {};
        voices[0].seed = 0x1234abcdu;
        voices[1].seed = 0x7f3e2a11u;
        voices[1].phase = 0.37;
        timing.snap (goal (doubledef::kTiming));
    }

    void update() noexcept
    {
        using namespace doubledef;
        const double angle = 0.25 * kPi * (1.0 - v (kWidth));
        near_ = (float) std::cos (angle);
        far_ = (float) std::sin (angle);
        out = (float) dbToGain (v (kOut));
    }

    void tick (float& l, float& r) noexcept
    {
        using namespace doubledef;
        line.push (0.5f * (l + r));
        const double bend = std::pow (2.0, v (kDetune) / 1200.0) - 1.0;
        float voice[2];
        const double ms = timing.step (goal (kTiming), ease * 0.5);
        for (int i = 0; i < 2; ++i)
        {
            Voice& w = voices[(size_t) i];
            const double hz = i == 0 ? 0.6 : 0.47;
            w.phase += hz / sr;
            if (w.phase >= 1.0) w.phase -= 1.0;
            if (--w.countdown <= 0)
            {
                w.target = random (w) * 2.0 - 1.0;
                w.countdown = (int) (sr * (0.35 + 0.3 * random (w)));
            }
            w.first += ease * (w.target - w.first);
            w.second += ease * (w.first - w.second);
            const double sweep = bend / (2.0 * kPi * hz) * sr;      // peak pitch bend = detune
            const double base = ms * 0.001 * sr * (i == 0 ? 1.0 : 1.28);
            const double wander = v (kDrift) * 0.003 * sr * (w.second + 1.0);
            voice[i] = line.readCubic (1.0 + base + sweep * (1.0 + std::sin (2.0 * kPi * w.phase)) + wander);
        }
        const float level = v (kLevel);
        l = (l + level * (near_ * voice[0] + far_ * voice[1])) * out;
        r = (r + level * (far_ * voice[0] + near_ * voice[1])) * out;
    }

private:
    struct Voice
    {
        double phase = 0.0, target = 0.0, first = 0.0, second = 0.0;
        int countdown = 0;
        std::uint32_t seed = 1;
    };
    static double random (Voice& w) noexcept
    {
        w.seed = w.seed * 1664525u + 1013904223u;
        return w.seed / 4294967296.0;
    }

    Delay line;
    Glide timing;
    std::array<Voice, 2> voices;
    double ease = 0.001;
    float near_ = 1.0f, far_ = 0.0f, out = 1.0f;
};

} // namespace satfx
