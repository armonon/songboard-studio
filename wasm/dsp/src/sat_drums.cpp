// The synth drum kit driven by the shared step clock, behind the C interface.
// The clock free-runs (there is no host timeline in phase 0) and every hit lands on its exact
// sample inside the block. GPLv3, like the code it wraps. Nothing allocates after create.
#include "sattari_dsp.h"

#include <sattari_audio_core/SattariDrumKit.h>
#include <sattari_audio_core/SattariStepClock.h>

#include <algorithm>
#include <cmath>
#include <new>

namespace dsp = sattari::dsp;

struct sat_drums
{
    dsp::DrumKit<SAT_DRUMS_LANES> kit;
    dsp::StepClock clock;
    dsp::DrumVoiceParams voice;                 // the kit's own defaults for every lane
    float cells[SAT_DRUMS_LANES][SAT_DRUMS_MAX_STEPS] = {};
    double sr = 48000.0, bpm = 120.0;
    float swing = 0, level = 0.8f;
    int steps = 16, step = -1;
    long long hits = 0;
    long long lastAbsolute = 0;                 // timeline mode: the step played last
    bool haveLast = false;
    // Timeline mode renders the first few milliseconds of every hit in one go (see fire()).
    static constexpr int kAheadMax = 640;
    float ahead[kAheadMax] = {};
    int aheadLength = 136, aheadAt = 0, aheadLeft = 0, waitingStep = -1;

    // The vendored kit re-fires a kick's or tom's click whenever a render call starts while
    // the hit is still within 1% of full level (SattariDrumKit.h, renderPitched: `i == 0 &&
    // amp_ > 0.99f`), so the sound of a hit depends on where the next block edge falls. To
    // keep the output the same at any block length, a hit's first stretch (longer than that
    // window: 2.8 ms) is rendered in one call here and handed out from `ahead`.
    void fire (int stepIndex) noexcept
    {
        step = stepIndex;
        for (int lane = 0; lane < SAT_DRUMS_LANES; ++lane)
        {
            const float velocity = cells[lane][stepIndex];
            if (velocity > 0.0f) { kit.trigger (lane, velocity, voice); ++hits; }
        }
        std::fill_n (ahead, aheadLength, 0.0f);
        kit.render (ahead, aheadLength);
        aheadAt = 0;
        aheadLeft = aheadLength;
    }

    // Fill out[pos..upTo): what was rendered ahead first, then the kit itself.
    void advance (float* out, int& pos, int upTo) noexcept
    {
        while (pos < upTo)
        {
            if (aheadLeft > 0)
            {
                const int k = std::min (upTo - pos, aheadLeft);
                std::copy_n (ahead + aheadAt, k, out + pos);
                pos += k; aheadAt += k; aheadLeft -= k;
                // A hit that arrived while another's first stretch was still going out (only
                // possible at a loop seam or a seek) starts when that stretch ends.
                if (aheadLeft == 0 && waitingStep >= 0) { const int w = waitingStep; waitingStep = -1; fire (w); }
            }
            else
            {
                kit.render (out + pos, upTo - pos);
                pos = upTo;
            }
        }
    }
    bool playing = false, prepared = false;

    void setTypes() noexcept
    {
        for (int lane = 0; lane < SAT_DRUMS_LANES; ++lane)
            kit.setLaneType (lane, (dsp::DrumType) lane);
    }
};

