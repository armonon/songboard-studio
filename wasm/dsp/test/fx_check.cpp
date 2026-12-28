// Native checks of the effect rack. Every signal here is generated; none is real music and
// nothing was listened to. Prints every number it judges.
#include "fx_common.h"
#include "fx_master.h"
#include "fx_signals.h"

#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <new>
#include <random>
#include <string>
#include <utility>

// ------------------------------------------------------------- allocation counting
static long gAllocations = 0;
static bool gCounting = false;
void* operator new (std::size_t n) { if (gCounting) ++gAllocations; if (void* p = std::malloc (n ? n : 1)) return p; std::abort(); }
void* operator new[] (std::size_t n) { return operator new (n); }
void* operator new (std::size_t n, const std::nothrow_t&) noexcept { if (gCounting) ++gAllocations; return std::malloc (n ? n : 1); }
void operator delete (void* p) noexcept { std::free (p); }
void operator delete[] (void* p) noexcept { std::free (p); }
void operator delete (void* p, std::size_t) noexcept { std::free (p); }
void operator delete[] (void* p, std::size_t) noexcept { std::free (p); }

using sig::Stereo;
using sig::kPi;

namespace
{
int fails = 0, passes = 0;
void check (bool ok, const char* what)
{
    std::printf ("  %s  %s\n", ok ? "OK  " : "FAIL", what);
    ok ? ++passes : ++fails;
}
template <typename... A>
void checkf (bool ok, const char* format, A... args)
{
    char b[400];
    std::snprintf (b, sizeof b, format, args...);
    check (ok, b);
}

double db (double g) { return g > 1e-15 ? 20.0 * std::log10 (g) : -300.0; }

const char* const kNames[] = { "", "EQ", "Compressor", "Gate", "De-esser", "Echo", "Reverb", "Saturation",
                               "Stereo width", "Transient", "Limiter", "Loudness", "Chorus", "Doubler", "Auto Pitch",
                               "", "", "", "", "", "Amp", "Cabinet", "Amp model" }; // "" is a number with no effect
bool exists (int type) { return type < (int) (sizeof kNames / sizeof kNames[0]) && kNames[type][0] != 0; }

// The parameter list of a type, read back from the catalogue.
struct P { std::string id; double min, max, def; bool choice, toggle; };
std::vector<P> paramsOf (int type)
{
    const std::string all = sat_rack_catalog_json();
    const std::string key = "{\"type\":" + std::to_string (type) + ",";
    const size_t from = all.find (key), to = all.find ("],\"readings\"", from);
    std::vector<P> out;
    size_t at = all.find ("\"params\":[", from);
    while ((at = all.find ("{\"id\":\"", at)) != std::string::npos && at < to)
    {
        const size_t end = all.find ('}', at);
        const std::string o = all.substr (at, end - at);
        auto num = [&] (const char* k) { return std::atof (o.c_str() + o.find (k) + std::strlen (k)); };
        P p;
        p.id = o.substr (7, o.find ('"', 7) - 7);
        p.min = num ("\"min\":");
        p.max = num ("\"max\":");
        p.def = num ("\"def\":");
        p.choice = o.find ("\"choice\"") != std::string::npos;
        p.toggle = o.find ("\"toggle\"") != std::string::npos;
        out.push_back (p);
        at = end;
    }
    return out;
}
int idOf (const std::vector<P>& ps, const std::string& name)
{
    for (size_t i = 0; i < ps.size(); ++i)
        if (ps[i].id == name) return (int) i;
    std::printf ("  FAIL  unknown parameter %s\n", name.c_str());
    ++fails;
    return -1;
}

using Settings = std::vector<std::pair<const char*, double>>;
sat_rack* make (int type, const Settings& settings, double sr = 48000.0)
{
    sat_rack* fx = sat_rack_create (type);
    const auto ps = paramsOf (type);
    for (const auto& s : settings) sat_rack_set_param (fx, idOf (ps, s.first), s.second);
    sat_rack_prepare (fx, sr, 128);
    return fx;
}
Stereo render (int type, const Settings& settings, const Stereo& in, double sr = 48000.0)
{
    sat_rack* fx = make (type, settings, sr);
    Stereo out = sig::run (fx, in);
    sat_rack_destroy (fx);
    return out;
}

// Settings that make every part of an effect do something.
Settings busy (int type)
{
    switch (type)
    {
        case SAT_RACK_EQ: return { { "hpf", 90 }, { "lpf", 12000 }, { "lowShelfGain", 4 }, { "g1", -6 }, { "g2", 5 }, { "d2", 0.8 }, { "g3", -4 }, { "highShelfGain", 3 } };
        case SAT_RACK_COMPRESSOR: return { { "threshold", -30 }, { "ratio", 6 }, { "autoGain", 1 }, { "keyHpf", 120 } };
        case SAT_RACK_GATE: return { { "threshold", -25 }, { "range", 40 }, { "keyHpf", 100 }, { "keyLpf", 6000 } };
        case SAT_RACK_DEESSER: return { { "threshold", -40 }, { "range", 14 } };
        case SAT_RACK_ECHO: return { { "feedback", 0.6 }, { "pingPong", 1 }, { "diffusion", 0.5 }, { "duck", 0.5 }, { "mix", 0.5 } };
        case SAT_RACK_REVERB: return { { "decay", 2.5 }, { "mix", 0.4 }, { "modulation", 0.7 } };
        case SAT_RACK_SATURATION: return { { "drive", 18 }, { "bias", 0.3 }, { "tone", 0.4 }, { "mix", 0.8 } };
        case SAT_RACK_WIDTH: return { { "width", 1.5 }, { "widthLow", 0.5 }, { "lowMono", 1 }, { "haas", 0.4 }, { "spread", 0.5 } };
        case SAT_RACK_TRANSIENT: return { { "attack", 0.7 }, { "sustain", -0.4 } };
        case SAT_RACK_LIMITER: return { { "gain", 12 } };
        default: return {};
    }
}

bool same (const Stereo& a, const Stereo& b)
{
    return a.size() == b.size() && std::memcmp (a.l.data(), b.l.data(), a.size() * 4) == 0
        && std::memcmp (a.r.data(), b.r.data(), a.size() * 4) == 0;
}

// Events at fixed frames, so a change lands on the same sample whatever the block size.
Stereo runWithChanges (int type, const Stereo& in, int block, bool sweep)
{
    const auto ps = paramsOf (type);
    sat_rack* fx = make (type, busy (type));
    sat_rack_set_transport (fx, 97.0, 0.0, 1);
    Stereo out (in.size());
    size_t at = 0;
    int change = 0;
    const size_t every = 2311;
    size_t nextChange = sweep ? every : in.size();
    while (at < in.size())
    {
        if (at == nextChange)
        {
            const P& p = ps.empty() ? P {} : ps[(size_t) change % ps.size()];
            if (! ps.empty() && type != SAT_RACK_LOUDNESS)
                sat_rack_set_param (fx, change % (int) ps.size(), change / (int) ps.size() % 2 == 0 ? p.min + 0.8 * (p.max - p.min) : p.def);
            if (change % 7 == 3) sat_rack_set_bypass (fx, 1);
            if (change % 7 == 4) sat_rack_set_bypass (fx, 0);
            ++change;
            nextChange += every;
        }
        const size_t len = std::min ({ (size_t) block, in.size() - at, nextChange - at });
        sat_rack_process (fx, in.l.data() + at, in.r.data() + at, out.l.data() + at, out.r.data() + at, (int) len);
        at += len;
    }
    sat_rack_destroy (fx);
    return out;
}

// ------------------------------------------------------------- generic checks
void generic (int type, double sr)
{
    std::printf ("-- %s at %d Hz\n", kNames[type], (int) sr);
    const Stereo in = sig::mixture (sr, 3.0);

    // Bypass: the input, delayed by the reported latency, bit for bit.
    {
        sat_rack* fx = make (type, busy (type), sr);
        sat_rack_set_bypass (fx, 1);
        sat_rack_reset (fx);
        const Stereo out = sig::run (fx, in);
        const int lat = sat_rack_latency (fx);
        bool exact = true;
        for (size_t i = 0; i < in.size() && exact; ++i)
        {
            const float wl = i >= (size_t) lat ? in.l[i - (size_t) lat] : 0.0f;
            const float wr = i >= (size_t) lat ? in.r[i - (size_t) lat] : 0.0f;
            exact = out.l[i] == wl && out.r[i] == wr;
        }
        checkf (exact, "bypass equals the input delayed by its latency (%d samples), bit for bit", lat);
        sat_rack_destroy (fx);
    }

    // No allocation while processing, changing controls or resetting.
    {
        sat_rack* fx = make (type, busy (type), sr);
        const auto ps = paramsOf (type);
        std::vector<float> l (128), r (128);
        gAllocations = 0;
        gCounting = true;
        sat_rack_set_transport (fx, 120.0, 0.0, 1);
        for (int b = 0; b < 2000; ++b)
        {
            if (b % 37 == 0 && ! ps.empty())
            {
                const int i = (b / 37) % (int) ps.size();
                sat_rack_set_param (fx, i, (b & 1) ? ps[(size_t) i].max : ps[(size_t) i].min);
            }
            if (b % 301 == 0) sat_rack_set_bypass (fx, (b / 301) & 1);
            for (int i = 0; i < 128; ++i) { l[(size_t) i] = in.l[(size_t) (b * 128 + i) % in.size()]; r[(size_t) i] = l[(size_t) i]; }
            sat_rack_process (fx, l.data(), r.data(), l.data(), r.data(), 128);
            if (b % 701 == 700) sat_rack_reset (fx);
        }
        gCounting = false;
        checkf (gAllocations == 0, "no allocation over 2000 blocks with changes and resets (%ld)", gAllocations);
        sat_rack_destroy (fx);
    }

    // The same output at any block length, with controls changing on fixed samples.
    {
        const Stereo ref = runWithChanges (type, in, 128, true);
        bool equal = true;
        int bad = 0;
        for (int block : { 1, 64, 333, 512, 4096 })
            if (! same (ref, runWithChanges (type, in, block, true))) { equal = false; bad = block; }
        if (equal) check (true, "blocks of 1, 64, 333, 512, 4096 equal blocks of 128, sample for sample");
        else checkf (false, "block size %d gives different output from 128", bad);
        bool finite = true;
        double peak = 0;
        for (size_t i = 0; i < ref.size(); ++i)
        {
            finite = finite && std::isfinite (ref.l[i]) && std::isfinite (ref.r[i]);
            peak = std::max (peak, (double) std::max (std::abs (ref.l[i]), std::abs (ref.r[i])));
        }
        checkf (finite && peak < 40.0, "every control swept: output finite, peak %.1f dBFS", db (peak));
    }

    // Reset gives back a new instrument.
    {
        sat_rack* fx = make (type, busy (type), sr);
        const Stereo first = sig::run (fx, in);
        sat_rack_reset (fx);
        const Stereo again = sig::run (fx, in);
        check (same (first, again), "after reset, the same input gives the same output");
        sat_rack_destroy (fx);
    }

    // Bad input does not poison the effect.
    {
        Stereo bad = in;
        bad.l[1000] = NAN;
        bad.r[2000] = INFINITY;
        bad.l[3000] = 1.0e30f;
        const Stereo out = render (type, busy (type), bad, sr);
        bool finite = true;
        for (size_t i = 0; i < out.size(); ++i) finite = finite && std::isfinite (out.l[i]) && std::isfinite (out.r[i]);
        check (finite, "NaN, infinity and a huge sample in: output stays finite");
    }
}

// ------------------------------------------------------------- clicks
// A control is flipped between its ends while a steady tone runs. A click is a burst of high
// frequencies, so the output is high-passed at 6 kHz (48 dB per octave) and the largest
// magnitude around each change is compared with the largest one while nothing moves.
std::vector<double> highBand (const std::vector<float>& x, double sr)
{
    satfx::SvfCoeffs c;
    c.highpass (sr, 6000.0, 0.707);
    satfx::Svf f[4];
    std::vector<double> y (x.size());
    for (size_t i = 0; i < x.size(); ++i)
    {
        double v = x[i];
        for (auto& s : f) v = s.run (c, v);
        y[i] = v;
    }
    return y;
}
double peakIn (const std::vector<double>& x, size_t from, size_t to)
{
    double p = 0;
    for (size_t i = from; i < std::min (to, x.size()); ++i) p = std::max (p, std::abs (x[i]));
    return p;
}

void clicks (int type)
{
    const double sr = 48000.0;
    const auto ps = paramsOf (type);
    if (type == SAT_RACK_LOUDNESS) return;
    // Two tones, different per side, so that stereo controls have something to act on.
    Stereo in ((size_t) (sr * 6.0));
    for (size_t i = 0; i < in.size(); ++i)
    {
        const double t = (double) i / sr;
        in.l[i] = (float) (0.25 * std::sin (2 * kPi * 220 * t) + 0.12 * std::sin (2 * kPi * 610 * t));
        in.r[i] = (float) (0.25 * std::sin (2 * kPi * 220 * t + 1.1) + 0.08 * std::sin (2 * kPi * 900 * t));
    }

    double worstRise = -300, worstLevel = -300;
    std::string worstName = "-", failed;
    for (int id = -1; id < (int) ps.size(); ++id)    // -1 = the bypass switch
    {
        const double lo = id < 0 ? 0 : ps[(size_t) id].min, hi = id < 0 ? 1 : ps[(size_t) id].max;
        const std::string name = id < 0 ? "bypass" : ps[(size_t) id].id;
        auto set = [&] (sat_rack* fx, double v)
        {
            if (id < 0) sat_rack_set_bypass (fx, (int) v);
            else sat_rack_set_param (fx, id, v);
        };
        auto steady = [&] (double v)
        {
            sat_rack* fx = make (type, busy (type));
            set (fx, v);
            sat_rack_reset (fx);
            const Stereo out = sig::run (fx, in);
            sat_rack_destroy (fx);
            return std::max (peakIn (highBand (out.l, sr), (size_t) (2 * sr), in.size()),
                             peakIn (highBand (out.r, sr), (size_t) (2 * sr), in.size()));
        };
        const double still = std::max ({ steady (lo), steady (hi), 1.0e-4 });    // floor: -80 dBFS

        sat_rack* fx = make (type, busy (type));
        set (fx, lo);
        sat_rack_reset (fx);
        Stereo out (in.size());
        const size_t half = (size_t) (0.5 * sr);
        double value = lo;
        for (size_t at = 0; at < in.size(); at += 128)
        {
            if (at % half < 128 && at >= (size_t) (2 * sr)) { value = value == lo ? hi : lo; set (fx, value); }
            sat_rack_process (fx, in.l.data() + at, in.r.data() + at, out.l.data() + at, out.r.data() + at,
                              (int) std::min ((size_t) 128, in.size() - at));
        }
        sat_rack_destroy (fx);
        const double moving = std::max (peakIn (highBand (out.l, sr), (size_t) (2 * sr), in.size()),
                                        peakIn (highBand (out.r, sr), (size_t) (2 * sr), in.size()));
        const double rise = db (moving) - db (still), level = db (moving);
        // A change is clean when it adds under 6 dB of high band, or what it adds is under -50 dBFS.
        if (rise > 6.0 && level > -50.0)
        {
            char b[120];
            std::snprintf (b, sizeof b, " %s(+%.1f dB, %.1f dBFS)", name.c_str(), rise, level);
            failed += b;
        }
        if (rise > worstRise) { worstLevel = level; worstRise = rise; worstName = name; }
    }
    checkf (failed.empty(), "%s: no click on any control or bypass (largest rise: %s %+.1f dB at %.1f dBFS)%s%s",
            kNames[type], worstName.c_str(), worstRise, worstLevel, failed.empty() ? "" : " FAILED:", failed.c_str());
}

// The yardstick for the test above: an unsmoothed 12 dB gain step on the same tone.
void clickYardstick()
{
    const double sr = 48000.0;
    std::vector<float> x ((size_t) sr), y;
    for (size_t i = 0; i < x.size(); ++i) x[i] = (float) (0.25 * std::sin (2 * kPi * 220 * (double) i / sr));
    y = x;
    for (size_t i = 24055; i < y.size(); ++i) y[i] *= 0.25f;
    const double p = db (peakIn (highBand (y, sr), 12000, y.size()));
    checkf (p > -50.0, "yardstick: a bare 12 dB gain step on a tone reads %.1f dBFS in the high band (the test would catch it)", p);
}

#include "fx_check_behaviour.inc"
} // namespace

int main()
{
    std::printf ("Effect rack, native checks. All material is generated; nothing was listened to.\n");
    for (int type = 1; type < SAT_RACK_TYPE_END; ++type)
    {
        if (! exists (type))
        {
            checkf (sat_rack_create (type) == nullptr, "number %d has no effect and cannot be created", type);
            continue;
        }
        generic (type, 48000.0);
        if (type == SAT_RACK_LIMITER || type == SAT_RACK_LOUDNESS || type == SAT_RACK_SATURATION || type == SAT_RACK_REVERB)
            generic (type, 44100.0);
    }
    std::printf ("-- Parameter changes, measured as high-frequency energy\n");
    clickYardstick();
    for (int type = 1; type < SAT_RACK_TYPE_END; ++type)
        if (exists (type)) clicks (type);
    behaviour();
    std::printf ("%s: %d passed, %d failed\n", fails ? "FX_FAIL" : "FX_OK", passes, fails);
    return fails ? 1 : 0;
}
