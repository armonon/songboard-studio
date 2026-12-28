// Model: plays a user's own amp model file (a ".nam" file) as one effect of the rack.
//
// The network code is third-party (vendor/nam, see vendor/PROVENANCE.md) and is seen only by
// amp_model.cpp, which is built with C++ exceptions on because that code reports a bad file by
// throwing. This header is plain: the rack includes it with exceptions off.
//
// Threads. Building a model parses text, allocates and can take long, so modelBuild and
// modelLoad are for any thread except the audio thread. The effect takes a built model through
// one lock-free slot (give), starts using it at its next 32-sample chunk, and puts the one it
// had in another slot (takeRetired) to be freed off the audio thread. Nothing in process()
// allocates, locks or throws; a model that fails while playing is dropped and the input passes.
//
// One channel: the two sides are averaged on the way in and the result goes to both.
//
// Latency: 32 samples at any sample rate. The network is run 32 samples at a time whatever the
// host's block size, so the output is the same at any block size.
//
// Warm-up. A network needs some sound behind it before its output means anything: its stated
// warm-up, and never less than a tenth of a second here, since some kinds state too little.
// A model built with prewarm on has had silence behind it (off the audio thread) and plays at
// once. One built without is fed silence for its warm-up with its output muted, then fades in
// over 10 ms: that spreads the cost over real time instead of stalling one block.
//
// Changing model while sound runs. The new model is run on the live input, unheard, for its
// warm-up while the old one goes on playing, so it comes in already sounding as it will; then
// the two are crossed over 20 ms. For that stretch two networks run at once. Taking the model
// away, or putting one where there was none, crosses with the input in the same way.
//
// Reset. Nothing of what was played may stay in the model. A model that has played is replaced
// by its untouched spare copy (amp_model_core.h) and is then exactly as when it was built. The
// spare is built off the audio thread; the host asks for a new one afterwards
// (sat_model_refresh, reading 5 says when). Without a fresh spare the effect falls back to the
// third-party reset and a silent warm-up, which clears the usual kind of model and not every
// kind.
//
// With no model loaded the input passes through, 32 samples later.
#pragma once

#include "amp_model_core.h"
#include "fx_common.h"

#include <atomic>

namespace satfx
{
namespace modeldef
{
enum { kInput, kOutput, kEven, kCount };

inline const Param params[] = {
    { "input", "Input", "dB", -24, 24, 0 },
    { "output", "Output", "dB", -24, 12, 0 },
    // Brings the model to -18 dB on typical playing when its file says how loud it is.
    { "evenLevel", "Even level", "", 0, 1, 1, kToggle },
};
static_assert (sizeof (params) / sizeof (params[0]) == kCount);

inline const Preset presets[] = {
    { "As it is", "input=0,output=0,evenLevel=1" },
};

constexpr double kEvenTargetDb = -18.0;
} // namespace modeldef

class Model : public FxBase<Model>
{
public:
    using FxBase::FxBase;
    ~Model() override
    {
        satamp::modelFree (current);
        satamp::modelFree (next);
        for (int i = 0; i < parkedCount; ++i) satamp::modelFree (parked[i]);
        satamp::modelFree (pending.load());
        satamp::modelFree (retired.load());
    }

    int latency() const noexcept override { return satamp::kModelChunk; }

    // Readings: 0 loaded, 1 the model's sample rate, 2 it suits this session's rate, 3 it failed
    // while playing, 4 warming up, 5 it has no fresh spare (ask for one with sat_model_refresh).
    double reading (int i) const noexcept override
    {
        switch (i)
        {
            case 0: return shownLoaded.load (std::memory_order_relaxed) ? 1.0 : 0.0;
            case 1: return shownRate.load (std::memory_order_relaxed);
            case 2: return shownFits.load (std::memory_order_relaxed) ? 1.0 : 0.0;
            case 3: return shownFailed.load (std::memory_order_relaxed) ? 1.0 : 0.0;
            case 4: return shownWarming.load (std::memory_order_relaxed) ? 1.0 : 0.0;
            case 5: return shownNoSpare.load (std::memory_order_relaxed) ? 1.0 : 0.0;
            default: return 0.0;
        }
    }

    // Any thread but the audio thread. `model` may be nullptr: play no model. Returns false, and
    // does not take the model, while the last one given is not in place yet or the one it
    // replaced has not been collected with takeRetired().
    bool give (satamp::Loaded* model) noexcept
    {
        if (wanted.load (std::memory_order_acquire) || retired.load (std::memory_order_acquire) != nullptr) return false;
        if (! running.load (std::memory_order_acquire))
        {
            // No sound has run yet: nothing to cross from, so it is in place for the first sample.
            retired.store (current, std::memory_order_release);
            current = model;
            start (current != nullptr && satamp::modelFacts (current).warmed);
            publish();
            return true;
        }
        pending.store (model, std::memory_order_release);
        wanted.store (true, std::memory_order_release);
        return true;
    }

