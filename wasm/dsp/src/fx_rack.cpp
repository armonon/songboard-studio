// The list of effects and the C interface over them (fx_api.h).
#include "fx_api.h"

#include "amp_amp.h"
#include "amp_cab.h"
#ifdef SAT_RACK_WITH_MODEL
#include "amp_model.h"
#endif
#include "fx_color.h"
#include "fx_dynamics.h"
#include "fx_eq.h"
#include "fx_master.h"
#include "fx_pitch.h"
#include "fx_time.h"

#include <cstdio>
#include <new>

namespace
{
using namespace satfx;

#define SAT_COUNT(a) ((int) (sizeof (a) / sizeof ((a)[0])))
#define SAT_TYPE(type, id, name, ns, readings, numReadings) \
    { type, id, name, ns::params, SAT_COUNT (ns::params), readings, numReadings, ns::presets, SAT_COUNT (ns::presets) }

const char* const eqReadings[] = { "band1Active", "band2Active", "band3Active" };
const char* const reductionReadings[] = { "reductionDb" };
const char* const gateReadings[] = { "reductionDb", "open" };
const char* const widthReadings[] = { "correlation" };
const char* const transientReadings[] = { "gainDb" };
const char* const limiterReadings[] = { "reductionDb", "clippedSamples" };
[[maybe_unused]] const char* const modelReadings[] = { "loaded", "modelRate", "suitsRate", "failed", "warming", "noSpare" };
const char* const pitchReadings[] = { "sungMidi", "targetMidi", "cents", "splices" };
const char* const loudnessReadings[] = { "momentaryLufs", "shortTermLufs", "integratedLufs", "rangeLu",
                                         "truePeakDb", "maxMomentaryLufs", "maxShortTermLufs", "samplePeakDb" };

const TypeInfo types[] = {
    SAT_TYPE (SAT_RACK_EQ, "eq", "EQ", eqdef, eqReadings, 3),
    SAT_TYPE (SAT_RACK_COMPRESSOR, "compressor", "Compressor", compdef, reductionReadings, 1),
    SAT_TYPE (SAT_RACK_GATE, "gate", "Gate", gatedef, gateReadings, 2),
    SAT_TYPE (SAT_RACK_DEESSER, "deesser", "De-esser", deessdef, reductionReadings, 1),
    SAT_TYPE (SAT_RACK_ECHO, "echo", "Echo", echodef, nullptr, 0),
    SAT_TYPE (SAT_RACK_REVERB, "reverb", "Reverb", revdef, nullptr, 0),
    SAT_TYPE (SAT_RACK_SATURATION, "saturation", "Saturation", satdef, nullptr, 0),
    SAT_TYPE (SAT_RACK_WIDTH, "width", "Stereo width", widthdef, widthReadings, 1),
    SAT_TYPE (SAT_RACK_TRANSIENT, "transient", "Transient shaper", transdef, transientReadings, 1),
    SAT_TYPE (SAT_RACK_LIMITER, "limiter", "Limiter", limdef, limiterReadings, 2),
    { SAT_RACK_LOUDNESS, "loudness", "Loudness meter", louddef::params, 0, loudnessReadings, 8, louddef::presets, 1 },
    SAT_TYPE (SAT_RACK_CHORUS, "chorus", "Chorus", chorusdef, nullptr, 0),
    SAT_TYPE (SAT_RACK_DOUBLER, "doubler", "Doubler", doubledef, nullptr, 0),
    SAT_TYPE (SAT_RACK_AUTOPITCH, "autopitch", "Auto Pitch", pitchdef, pitchReadings, 4),
    SAT_TYPE (SAT_RACK_AMP, "amp", "Amp", ampdef, nullptr, 0),
    SAT_TYPE (SAT_RACK_CABINET, "cabinet", "Cabinet", cabdef, nullptr, 0),
#ifdef SAT_RACK_WITH_MODEL
    SAT_TYPE (SAT_RACK_MODEL, "model", "Amp model", modeldef, modelReadings, 6),
#endif
};

// The numbers have gaps (see fx_api.h), so a type is looked up, not indexed.
const TypeInfo* typeOf (int type)
{
    for (const TypeInfo& t : types)
        if (t.type == type) return &t;
    return nullptr;
}

Fx* make (const TypeInfo& t)
{
    switch (t.type)
    {
        case SAT_RACK_EQ: return new (std::nothrow) Eq (t);
        case SAT_RACK_COMPRESSOR: return new (std::nothrow) Compressor (t);
        case SAT_RACK_GATE: return new (std::nothrow) Gate (t);
        case SAT_RACK_DEESSER: return new (std::nothrow) DeEsser (t);
        case SAT_RACK_ECHO: return new (std::nothrow) Echo (t);
        case SAT_RACK_REVERB: return new (std::nothrow) Reverb (t);
        case SAT_RACK_SATURATION: return new (std::nothrow) Saturation (t);
        case SAT_RACK_WIDTH: return new (std::nothrow) Width (t);
        case SAT_RACK_TRANSIENT: return new (std::nothrow) Transient (t);
        case SAT_RACK_LIMITER: return new (std::nothrow) Limiter (t);
        case SAT_RACK_LOUDNESS: return new (std::nothrow) Loudness (t);
        case SAT_RACK_CHORUS: return new (std::nothrow) Chorus (t);
        case SAT_RACK_DOUBLER: return new (std::nothrow) Doubler (t);
        case SAT_RACK_AUTOPITCH: return new (std::nothrow) AutoPitch (t);
        case SAT_RACK_AMP: return new (std::nothrow) Amp (t);
        case SAT_RACK_CABINET: return new (std::nothrow) Cabinet (t);
#ifdef SAT_RACK_WITH_MODEL
        case SAT_RACK_MODEL: return new (std::nothrow) Model (t);
#endif
        default: return nullptr;
    }
}

// JSON into a fixed buffer. No string here needs escaping.
struct Writer
{
    char data[32768];
    int used = 0;
    template <typename... A>
    void put (const char* format, A... args)
    {
        const int room = (int) sizeof (data) - used;
        if (room <= 1) return;
        const int n = std::snprintf (data + used, (size_t) room, format, args...);
        used += n < room ? n : room - 1;
    }
};
} // namespace

