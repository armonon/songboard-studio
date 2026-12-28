// Auto Pitch as a rack effect: the voice is moved onto the notes of a key, by the premier tuning
// engine (voice_tuner.h). The engine follows one voice, so the two sides are summed to mono and
// the tuned voice comes out on both. With Lowest the delay is short enough to sing through.
#pragma once

#include "fx_common.h"
#include "voice_tuner.h"

namespace satfx
{

namespace pitchdef
{
enum { kKey, kScale, kAmount, kSpeed, kDelay };

// "Scale" is in the order of the engine's table (LegacyScales.h).
inline constexpr Param params[] = {
    { "key", "Key", "", 0, 11, 0, kChoice, "C|C#|D|Eb|E|F|F#|G|Ab|A|Bb|B" },
    { "scale", "Scale", "", 0, 12, 0, kChoice,
      "Major|Minor|Chromatic|Dorian|Phrygian|Lydian|Mixolydian|Locrian|Harmonic minor|Melodic minor|Major pentatonic|Minor pentatonic|Blues" },
    { "amount", "Amount", "%", 0, 100, 100 },
    { "speed", "Speed", "ms", 0, 200, 3 },
    { "delay", "Delay", "", 0, 1, 0, kChoice, "Lowest|Live" },
};

inline constexpr Preset presets[] = {
    { "Firm", "amount=100,speed=3" },
    { "Gentle", "amount=70,speed=40" },
    { "Hard", "amount=100,speed=0" },
};
} // namespace pitchdef

class AutoPitch final : public FxBase<AutoPitch>
{
public:
    using FxBase::FxBase;

    // The delay of the setting asked for, at once, so a host can line tracks up before the change.
    int latency() const noexcept override
    {
        if (! tuner.prepared) return 0;
        return choice (pitchdef::kDelay) == 0 ? tuner.least.latencySamples() : tuner.live.latencySamples();
    }

    // The note being sung, the note it is moved to (both MIDI, fractional; NaN when there is
    // none), the correction in cents and the number of splices so far.
    double reading (int i) const noexcept override
    {
        if (i == 0) return tuner.have ? tuner.now.sungMidi : satvoice::pm::kNone;
        if (i == 1) return tuner.have ? tuner.now.targetMidi : satvoice::pm::kNone;
        if (i == 2) return tuner.have ? tuner.now.cents * tuner.amount : 0.0;
        if (i == 3) return tuner.prepared ? (double) tuner.shifter().spliceCount() : 0.0;
        return 0.0;
    }

    void update() noexcept
    {
        tuner.amount = v (pitchdef::kAmount) / 100.0;
        const double speed = v (pitchdef::kSpeed);
        if (speed != tuner.speedMs)
        {
            tuner.speedMs = speed;
            tuner.decider.setControls (tuner.controlsNow());
        }
        const int key = choice (pitchdef::kKey), scale = choice (pitchdef::kScale);
        if (key != tuner.key || scale != tuner.scale)
        {
            tuner.key = key;
            tuner.scale = scale;
            tuner.applyTargets();
        }
    }

    void tick (float& l, float& r) noexcept
    {
        const float x = 0.5f * (l + r);
        float y = 0.0f;
        tuner.chunk (&x, &y, 1);

        // Changing Delay empties the shifter it moves to. So: fade out, change, wait for the new
        // one to have audio to give, fade in.
        const float step = 1.0f / (float) std::max (1.0, sr * kSwitchSeconds);
        const int delay = choice (pitchdef::kDelay);
        if (delay != tuner.delay)
        {
            gain = std::max (0.0f, gain - step);
            if (gain == 0.0f)
            {
                tuner.delay = delay;
                tuner.shifter().reset();
                wait = tuner.shifter().latencySamples() + (int) (sr * kSwitchSeconds);
            }
        }
        else if (wait > 0) --wait;
        else gain = std::min (1.0f, gain + step);
        l = r = y * gain;
    }

protected:
    void onPrepare() override
    {
        tuner.key = choice (pitchdef::kKey);
        tuner.scale = choice (pitchdef::kScale);
        tuner.delay = choice (pitchdef::kDelay);
        tuner.speedMs = goal (pitchdef::kSpeed);
        tuner.prepare (sr, 3);      // both delays, so Delay can change without allocating
    }
    void onReset() noexcept override
    {
        tuner.delay = choice (pitchdef::kDelay);
        gain = 1.0f;
        wait = 0;
        if (tuner.prepared) tuner.clearHistory();
    }
    int maxLatency() const noexcept override
    {
        return std::max (tuner.least.latencySamples(), tuner.live.latencySamples());
    }

private:
    satvoice::Tuner tuner;
    float gain = 1.0f;
    int wait = 0;
};

} // namespace satfx
