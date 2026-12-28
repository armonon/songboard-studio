// The C interface over the amp and the cabinet (amp_api.h).
#include "amp_api.h"

#include "amp_amp.h"
#include "amp_cab.h"

#include <cstdio>
#include <new>

namespace
{
using namespace satfx;

#define SAT_AMP_COUNT(a) ((int) (sizeof (a) / sizeof ((a)[0])))

const TypeInfo types[] = {
    { SAT_RACK_AMP_PROPOSED, "amp", "Amp", ampdef::params, SAT_AMP_COUNT (ampdef::params), nullptr, 0,
      ampdef::presets, SAT_AMP_COUNT (ampdef::presets) },
    { SAT_RACK_CABINET_PROPOSED, "cabinet", "Cabinet", cabdef::params, SAT_AMP_COUNT (cabdef::params), nullptr, 0,
      cabdef::presets, SAT_AMP_COUNT (cabdef::presets) },
};

struct Writer
{
    char data[8192];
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

struct sat_amp
{
    satfx::Fx* fx;
    int type;
};

extern "C" {

sat_amp* sat_amp_create (int type)
{
    Fx* fx = nullptr;
    if (type == SAT_AMP_AMP) fx = new (std::nothrow) Amp (types[0]);
    else if (type == SAT_AMP_CABINET) fx = new (std::nothrow) Cabinet (types[1]);
    if (fx == nullptr) return nullptr;
    sat_amp* h = new (std::nothrow) sat_amp { fx, type };
    if (h == nullptr) delete fx;
    return h;
}

int sat_amp_prepare (sat_amp* h, double sr, int maxBlock) { return h && h->fx->prepare (sr, maxBlock) ? 1 : 0; }
void sat_amp_set_param (sat_amp* h, int id, double v) { if (h) h->fx->set (id, v); }
void sat_amp_set_bypass (sat_amp* h, int b) { if (h) h->fx->setBypass (b != 0); }

void sat_amp_process (sat_amp* h, const float* inL, const float* inR, float* outL, float* outR, int frames)
{
    if (h && frames > 0) h->fx->process (inL, inR, outL, outR, frames);
}

int sat_amp_latency (const sat_amp* h) { return h ? h->fx->latency() : 0; }
void sat_amp_reset (sat_amp* h) { if (h) h->fx->reset(); }

void sat_amp_destroy (sat_amp* h)
{
    if (h == nullptr) return;
    delete h->fx;
    delete h;
}

void sat_amp_test_antialias (sat_amp* h, int on)
{
    if (h && h->type == SAT_AMP_AMP) static_cast<Amp*> (h->fx)->setAntialias (on != 0);
}

int sat_amp_cabinet_taps (const sat_amp* h)
{
    return h && h->type == SAT_AMP_CABINET ? static_cast<const Cabinet*> (h->fx)->taps() : 0;
}

const float* sat_amp_cabinet_impulse (const sat_amp* h, int cabinet)
{
    if (h == nullptr || h->type != SAT_AMP_CABINET || cabinet < 0 || cabinet >= cabdef::kCabs) return nullptr;
    return static_cast<const Cabinet*> (h->fx)->impulse (cabinet);
}

const char* sat_amp_catalog_json (void)
{
    static Writer w;
    if (w.used > 0) return w.data;
    w.put ("%s", "[");
    bool first = true;
    for (const TypeInfo& t : types)
    {
        w.put ("%s{\"type\":%d,\"id\":\"%s\",\"name\":\"%s\",\"params\":[", first ? "" : ",", t.type, t.id, t.name);
        first = false;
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
        w.put ("%s", "],\"readings\":[],\"presets\":[");
        for (int i = 0; i < t.numPresets; ++i)
            w.put ("%s{\"name\":\"%s\",\"values\":\"%s\"}", i ? "," : "", t.presets[i].name, t.presets[i].values);
        w.put ("%s", "]}");
    }
    w.put ("%s", "]");
    return w.data;
}

} // extern "C"
