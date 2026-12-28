// Live vocal tuner behind the C interface (sattari_dsp.h). The engine wrapper itself is in
// voice_tuner.h, which the rack's Auto Pitch module shares. GPLv3, like the engine it wraps.
#include "sattari_dsp.h"
#include "voice_tuner.h"

#include <new>

namespace pm = sattari::premier;

struct sat_tuner : satvoice::Tuner {};

extern "C" {

int sat_dsp_abi_version (void) { return SAT_DSP_ABI_VERSION; }

sat_tuner* sat_tuner_create (void) { return new (std::nothrow) sat_tuner(); }

int sat_tuner_prepare (sat_tuner* t, double sampleRate, int maxBlock)
{
    return sat_tuner_prepare_modes (t, sampleRate, maxBlock, 3);
}

int sat_tuner_prepare_modes (sat_tuner* t, double sampleRate, int /*maxBlock*/, int modes)
{
    return t != nullptr && t->prepare (sampleRate, modes) ? 1 : 0;
}

void sat_tuner_set_param (sat_tuner* t, int id, double value)
{
    if (t == nullptr || ! std::isfinite (value)) return;
    const int v = (int) std::lround (value);
    switch (id)
    {
        case SAT_TUNER_KEY:
            t->key = ((v % 12) + 12) % 12;
            if (t->prepared) t->applyTargets();
            break;
        case SAT_TUNER_SCALE:
            t->scale = std::clamp (v, 0, 12);
            if (t->prepared) t->applyTargets();
            break;
        case SAT_TUNER_DELAY:
        {
            const int d = v != 0 ? 1 : 0;
            if ((t->modes & (1 << d)) == 0) break;      // that setting was not prepared
            if (d != t->delay) { t->delay = d; if (t->prepared) t->shifter().reset(); }
            break;
        }
        case SAT_TUNER_FEEL:
            t->feel = std::clamp (v, 0, 2);
            if (t->prepared) t->decider.setControls (t->controlsNow());
            break;
        case SAT_TUNER_BYPASS:
            t->bypass = v != 0;
            break;
        default: break;
    }
}

void sat_tuner_process (sat_tuner* t, const float* in, float* out, int frames)
{
    if (t == nullptr || ! t->prepared || in == nullptr || out == nullptr) return;
    for (int done = 0; done < frames; done += sat_tuner::kChunk)
        t->chunk (in + done, out + done, std::min ((int) sat_tuner::kChunk, frames - done));
}

int sat_tuner_latency (const sat_tuner* t)
{
    return t != nullptr && t->prepared ? t->shifter().latencySamples() : 0;
}

double sat_tuner_get (const sat_tuner* t, int reading)
{
    if (t == nullptr) return 0.0;
    switch (reading)
    {
        case SAT_TUNER_SUNG_MIDI:   return t->have ? t->now.sungMidi : pm::kNone;
        case SAT_TUNER_TARGET_MIDI: return t->have ? t->now.targetMidi : pm::kNone;
        case SAT_TUNER_CENTS:       return t->have && ! t->bypass ? t->now.cents : 0.0;
        case SAT_TUNER_SPLICES:     return (double) t->shifter().spliceCount();
        default: return 0.0;
    }
}

void sat_tuner_reset (sat_tuner* t) { if (t != nullptr && t->prepared) t->clearHistory(); }
void sat_tuner_destroy (sat_tuner* t) { delete t; }

float* sat_buffer_create (int frames)
{
    if (frames <= 0) return nullptr;
    auto* p = new (std::nothrow) float[(size_t) frames];
    if (p != nullptr) std::fill_n (p, frames, 0.0f);
    return p;
}
void sat_buffer_destroy (float* p) { delete[] p; }

}
