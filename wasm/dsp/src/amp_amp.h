// Amp: an analogue-style guitar amplifier from our own DSP (chat C2). No amp-modelling code and
// no capture of a real amplifier is used; it is a generic valve-amp shape, not a model of any
// product.
//
// One channel: an amp is mono. The two sides are averaged on the way in and the result goes to
// both sides.
//
// Everything that bends the signal runs at 8 times the sample rate (amp_oversample.h):
//
//   tight (high-pass) -> stage 1 -> [coupling, roll-off -> stage 2] -> [... -> stage 3]
//     -> tone stack (amp_tonestack.h) -> power stage
//
// and then, at the base rate: Bright (a high shelf), a 20 Hz high-pass, Output.
//
// A stage is  y = -(tanh (u + b) - tanh (b)),  u = drive * x: a soft, lopsided curve, turned
// over as a valve stage turns the signal over. Each stage is computed from the curve's
// antiderivative,  (F (u1) - F (u0)) / (u1 - u0)  with  F (u) = ln cosh (u + b) - u tanh (b),
// which is the curve averaged over the straight line between two samples. That takes out most
// of what would otherwise fold back from above the oversampled rate (first-order antiderivative
// anti-aliasing: Parker, Zavalishin and Le Bivic, "Reducing the aliasing of nonlinear
// waveshaping using continuous-time convolution", DAFx-16; written here from the method).
// It also delays each stage by half an oversampled sample: under a quarter of a base sample
// for four stages, not reported in latency().
//
// Latency: 32 samples at any sample rate.
#pragma once

#include "amp_oversample.h"
#include "amp_tonestack.h"
#include "fx_common.h"

namespace satfx
{

namespace ampdef
{
enum { kVoice, kGain, kBass, kMiddle, kTreble, kBright, kOut, kCount };

inline const Param params[] = {
    { "voice", "Amp", "", 0, 3, 0, kChoice, "Clean|Crunch|Lead|Bass" },
    { "gain", "Gain", "", 0, 10, 4 },
    { "bass", "Bass", "", 0, 10, 5 },
    { "middle", "Middle", "", 0, 10, 5 },
    { "treble", "Treble", "", 0, 10, 5 },
    { "bright", "Bright", "", 0, 10, 5 },
    { "output", "Output", "dB", -24, 12, 0 },
};
static_assert (sizeof (params) / sizeof (params[0]) == kCount);

inline const Preset presets[] = {
    { "Clean", "voice=0,gain=4,bass=5,middle=5,treble=6,bright=6" },
    { "Crunch", "voice=1,gain=5,bass=5,middle=6,treble=6,bright=5" },
    { "Lead", "voice=2,gain=6,bass=4,middle=7,treble=6,bright=5" },
    { "Bass", "voice=3,gain=4,bass=6,middle=5,treble=4,bright=4" },
};

constexpr int kMaxStages = 3;

// What makes the four amps differ. Part values are ordinary ones for this kind of circuit.
struct Voice
{
    int stages;                          // preamp stages
    double gainLowDb, gainHighDb;        // the Gain knob, 0 to 10, as drive into stage 1
    double stageDb[kMaxStages];          // drive into stages 2 and 3 (index 1, 2)
    double bias[kMaxStages];             // how lopsided each stage is
    double tightHz;                      // high-pass in front of stage 1
    double coupleHz, rollHz;             // between stages: high-pass and low-pass
    satamp::StackParts stack;
    double powerDb, powerBias;           // drive into the power stage
    double trimDb;                       // evens out the level between the four
    double homeGain, quieterPerStep;     // past its own Gain setting the output is turned down by this many dB a step
};

inline const Voice voices[4] = {
    // Clean: one stage, a scooped stack, a power stage with room.
    { 1, -8.0, 22.0, { 0, 0, 0 }, { 0.20, 0, 0 }, 60.0, 30.0, 12000.0,
      { 250e3, 250e3, 10e3, 100e3, 250e-12, 100e-9, 47e-9 }, 18.0, 0.05, 0.0, 4.0, 1.0 },
    // Crunch: two stages, a stack with more middle.
    { 2, -6.0, 30.0, { 0, 10.0, 0 }, { 0.25, 0.15, 0 }, 110.0, 45.0, 9000.0,
      { 220e3, 1e6, 22e3, 33e3, 470e-12, 22e-9, 22e-9 }, 12.0, 0.05, -13.0, 5.0, 0.4 },
    // Lead: three stages, tighter low end.
    { 3, -6.0, 34.0, { 0, 14.0, 10.0 }, { 0.25, 0.15, 0.10 }, 160.0, 70.0, 7500.0,
      { 220e3, 1e6, 22e3, 33e3, 470e-12, 22e-9, 22e-9 }, 10.0, 0.03, -16.5, 6.0, 0.1 },
    // Bass: one stage, low end kept, plenty of room.
    { 1, -10.0, 18.0, { 0, 0, 0 }, { 0.12, 0, 0 }, 25.0, 15.0, 9000.0,
      { 250e3, 1e6, 25e3, 56e3, 250e-12, 20e-9, 20e-9 }, 14.0, 0.02, 4.0, 4.0, 1.0 },
};
}

class Amp : public FxBase<Amp>
{
public:
    explicit Amp (const TypeInfo& i) : FxBase (i) {}

