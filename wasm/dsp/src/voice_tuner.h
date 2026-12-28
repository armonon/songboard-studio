// The premier tuning engine for one mono voice, as used by sat_tuner.cpp (the C interface) and
// fx_pitch.h (the rack module): LiveTracker -> NoteDecider -> SpliceShifter, following a key and
// scale. This repeats the Live / Lowest path of the plug-in's PremierVoice::run()
// (sattari-plugins-suite, plugins/auto-pitch/src/premier/PremierVoice.h at the pinned commit),
// without harmony feeds, vowel colour, formant controls or the Mix look-ahead.
// GPLv3, like the engine it wraps. prepare() allocates; nothing after it does.
#pragma once

#include <sattari_audio_core/premier/engine/SpliceShifter.h>
#include <sattari_audio_core/premier/notes/NoteDecider.h>
#include <sattari_audio_core/premier/notes/PitchTracker.h>
#include <plugins/auto-pitch/src/premier/PremierTargets.h>

#include <algorithm>
#include <cmath>
#include <cstdint>

namespace satvoice
{
namespace pm = sattari::premier;

struct Tuner
{
    static constexpr int kChunk = 128;      // the engine's scheduler block, and the browser's
    static constexpr int kFrames = 1024;

    struct FrameInfo { int64_t sample = 0; double period = 0; };
    struct Point { double cents = 0, sungMidi = pm::kNone, targetMidi = pm::kNone; };

    double sr = 48000.0;
    bool prepared = false;

    pm::notes::LiveTracker tracker;
    pm::notes::NoteDecider decider;
    pm::engine::SpliceShifter least { pm::engine::Quality::leastDelay };
    pm::engine::SpliceShifter live { pm::engine::Quality::lowDelay, false };

    // Wrapper fix 1 (see vendor/PROVENANCE.md): the engine's own reset() leaves some state
    // behind, so a second take after reset() came out different from the first. These are
    // copies taken straight after prepare(); reset copies them back. The vectors inside are the
    // same size on both sides, so copying them does not allocate.
    // Phase 1: only the tracker and the decider are kept as copies. Phase 0 measured that
    // restoring the decider alone removes the fault, and each shifter copy cost 1.5 MB.
    pm::notes::LiveTracker trackerAtStart;
    pm::notes::NoteDecider deciderAtStart;
    int modes = 3;                          // bit 0: Lowest is prepared, bit 1: Live is

    // Two target sets: the decider only re-chooses its held notes when the pointer changes.
    sattari::autopitch::KeyTargets targets[2];
    int targetIndex = 0;

    int key = 0, scale = 0, delay = 0, feel = 0;
    bool bypass = false;
    double amount = 1.0;        // 0..1, how much of the engine's correction is applied
    double speedMs = -1.0;      // below 0: the feel's own speed

    FrameInfo frames[kFrames];
    int64_t frameHead = 0, frameRead = 0, clock = 0;
    Point now;
    bool have = false;
    double heldPeriod = 0;

    pm::engine::SpliceShifter& shifter() noexcept { return delay == 0 ? least : live; }
    const pm::engine::SpliceShifter& shifter() const noexcept { return delay == 0 ? least : live; }

    static pm::notes::Controls controlsFor (int f) noexcept
    {
        if (f == 1) return pm::notes::Controls::liveNatural();
        if (f == 2) return pm::notes::Controls::hard();
        return pm::notes::Controls::liveDefault();
    }

    pm::notes::Controls controlsNow() const noexcept
    {
        pm::notes::Controls c = controlsFor (feel);
        if (speedMs >= 0.0) c.speedMs = speedMs;
        return c;
    }