    // Any thread but the audio thread: the model no longer in use, to be freed by the caller.
    satamp::Loaded* takeRetired() noexcept { return retired.exchange (nullptr, std::memory_order_acq_rel); }

    void update() noexcept
    {
        inGain = (float) dbToGain (v (modeldef::kInput));
        gainCurrent = gainFor (current);
        gainNext = gainFor (next);
    }

    void tick (float& l, float& r) noexcept
    {
        running.store (true, std::memory_order_relaxed);
        const float x = 0.5f * (l + r);
        dryIn[(size_t) pos] = x;
        netIn[(size_t) pos] = x * inGain;
        // `held` is the chunk before this one: the model's output, or the input when there is none.
        float y = held[(size_t) pos];
        y = (heldIsModel ? sanitize (y) * gainCurrent : y) * fade;
        if (warmLeft <= 0) fade = std::min (1.0f, fade + fadePerSample);
        if (phase == kCross)
        {
            float to = heldNext[(size_t) pos];
            if (nextIsModel) to = sanitize (to) * gainNext;
            y += (to - y) * cross;
            cross = std::min (1.0f, cross + crossPerSample);
        }
        if (++pos == satamp::kModelChunk)
        {
            runChunk();
            pos = 0;
        }
        l = r = y;
    }

protected:
    void onPrepare() override
    {
        fadePerSample = 1.0f / (float) std::max (1.0, sr * 0.010);
        crossPerSample = 1.0f / (float) std::max (1.0, sr * 0.020);
        leastWarm = (int) (sr * 0.1);
    }

    void onReset() noexcept override
    {
        dryIn.fill (0.0f);
        netIn.fill (0.0f);
        held.fill (0.0f);
        heldNext.fill (0.0f);
        pos = 0;
        heldIsModel = nextIsModel = false;
        running.store (false, std::memory_order_release);
        // A change that was under way is finished at once: there is no sound to cross.
        if (wanted.load (std::memory_order_acquire))
        {
            if (phase == kSteady) next = pending.exchange (nullptr, std::memory_order_acq_rel);
            if (current != nullptr) park (current);
            current = next;
            next = nullptr;
            // One that was being brought in has had live sound through it.
            used = phase != kSteady && current != nullptr;
            wanted.store (false, std::memory_order_release);
        }
        phase = kSteady;
        cross = 0.0f;
        bool ready = current != nullptr && satamp::modelFacts (current).warmed;
        if (current != nullptr && used)
        {
            // It has old sound in it. Its untouched spare takes its place; without one, the
            // third-party reset and a silent warm-up.
            if (! satamp::modelTakeSpare (current))
            {
                ready = false;
                if (! satamp::modelClear (current)) { fail(); }
            }
        }
        start (ready);
        publish();
    }

private:
    enum Phase { kSteady, kBring, kCross };

    float gainFor (const satamp::Loaded* model) const noexcept
    {
        float g = (float) dbToGain (v (modeldef::kOutput));
        if (model != nullptr && goal (modeldef::kEven) >= 0.5f)
        {
            const satamp::ModelFacts& f = satamp::modelFacts (model);
            if (f.hasLoudness) g *= (float) dbToGain (modeldef::kEvenTargetDb - f.loudnessDb);
        }
        return g;
    }

    int warmLength (const satamp::Loaded* model) const noexcept
    {
        return std::max (satamp::modelFacts (model).warmSamples, leastWarm);
    }

    // `current` (or nothing) from silence, with no sound before it to fade from. `ready`: the
    // model already has silence behind it.
    void start (bool ready) noexcept
    {
        used = false;
        warmLeft = current != nullptr && ! ready ? warmLength (current) : 0;
        fade = warmLeft > 0 ? 0.0f : 1.0f;
        update(); // Even level depends on the model
    }

    void publish() noexcept
    {
        const bool has = current != nullptr;
        shownLoaded.store (has, std::memory_order_relaxed);
        shownWarming.store (warmLeft > 0, std::memory_order_relaxed);
        shownNoSpare.store (has && ! satamp::modelHasSpare (current), std::memory_order_relaxed);
        if (! has)
        {
            shownRate.store (-1.0, std::memory_order_relaxed);
            shownFits.store (true, std::memory_order_relaxed);
            return;
        }
        const satamp::ModelFacts& f = satamp::modelFacts (current);
        shownRate.store (f.modelRate, std::memory_order_relaxed);
        shownFits.store (f.anyRate || f.modelRate <= 0.0 || std::abs (f.modelRate - sr) < 0.5, std::memory_order_relaxed);
    }