    int latency() const noexcept override { return satamp::Oversampler::kLatency; }

    // For the checks only: 0 switches the antiderivative method off, to measure what it buys.
    void setAntialias (bool on) noexcept { antialias = on; }

    void onPrepare() override
    {
        os.prepare();
        overRate = sr * satamp::Oversampler::kFactor;
        voiceStep = 1.0f / (float) std::max (1.0, sr * kSwitchSeconds);
        dcC.highpass (sr, 20.0, 0.707);
    }

    void onReset() noexcept override
    {
        os.reset();
        stack.reset();
        bright.reset();
        dc.reset();
        tight = 0.0;
        for (int k = 0; k < ampdef::kMaxStages + 1; ++k) { last[k] = 0.0; lastF[k] = 0.0; }
        for (int k = 0; k < ampdef::kMaxStages; ++k) couple[k] = roll[k] = 0.0;
        active = choice (ampdef::kVoice);
        voiceGain = 1.0f;
        fresh = true;
        configure();
    }

    void update() noexcept
    {
        using namespace ampdef;
        const Voice& vo = voices[active];
        drive[0] = dbToGain (vo.gainLowDb + (vo.gainHighDb - vo.gainLowDb) * v (kGain) / 10.0);
        stack.design (overRate, vo.stack, v (kTreble) / 10.0, v (kMiddle) / 10.0, v (kBass) / 10.0);
        brightC.highShelf (sr, 3200.0, 0.707, 1.5 * (v (kBright) - 5.0));
        // Every stage turns the signal over; the output is turned back so it is never upside down.
        out = dbToGain (v (kOut) + vo.trimDb - vo.quieterPerStep * (v (kGain) - vo.homeGain)) * ((vo.stages + 1) % 2 == 0 ? 1.0 : -1.0);
    }