    void applyTargets() noexcept
    {
        targetIndex = 1 - targetIndex;
        targets[targetIndex].set (scale, key, 0, -1);
        decider.setTargets (&targets[targetIndex]);
    }

#ifndef SAT_RESET_FROM_COPY
 #define SAT_RESET_FROM_COPY 3      // bit per part; only the diagnostic build changes this
#endif
    void clearHistory() noexcept
    {
        const pm::notes::Controls controls = decider.controls();
        if (SAT_RESET_FROM_COPY & 1) tracker = trackerAtStart; else tracker.reset();
        if (SAT_RESET_FROM_COPY & 2) decider = deciderAtStart; else decider.reset();
        if (modes & 1) least.reset();
        if (modes & 2) live.reset();
        decider.setControls (controls);
        decider.setTargets (&targets[targetIndex]);
        frameHead = frameRead = clock = 0;
        now = {};
        have = false;
        heldPeriod = 0;
    }

    void take (pm::PitchFrame f) noexcept
    {
        FrameInfo info { f.sample, 0.0 };
        if (std::isfinite (f.midi))
            info.period = sr / (440.0 * std::pow (2.0, (f.midi - 69.0) / 12.0));
        frames[(size_t) (frameHead++ % kFrames)] = info;
        pm::notes::TimedDecision d;
        if (! decider.push (f, d)) return;
        while (frameRead + 1 < frameHead && frames[(size_t) (frameRead % kFrames)].sample < d.sample)
            ++frameRead;
        now.cents = std::isfinite (d.decision.correctionCents) ? d.decision.correctionCents : 0.0;
        now.sungMidi = d.sungMidi;
        now.targetMidi = d.decision.target.midi;
        have = true;
    }

    void chunk (const float* in, float* out, int n) noexcept
    {
        double ratio[kChunk], period[kChunk];
        float voicing[kChunk], dry[kChunk];
        for (int i = 0; i < n; ++i)
        {
            const float x = in[i];
            dry[i] = x;
            tracker.process (&x, 1, [this] (const pm::PitchFrame& f) noexcept { take (f); });

            const Point p = have ? now : Point{};
            double cents = bypass ? 0.0 : std::clamp (p.cents, -2400.0, 2400.0) * amount;
            ratio[i] = cents == 0.0 ? 1.0 : std::exp2 (cents / 1200.0);
            // The shifter is told what the notes were measured with: voiced or not, and the
            // last known period through the gaps.
            if (std::isfinite (p.sungMidi))
                heldPeriod = sr / (440.0 * std::pow (2.0, (p.sungMidi - 69.0) / 12.0));
            voicing[i] = std::isfinite (p.sungMidi) ? 1.0f : 0.0f;
            period[i] = heldPeriod;
            ++clock;
        }
        const float* inputs[1] { dry };
        float* outputs[1] { out };
        shifter().process (inputs, outputs, n, ratio, voicing, period);
    }

    // Allocates. modes: bit 0 sizes Lowest, bit 1 Live; each costs about 1.5 MB.
    bool prepare (double sampleRate, int which)
    {
        modes = (which & 3) != 0 ? (which & 3) : 3;
        if ((modes & (1 << delay)) == 0) delay = (modes & 1) ? 0 : 1;
        sr = sampleRate > 0 ? sampleRate : 48000.0;
        // Fresh objects: preparing twice must give the same instrument as preparing once.
        tracker = pm::notes::LiveTracker();
        decider = pm::notes::NoteDecider();
        least = pm::engine::SpliceShifter (pm::engine::Quality::leastDelay);
        live = pm::engine::SpliceShifter (pm::engine::Quality::lowDelay, false);
        tracker.prepare (sr);
        targets[0].set (scale, key, 0, -1);
        targets[1].set (scale, key, 0, -1);
        targetIndex = 0;
        decider.prepare (sr, &targets[0], 0.0);
        decider.setControls (controlsNow());
        if (modes & 1) least.prepare (sr, kChunk, 1);
        if (modes & 2) live.prepare (sr, kChunk, 1);
        trackerAtStart = tracker;
        deciderAtStart = decider;
        clearHistory();
        prepared = true;
        return true;
    }
};
} // namespace satvoice