struct sat_rack
{
    satfx::Fx* fx;
};

extern "C" {

sat_rack* sat_rack_create (int type)
{
    const TypeInfo* info = typeOf (type);
    if (info == nullptr) return nullptr;
    Fx* fx = make (*info);
    if (fx == nullptr) return nullptr;
    sat_rack* h = new (std::nothrow) sat_rack { fx };
    if (h == nullptr) delete fx;
    return h;
}

int sat_rack_prepare (sat_rack* h, double sr, int maxBlock) { return h && h->fx->prepare (sr, maxBlock) ? 1 : 0; }
void sat_rack_set_param (sat_rack* h, int id, double v) { if (h) h->fx->set (id, v); }
void sat_rack_set_bypass (sat_rack* h, int b) { if (h) h->fx->setBypass (b != 0); }
void sat_rack_set_transport (sat_rack* h, double bpm, double beat, int playing) { if (h) h->fx->setTransport (bpm, beat, playing != 0); }

void sat_rack_process (sat_rack* h, const float* inL, const float* inR, float* outL, float* outR, int frames)
{
    if (h && frames > 0) h->fx->process (inL, inR, outL, outR, frames);
}

int sat_rack_latency (const sat_rack* h) { return h ? h->fx->latency() : 0; }
double sat_rack_get (const sat_rack* h, int reading) { return h ? h->fx->reading (reading) : 0.0; }
void sat_rack_reset (sat_rack* h) { if (h) h->fx->reset(); }

void sat_rack_destroy (sat_rack* h)
{
    if (h == nullptr) return;
    delete h->fx;
    delete h;
}

const char* sat_rack_catalog_json (void)
{
    static Writer w;
    if (w.used > 0) return w.data;
    w.put ("%s", "[");
    for (const TypeInfo& t : types)
    {
        w.put ("%s{\"type\":%d,\"id\":\"%s\",\"name\":\"%s\",\"params\":[", t.type > 1 ? "," : "", t.type, t.id, t.name);
        for (int i = 0; i < t.numParams; ++i)
        {
            const Param& p = t.params[i];
            w.put ("%s{\"id\":\"%s\",\"name\":\"%s\",\"unit\":\"%s\",\"min\":%g,\"max\":%g,\"def\":%g", i ? "," : "",
                   p.id, p.name, p.unit, (double) p.min, (double) p.max, (double) p.def);
            if (p.kind == kToggle) w.put ("%s", ",\"kind\":\"toggle\"");
            if (p.kind == kChoice) w.put (",\"kind\":\"choice\",\"choices\":\"%s\"", p.choices);
            if (p.log) w.put ("%s", ",\"log\":true");
            w.put ("%s", "}");
        }
        w.put ("%s", "],\"readings\":[");
        for (int i = 0; i < t.numReadings; ++i) w.put ("%s\"%s\"", i ? "," : "", t.readings[i]);
        w.put ("%s", "],\"presets\":[");
        for (int i = 0; i < t.numPresets; ++i)
            w.put ("%s{\"name\":\"%s\",\"values\":\"%s\"}", i ? "," : "", t.presets[i].name, t.presets[i].values);
        w.put ("%s", "]}");
    }
    w.put ("%s", "]");
    return w.data;
}

#ifdef SAT_RACK_WITH_MODEL
sat_model* sat_model_load (const char* bytes, int length, double sampleRate, int prewarm, char* message, int room)
{
    return reinterpret_cast<sat_model*> (satamp::modelLoad (bytes, length, sampleRate, prewarm != 0, message, room));
}

sat_model* sat_model_build (const char* head, int headLength, const float* weights, int count, double sampleRate,
                            int prewarm, char* message, int room)
{
    return reinterpret_cast<sat_model*> (
        satamp::modelBuild (head, headLength, weights, count, sampleRate, prewarm != 0, message, room));
}

void sat_model_free (sat_model* model) { satamp::modelFree (reinterpret_cast<satamp::Loaded*> (model)); }

int sat_model_refresh (sat_model* model, char* message, int room)
{
    return satamp::modelRefresh (reinterpret_cast<satamp::Loaded*> (model), message, room) ? 1 : 0;
}

double sat_model_info (const sat_model* model, int fact)
{
    const satamp::ModelFacts& f = satamp::modelFacts (reinterpret_cast<const satamp::Loaded*> (model));
    switch (fact)
    {
        case SAT_MODEL_RATE: return f.modelRate;
        case SAT_MODEL_ANY_RATE: return f.anyRate ? 1.0 : 0.0;
        case SAT_MODEL_WARM: return f.warmSamples;
        case SAT_MODEL_WEIGHTS: return f.weights;
        case SAT_MODEL_HAS_LOUDNESS: return f.hasLoudness ? 1.0 : 0.0;
        case SAT_MODEL_LOUDNESS: return f.loudnessDb;
        default: return 0.0;
    }
}

int sat_rack_set_model (sat_rack* h, sat_model* model)
{
    if (h == nullptr || h->fx->info.type != SAT_RACK_MODEL) return 0;
    return static_cast<Model*> (h->fx)->give (reinterpret_cast<satamp::Loaded*> (model)) ? 1 : 0;
}

sat_model* sat_rack_take_model (sat_rack* h)
{
    if (h == nullptr || h->fx->info.type != SAT_RACK_MODEL) return nullptr;
    return reinterpret_cast<sat_model*> (static_cast<Model*> (h->fx)->takeRetired());
}
#else
namespace
{
sat_model* notBuilt (char* message, int room)
{
    if (message != nullptr && room > 0) std::snprintf (message, (size_t) room, "%s", "Amp models are not part of this build.");
    return nullptr;
}
} // namespace
sat_model* sat_model_load (const char*, int, double, int, char* message, int room) { return notBuilt (message, room); }
sat_model* sat_model_build (const char*, int, const float*, int, double, int, char* message, int room) { return notBuilt (message, room); }
void sat_model_free (sat_model*) {}
int sat_model_refresh (sat_model*, char* message, int room) { notBuilt (message, room); return 0; }
double sat_model_info (const sat_model*, int) { return 0.0; }
int sat_rack_set_model (sat_rack*, sat_model*) { return 0; }
sat_model* sat_rack_take_model (sat_rack*) { return nullptr; }
#endif

} // extern "C"