    void tick (float& l, float& r) noexcept
    {
        // Another amp was chosen: down to silence in 10 ms, change, back up in 10 ms.
        const int wanted = choice (ampdef::kVoice);
        if (fresh)
        {
            // Whatever was chosen before the first sample is simply there: nothing to fade from.
            fresh = false;
            if (wanted != active) { active = wanted; configure(); update(); }
        }
        if (wanted != active)
        {
            voiceGain -= voiceStep;
            if (voiceGain <= 0.0f)
            {
                voiceGain = 0.0f;
                active = wanted;
                configure();
                update();
            }
        }
        else if (voiceGain < 1.0f) voiceGain = std::min (1.0f, voiceGain + voiceStep);

        const float x = 0.5f * (l + r);
        const float shaped = os.run (x, [this] (float u) noexcept { return (float) inner ((double) u); });
        double y = bright.run (brightC, (double) shaped);
        y = dc.run (dcC, y);
        l = r = (float) (y * out) * voiceGain;
    }

private:
    // The fixed parts of the chosen amp.
    void configure() noexcept
    {
        const ampdef::Voice& vo = ampdef::voices[active];
        stages = vo.stages;
        const auto pole = [this] (double hz) { return 1.0 - std::exp (-2.0 * kPi * hz / overRate); };
        tightA = pole (vo.tightHz);
        coupleA = pole (vo.coupleHz);
        rollA = pole (vo.rollHz);
        for (int k = 0; k < ampdef::kMaxStages; ++k)
        {
            if (k > 0) drive[k] = dbToGain (vo.stageDb[k]);
            bias[k] = vo.bias[k];
        }
        drive[ampdef::kMaxStages] = dbToGain (vo.powerDb);
        bias[ampdef::kMaxStages] = vo.powerBias;
        for (int k = 0; k <= ampdef::kMaxStages; ++k)
        {
            tanhBias[k] = std::tanh (bias[k]);
            lastF[k] = antiderivative (last[k], k);
        }
    }

    // ln cosh (u + b) - u tanh (b), without overflow: ln cosh (a) = |a| + ln (1 + e^(-2|a|)) - ln 2.
    double antiderivative (double u, int k) const noexcept
    {
        const double a = std::abs (u + bias[k]);
        // Past 20 the logarithm adds less than 1e-17: left out, which also keeps exp() away from
        // the very small numbers that are slow.
        return (a < 20.0 ? a + std::log1p (std::exp (-2.0 * a)) : a) - u * tanhBias[k];
    }

    // One stage, turned over. `k` is the stage; the power stage is kMaxStages.
    double stage (double u, int k) noexcept
    {
        double y;
        if (! antialias) y = std::tanh (u + bias[k]) - tanhBias[k];
        else
        {
            const double f = antiderivative (u, k), step = u - last[k];
            // Nearly no movement: the curve at the point between the two is the same thing to
            // within step squared, and the division would lose its digits.
            if (std::abs (step) < 1.0e-5 * (1.0 + std::abs (u)))
                y = std::tanh (0.5 * (u + last[k]) + bias[k]) - tanhBias[k];
            else
                y = (f - lastF[k]) / step;
            last[k] = u;
            lastF[k] = f;
        }
        return -y;
    }

    // One sample at the oversampled rate.
    double inner (double x) noexcept
    {
        tight = flush (tight + tightA * (x - tight));
        double y = stage (drive[0] * (x - tight), 0);
        for (int k = 1; k < stages; ++k)
        {
            couple[k] = flush (couple[k] + coupleA * (y - couple[k]));
            roll[k] = flush (roll[k] + rollA * ((y - couple[k]) - roll[k]));
            y = stage (drive[k] * roll[k], k);
        }
        y = stack.run (y);
        return stage (drive[ampdef::kMaxStages] * y, ampdef::kMaxStages);
    }

    satamp::Oversampler os;
    satamp::ToneStack stack;
    Svf bright, dc;
    SvfCoeffs brightC, dcC;
    double overRate = 384000.0;
    double tight = 0.0, tightA = 0.0, coupleA = 0.0, rollA = 0.0;
    double couple[ampdef::kMaxStages] {}, roll[ampdef::kMaxStages] {};
    double drive[ampdef::kMaxStages + 1] { 1, 1, 1, 1 }, bias[ampdef::kMaxStages + 1] {}, tanhBias[ampdef::kMaxStages + 1] {};
    double last[ampdef::kMaxStages + 1] {}, lastF[ampdef::kMaxStages + 1] {};
    double out = 1.0;
    int stages = 1, active = 0;
    float voiceGain = 1.0f, voiceStep = 0.01f;
    bool antialias = true, fresh = true;
};

} // namespace satfx