extern "C" {

sat_drums* sat_drums_create (void) { return new (std::nothrow) sat_drums(); }

int sat_drums_prepare (sat_drums* d, double sampleRate, int /*maxBlock*/)
{
    if (d == nullptr) return 0;
    d->sr = sampleRate > 0 ? sampleRate : 48000.0;
    d->kit.prepare (d->sr);
    d->setTypes();
    d->kit.reset();
    d->clock.prepare (d->sr);
    d->step = -1;
    d->hits = 0;
    d->aheadLength = std::clamp ((int) (0.0028 * d->sr) + 2, 16, (int) sat_drums::kAheadMax);
    d->aheadLeft = 0;
    d->waitingStep = -1;
    d->haveLast = false;
    d->prepared = true;
    return 1;
}

void sat_drums_set_param (sat_drums* d, int id, double value)
{
    if (d == nullptr || ! std::isfinite (value)) return;
    if (id >= SAT_DRUMS_CELL && id < SAT_DRUMS_CELL + SAT_DRUMS_LANES * SAT_DRUMS_MAX_STEPS)
    {
        const int cell = id - SAT_DRUMS_CELL;
        d->cells[cell / SAT_DRUMS_MAX_STEPS][cell % SAT_DRUMS_MAX_STEPS] = (float) std::clamp (value, 0.0, 1.0);
        return;
    }
    switch (id)
    {
        case SAT_DRUMS_BPM:   d->bpm = std::clamp (value, 20.0, 400.0); break;
        case SAT_DRUMS_SWING: d->swing = (float) std::clamp (value, 0.0, 1.0); break;
        case SAT_DRUMS_STEPS: d->steps = std::clamp ((int) std::lround (value), 1, SAT_DRUMS_MAX_STEPS); break;
        case SAT_DRUMS_LEVEL: d->level = (float) std::clamp (value, 0.0, 1.0); break;
        case SAT_DRUMS_PLAYING:
        {
            const bool on = value >= 0.5;
            if (on && ! d->playing) d->clock.reset();     // always start at step 0
            if (! on) d->step = -1;
            d->playing = on;
            break;
        }
        case SAT_DRUMS_CLEAR:
            for (auto& lane : d->cells) std::fill (std::begin (lane), std::end (lane), 0.0f);
            break;
        default: break;
    }
}

void sat_drums_process (sat_drums* d, float* out, int frames)
{
    if (out == nullptr || frames <= 0) return;
    std::fill_n (out, frames, 0.0f);
    if (d == nullptr || ! d->prepared) return;

    int done = 0;
    while (done < frames)
    {
        // At most 128 frames a pass keeps the tick list small and fixed; at 400 bpm and
        // 8 kHz a sixteenth is still 300 samples, so 4 slots is more than enough.
        const int n = std::min (128, frames - done);
        dsp::StepTick ticks[4];
        int count = 0;
        if (d->playing)
        {
            dsp::StepTransport transport;
            transport.bpm = d->bpm;
            transport.hasPpq = false;       // free-run
            transport.isPlaying = true;
            count = d->clock.process (transport, n, 4, d->steps, d->swing, ticks, 4);
        }
        int pos = 0;
        for (int k = 0; k < count; ++k)
        {
            const int at = std::clamp (ticks[k].sampleOffset, pos, n);
            if (at > pos) d->kit.render (out + done + pos, at - pos);
            pos = at;
            d->step = ticks[k].step;
            for (int lane = 0; lane < SAT_DRUMS_LANES; ++lane)
            {
                const float velocity = d->cells[lane][ticks[k].step];
                if (velocity > 0.0f) { d->kit.trigger (lane, velocity, d->voice); ++d->hits; }
            }
        }
        if (n > pos) d->kit.render (out + done + pos, n - pos);
        done += n;
    }
    for (int i = 0; i < frames; ++i) out[i] *= d->level;
}

void sat_drums_process_timeline (sat_drums* d, float* out, int frames, double blockStart,
                                 double anchorPpq, double anchorSample, double bpm, int playing)
{
    if (out == nullptr || frames <= 0) return;
    std::fill_n (out, frames, 0.0f);
    if (d == nullptr || ! d->prepared) return;
    bpm = std::clamp (bpm, 20.0, 400.0);
    const double samplesPerBeat = d->sr * 60.0 / bpm;
    const double stepBeats = 0.25, swingPpq = (double) d->swing * stepBeats * 0.5;

    int done = 0;
    while (done < frames)
    {
        const int n = std::min (128, frames - done);
        const double start = blockStart + (double) done;
        dsp::StepTick ticks[6];
        int count = 0;
        if (playing)
        {
            // Ask the clock about a window one sample wider on each side, then place every
            // step by its own beat, so a step on a block edge belongs to exactly one block.
            dsp::StepTransport transport;
            transport.bpm = bpm;
            transport.ppq = anchorPpq + (start - 1.0 - anchorSample) / samplesPerBeat;
            transport.hasPpq = true;
            transport.isPlaying = true;
            count = d->clock.process (transport, n + 2, 4, d->steps, d->swing, ticks, 6);
        }
        int pos = 0;
        for (int k = 0; k < count; ++k)
        {
            const long long index = ticks[k].absolute;
            const double onset = (double) index * stepBeats + ((index & 1) ? swingPpq : 0.0);
            const double at = std::floor (anchorSample + (onset - anchorPpq) * samplesPerBeat + 0.5);
            if (at < start || at >= start + (double) n) continue;
            if (d->haveLast && index <= d->lastAbsolute) continue;
            d->lastAbsolute = index;
            d->haveLast = true;
            d->advance (out + done, pos, std::clamp ((int) (at - start), pos, n));
            if (d->aheadLeft > 0) d->waitingStep = ticks[k].step;
            else d->fire (ticks[k].step);
        }
        d->advance (out + done, pos, n);
        done += n;
    }
    for (int i = 0; i < frames; ++i) out[i] *= d->level;
}

void sat_drums_locate (sat_drums* d) { if (d != nullptr) d->haveLast = false; }

int sat_drums_latency (const sat_drums*) { return 0; }

double sat_drums_get (const sat_drums* d, int reading)
{
    if (d == nullptr) return 0.0;
    if (reading == SAT_DRUMS_STEP) return (double) d->step;
    if (reading == SAT_DRUMS_HITS) return (double) d->hits;
    return 0.0;
}

void sat_drums_reset (sat_drums* d)
{
    if (d == nullptr || ! d->prepared) return;
    d->kit.reset();
    d->clock.reset();
    d->step = -1;
    d->hits = 0;
    d->haveLast = false;
    d->aheadLeft = 0;
    d->waitingStep = -1;
}

void sat_drums_destroy (sat_drums* d) { delete d; }

}