    // A model the effect no longer uses, on its way to being freed off the audio thread: the
    // retired slot when it is free, else kept here and freed with the effect.
    void park (satamp::Loaded* model) noexcept
    {
        satamp::Loaded* none = nullptr;
        if (retired.compare_exchange_strong (none, model, std::memory_order_acq_rel)) return;
        // Past four the model is left unfreed: better than freeing on the audio thread. It takes
        // four models failing while playing with none collected in between.
        if (parkedCount < 4) parked[parkedCount++] = model;
    }

    // A chunk of input is in. Decide what plays, then fill the chunks to hand out next.
    void runChunk() noexcept
    {
        if (phase == kCross && cross >= 1.0f)
        {
            // Crossed over. give() refuses while `retired` is full, so there is room for the old one.
            if (current != nullptr) park (current);
            current = next;
            next = nullptr;
            used = current != nullptr;
            warmLeft = 0;
            fade = 1.0f;
            cross = 0.0f;
            phase = kSteady;
            wanted.store (false, std::memory_order_release);
            update();
            publish();
        }
        else if (phase == kSteady && wanted.load (std::memory_order_acquire))
        {
            // The new model starts on the live input, unheard, while the old one plays on.
            next = pending.exchange (nullptr, std::memory_order_acq_rel);
            bringLeft = next != nullptr ? warmLength (next) : 0;
            phase = kBring;
            update();
        }

        if (current == nullptr)
        {
            held = dryIn;
            heldIsModel = false;
        }
        else
        {
            heldIsModel = true;
            used = true;
            if (warmLeft > 0)
            {
                silence.fill (0.0f);
                if (! satamp::modelRun (current, silence.data(), held.data(), satamp::kModelChunk)) fail();
                held.fill (0.0f);
                warmLeft -= satamp::kModelChunk;
                if (warmLeft <= 0) shownWarming.store (false, std::memory_order_relaxed);
            }
            else if (! satamp::modelRun (current, netIn.data(), held.data(), satamp::kModelChunk)) fail();
        }

        if (phase == kSteady) return;
        if (next == nullptr)
        {
            heldNext = dryIn;
            nextIsModel = false;
        }
        else
        {
            nextIsModel = true;
            if (! satamp::modelRun (next, netIn.data(), heldNext.data(), satamp::kModelChunk))
            {
                // The new one cannot play: the change is given up and the old one stays.
                shownFailed.store (true, std::memory_order_relaxed);
                park (next);
                next = nullptr;
                phase = kSteady;
                cross = 0.0f;
                wanted.store (false, std::memory_order_release);
                return;
            }
        }
        if (phase == kBring)
        {
            bringLeft -= satamp::kModelChunk;
            if (bringLeft <= 0)
            {
                phase = kCross;
                cross = 0.0f;
            }
        }
    }

    // The playing model failed: stop using it, and let the input come in over 10 ms.
    void fail() noexcept
    {
        shownFailed.store (true, std::memory_order_relaxed);
        park (current);
        current = nullptr;
        held.fill (0.0f);
        heldIsModel = false;
        used = false;
        warmLeft = 0;
        fade = 0.0f;
        update();
        publish();
    }

    std::array<float, satamp::kModelChunk> dryIn {}, netIn {}, held {}, heldNext {}, silence {};
    int pos = 0;
    bool heldIsModel = false, nextIsModel = false, used = false;
    float inGain = 1.0f, gainCurrent = 1.0f, gainNext = 1.0f;
    float fade = 1.0f, fadePerSample = 0.001f, cross = 0.0f, crossPerSample = 0.001f;
    Phase phase = kSteady;
    int warmLeft = 0, bringLeft = 0, leastWarm = 4800;
    satamp::Loaded* current = nullptr;
    satamp::Loaded* next = nullptr;
    satamp::Loaded* parked[4] = {};
    int parkedCount = 0;
    std::atomic<satamp::Loaded*> pending { nullptr }, retired { nullptr };
    std::atomic<bool> wanted { false }, running { false };
    std::atomic<bool> shownLoaded { false }, shownFits { true }, shownFailed { false }, shownWarming { false },
        shownNoSpare { false };
    std::atomic<double> shownRate { -1.0 };
};

} // namespace satfx
