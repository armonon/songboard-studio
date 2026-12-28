// The instruments' gate, natively. All material is generated here. Run: wasm/dsp/test/inst_build.sh
#include "inst_api.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <new>
#include <vector>

static long long gAllocations = 0;
void* operator new (std::size_t n) { ++gAllocations; return std::malloc (n ? n : 1); }
void* operator new[] (std::size_t n) { ++gAllocations; return std::malloc (n ? n : 1); }
void* operator new (std::size_t n, const std::nothrow_t&) noexcept { ++gAllocations; return std::malloc (n ? n : 1); }
void* operator new[] (std::size_t n, const std::nothrow_t&) noexcept { ++gAllocations; return std::malloc (n ? n : 1); }
void operator delete (void* p) noexcept { std::free (p); }
void operator delete[] (void* p) noexcept { std::free (p); }
void operator delete (void* p, std::size_t) noexcept { std::free (p); }
void operator delete[] (void* p, std::size_t) noexcept { std::free (p); }

namespace
{

constexpr double kSr = 48000.0;
constexpr double kPi = 3.14159265358979323846;
int gChecks = 0, gFailed = 0;

void check (bool ok, const char* what)
{
    ++gChecks;
    if (! ok) { ++gFailed; std::printf ("FAIL  %s\n", what); }
    else std::printf ("ok    %s\n", what);
}

struct Inst
{
    sat_inst* p;
    explicit Inst (int type, double sr = kSr) : p (sat_inst_create (type)) { sat_inst_prepare (p, sr, 4096); }
    ~Inst() { sat_inst_destroy (p); }
    void cmd (int c, int a = 0, int b = 0, double x = 0, double y = 0, double z = 0) { sat_inst_command (p, c, a, b, x, y, z); }
    void param (int id, double v) { cmd (SAT_I_PARAM, id, 0, v); }
    void step (int pattern, int step, int pad, double v, double chance = 1) { cmd (SAT_I_STEP, pattern, pad * 64 + step, v, chance); }
    double get (int r) const { return sat_inst_get (p, r); }
    void source (int slot, const std::vector<float>& data, double rate = kSr)
    {
        float* at = sat_inst_source_alloc (p, slot, 1, (int) data.size(), rate);
        std::memcpy (at, data.data(), data.size() * sizeof (float));
        cmd (SAT_I_SOURCE_VALID, slot, 0, (double) data.size());
    }
};

struct Stereo { std::vector<float> l, r; };

// Renders from transport position `from`; `sizes` are used in turn as block lengths.
Stereo render (Inst& in, long long frames, const std::vector<int>& sizes, long long from = 0, bool playing = true)
{
    Stereo out { std::vector<float> ((size_t) frames), std::vector<float> ((size_t) frames) };
    long long done = 0;
    for (size_t i = 0; done < frames; ++i)
    {
        const int n = (int) std::min<long long> (sizes[i % sizes.size()], frames - done);
        sat_inst_process (in.p, out.l.data() + done, out.r.data() + done, n, (double) (from + (playing ? done : 0)), playing);
        done += n;
    }
    return out;
}

std::vector<int> randomSizes (unsigned seed)
{
    std::vector<int> v;
    for (int i = 0; i < 997; ++i)
    {
        seed = seed * 1664525u + 1013904223u;
        v.push_back (1 + (int) ((seed >> 8) % ((i % 7 == 0) ? 4096u : 300u)));
    }
    return v;
}

bool same (const Stereo& a, const Stereo& b)
{
    return a.l.size() == b.l.size() && std::memcmp (a.l.data(), b.l.data(), a.l.size() * 4) == 0
        && std::memcmp (a.r.data(), b.r.data(), a.r.size() * 4) == 0;
}

float peakOf (const std::vector<float>& v)
{
    float p = 0;
    for (float s : v) p = std::max (p, std::fabs (s));
    return p;
}
double db (double v) { return v > 0 ? 20.0 * std::log10 (v) : -999.0; }

std::vector<float> sine (double hz, double seconds, double sr = kSr, float level = 0.5f)
{
    std::vector<float> v ((size_t) (seconds * sr));
    for (size_t i = 0; i < v.size(); ++i) v[i] = level * (float) std::sin (2.0 * kPi * hz * (double) i / sr);
    return v;
}

// -------------------------------------------------------------- tempo map, written again here
struct Point { double beat, bpm; };

double placeOf (const std::vector<Point>& map, double beat)
{
    double sample = 0;
    size_t i = 0;
    for (; i + 1 < map.size() && map[i + 1].beat <= beat; ++i)
        sample += (map[i + 1].beat - map[i].beat) * (kSr * 60.0 / map[i].bpm);
    return std::floor (sample + (beat - map[i].beat) * (kSr * 60.0 / map[i].bpm) + 0.5);
}

void sendTempo (Inst& in, const std::vector<Point>& map)
{
    in.cmd (SAT_I_TEMPO_BEGIN);
    for (const auto& p : map) in.cmd (SAT_I_TEMPO_POINT, 0, 0, p.beat, p.bpm);
    in.cmd (SAT_I_TEMPO_END);
}

std::vector<Point> wildTempo()
{
    std::vector<Point> map { { 0, 120 } };
    unsigned s = 7;
    double beat = 0;
    for (int i = 1; i < 64; ++i)
    {
        s = s * 1664525u + 1013904223u;
        beat += 2.0 + (double) ((s >> 9) % 4000) / 137.0;     // not on the grid
        s = s * 1664525u + 1013904223u;
        map.push_back ({ beat, 60.0 + (double) ((s >> 9) % 14000) / 100.0 });
    }
    return map;
}

void impulsePad (Inst& in)
{
    in.source (0, { 1.0f, 0.0f });
    in.cmd (SAT_I_PAD_SAMPLE, 0, 0);
    in.param (SAT_P_LIMITER, 0);
    in.param (SAT_P_LEVEL_DB, 0);
}

std::vector<long long> nonZero (const Stereo& s)
{
    std::vector<long long> at;
    for (size_t i = 0; i < s.l.size(); ++i) if (s.l[i] != 0.0f) at.push_back ((long long) i);
    return at;
}

void timing()
{
    std::printf ("\n-- timing --\n");
    const long long frames = (long long) (600 * kSr);        // ten minutes
    const auto map = wildTempo();
    const double swing = 0.56;

    std::vector<long long> want;
    Inst probe (SAT_INST_PADBANK);
    const int latency = sat_inst_latency (probe.p);
    for (long long k = 0;; ++k)
    {
        const double at = placeOf (map, (double) k * 0.25 + ((k & 1) ? swing * 0.125 : 0.0));
        if (at + latency >= (double) frames) break;
        want.push_back ((long long) at + latency);
    }

    std::vector<long long> got;
    Stereo first;
    const std::vector<int> schemes[3] = { { 128 }, randomSizes (3), { 4096 } };
    for (int scheme = 0; scheme < 3; ++scheme)
    {
        Inst in (SAT_INST_PADBANK);
        impulsePad (in);
        sendTempo (in, map);
        in.param (SAT_P_SWING, swing);
        for (int s = 0; s < 16; ++s) in.step (0, s, 0, 1.0);
        const Stereo out = render (in, frames, schemes[scheme]);
        if (scheme == 0)
        {
            first = out;
            got = nonZero (out);
            std::printf ("      %zu steps in 600 s, 64 tempo points (%.0f..%.0f bpm), swing %.0f%%, latency %d\n",
                         want.size(), 60.0, 200.0, swing * 100, latency);
            long long worst = got.size() == want.size() ? 0 : -1;
            for (size_t i = 0; worst >= 0 && i < got.size(); ++i) worst = std::max (worst, std::llabs (got[i] - want[i]));
            std::printf ("      found %zu, worst error %lld samples\n", got.size(), worst);
            check (got == want, "every hit on its exact sample over ten minutes with tempo changes");
        }
        else check (same (first, out), scheme == 1 ? "ten minutes identical with random block lengths 1..4096"
                                                   : "ten minutes identical in blocks of 4096");
    }

    // Clip notes at awkward beats, and a loop: the same samples on every pass.
    {
        Inst in (SAT_INST_PADBANK);
        impulsePad (in);
        sendTempo (in, { { 0, 97.3 }, { 3.1, 143.9 }, { 5.77, 88.1 } });
        const double beats[] = { 0.0, 1.0 / 3.0, 2.0 / 3.0, 3.1, 4.999, 7.5 };
        for (double b : beats) in.cmd (SAT_I_NOTE, 36, 0, b, 0.1, 1.0);
        const std::vector<Point> m { { 0, 97.3 }, { 3.1, 143.9 }, { 5.77, 88.1 } };
        const long long end = (long long) placeOf (m, 8.0);
        std::vector<long long> found, expected;
        std::vector<float> l ((size_t) end), r ((size_t) end);
        for (int pass = 0; pass < 3; ++pass)
        {
            long long pos = 0;
            const int sizes[] = { 128, 1, 77, 501 };
            for (int i = 0; pos < end; ++i)
            {
                const int n = (int) std::min<long long> (sizes[i % 4], end - pos);
                sat_inst_process (in.p, l.data() + pos, r.data() + pos, n, (double) pos, 1);
                pos += n;
            }
            for (long long i = 0; i < end; ++i) if (l[(size_t) i] != 0.0f) found.push_back (i + pass * end);
            for (double b : beats)
            {
                const long long at = (long long) placeOf (m, b) + latency;
                expected.push_back (at % end + (pass + at / end) * end);
            }
        }
        std::sort (expected.begin(), expected.end());
        while (! expected.empty() && expected.back() >= 3 * end) expected.pop_back();
        check (found == expected, "clip notes on their exact samples over three loop passes");
    }

    // Swing changed while playing: every step still plays exactly once.
    {
        const int sizes[3] = { 128, 1, 501 };
        std::vector<Stereo> runs;
        int worstCount = 0;
        for (int run = 0; run < 3; ++run)
        {
            Inst in (SAT_INST_PADBANK);
            impulsePad (in);
            for (int s = 0; s < 16; ++s) in.step (0, s, 0, 1.0);
            // At 120 a sixteenth is 6000 samples. The changes fall just before, inside and just
            // after the stretch an odd step moves through (6000 .. 9000 past each pair).
            const struct { long long at; double swing; } changes[] = {
                { 0, 0.0 }, { 6500, 1.0 }, { 19000, 0.0 }, { 31000, 0.5 }, { 43200, 1.0 },
                { 56500, 0.0 }, { 66500, 1.0 }, { 78100, 0.2 }, { 96000, 0.2 } };
            Stereo all;
            for (int i = 0; i + 1 < 9; ++i)
            {
                in.param (SAT_P_SWING, changes[i].swing);
                const Stereo part = render (in, changes[i + 1].at - changes[i].at, { sizes[run] }, changes[i].at);
                all.l.insert (all.l.end(), part.l.begin(), part.l.end());
                all.r.insert (all.r.end(), part.r.begin(), part.r.end());
            }
            worstCount = std::max (worstCount, std::abs ((int) nonZero (all).size() - 16));
            runs.push_back (all);
        }
        check (worstCount == 0, "swing changed while playing: 16 steps give 16 hits, none skipped or repeated");
        check (same (runs[0], runs[1]) && same (runs[0], runs[2]), "and the same samples in blocks of 128, 1 and 501");
    }

    // A tempo change while playing: the host keeps the beat and restates the position.
    {
        Inst in (SAT_INST_PADBANK);
        impulsePad (in);
        for (int s = 0; s < 16; ++s) in.step (0, s, 0, 1.0);
        Stereo a = render (in, 48000, { 128 });
        const double beat = 48000.0 / (kSr * 60.0 / 120.0);
        sendTempo (in, { { 0, 171.0 } });
        const long long pos = (long long) placeOf ({ { 0, 171.0 } }, beat);
        Stereo b = render (in, 48000, { 128 }, pos);
        std::vector<long long> found = nonZero (b), expected;
        for (long long k = 0; k < 200; ++k)
        {
            const long long at = (long long) placeOf ({ { 0, 171.0 } }, (double) k * 0.25) - pos + latency;
            if (at >= latency && at < 48000) expected.push_back (at);
        }
        // (the first `latency` samples of b still hold what was rendered before the change)
        while (! found.empty() && found.front() < latency) found.erase (found.begin());
        check (found == expected, "after a tempo change while playing, hits follow the new map");
    }
}

// ------------------------------------------------------------ a busy scene, any block length
void busyPads (Inst& in)
{
    sendTempo (in, { { 0, 92 }, { 6.5, 133 }, { 11, 71 } });
    in.param (SAT_P_SWING, 0.4);
    in.source (0, sine (330, 0.4));
    in.cmd (SAT_I_PAD_SAMPLE, 8, 0, 1000, 9000);
    in.cmd (SAT_I_PAD_PARAM, 8, SAT_PAD_PITCH, 3.3);
    for (int s = 0; s < 16; ++s)
        for (int pad = 0; pad < 16; ++pad)
            if ((s * 7 + pad * 5) % 11 < 3) in.step (0, s, pad, 0.3 + 0.04 * pad, pad % 3 == 0 ? 0.6 : 1.0);
    for (int s = 0; s < 24; ++s) in.step (1, s, s % 16, 0.9);
    in.cmd (SAT_I_PATTERN_STEPS, 1, 0, 24);
    in.cmd (SAT_I_CHAIN, 1, 1, 3);
    in.cmd (SAT_I_CHAIN, 2, 0, 3);
    in.cmd (SAT_I_PAD_PARAM, 3, SAT_PAD_DECAY, 0.2);
    in.cmd (SAT_I_PAD_PARAM, 0, SAT_PAD_DECAY, 1.0);
    in.cmd (SAT_I_NOTE_ON, 45, 0, 2.5, 0, 0.8);
}

void busySynth (Inst& in, int preset)
{
    sendTempo (in, { { 0, 92 }, { 6.5, 133 }, { 11, 71 } });
    in.cmd (SAT_I_PRESET, preset);
    in.param (SAT_P_KEY, 9);
    in.param (SAT_P_SCALE, 1);
    in.param (SAT_P_SCALE_LOCK, 1);
    in.param (SAT_P_CHORD, preset >= 3 && preset <= 5 ? 2 : 0);
    for (int i = 0; i < 40; ++i) in.cmd (SAT_I_NOTE, 40 + (i * 5) % 30, i % 4 == 0 ? 600 : 0, i * 0.37, 0.2 + (i % 5) * 0.3, 0.5 + (i % 3) * 0.2);
    in.cmd (SAT_I_NOTES_LOOP, 0, 0, 16);
    in.cmd (SAT_I_NOTE_ON, 62, 0, 1.25, 0, 0.7);
    in.cmd (SAT_I_NOTE_OFF, 62, 0, 3.0);
}

void blocks()
{
    std::printf ("\n-- block length --\n");
    const std::vector<std::vector<int>> schemes = { { 128 }, { 1 }, { 7 }, { 333 }, { 4096 }, randomSizes (11) };
    const long long frames = (long long) (12 * kSr);
    for (int what = 0; what < 2 + SAT_INST_PRESETS; ++what)
    {
        Stereo first;
        bool all = true;
        for (size_t s = 0; s < schemes.size(); ++s)
        {
            Inst in (what == 0 ? SAT_INST_PADBANK : SAT_INST_SYNTH);
            if (what == 0) busyPads (in);
            else if (what <= SAT_INST_PRESETS) busySynth (in, what - 1);
            else { busySynth (in, 3); in.param (SAT_P_SEQUENCE, 1); in.step (0, 0, 2, 0.8); in.step (0, 5, 9, 0.8); }
            const Stereo out = render (in, frames, schemes[s]);
            if (s == 0) { first = out; all = peakOf (out.l) > 0.01f; }
            else all = all && same (first, out);
        }
        char name[128];
        if (what == 0) std::snprintf (name, sizeof name, "pads scene identical at block 1, 7, 128, 333, 4096, random");
        else if (what <= SAT_INST_PRESETS) std::snprintf (name, sizeof name, "synth preset %d scene identical at those block lengths", what - 1);
        else std::snprintf (name, sizeof name, "synth driven by steps identical at those block lengths");
        check (all, name);
    }
    {
        Inst a (SAT_INST_PADBANK);
        busyPads (a);
        const Stereo one = render (a, frames, { 128 });
        sat_inst_reset (a.p);
        a.cmd (SAT_I_NOTE_ON, 45, 0, 2.5, 0, 0.8);
        check (same (one, render (a, frames, { 128 })), "after reset the same take comes out again");
    }
}

// ------------------------------------------------------------------------------- allocation
void allocation()
{
    std::printf ("\n-- allocation --\n");
    Inst pads (SAT_INST_PADBANK), synth (SAT_INST_SYNTH);
    busyPads (pads);
    busySynth (synth, 5);
    std::vector<float> l (128), r (128);
    const long long before = gAllocations;
    for (long long pos = 0; pos < (long long) (20 * kSr); pos += 128)
    {
        sat_inst_process (pads.p, l.data(), r.data(), 128, (double) pos, 1);
        sat_inst_process (synth.p, l.data(), r.data(), 128, (double) pos, 1);
        const int i = (int) (pos / 128);
        if (i % 50 == 0)
        {
            pads.cmd (SAT_I_KIT, (i / 50) % 3);
            pads.cmd (SAT_I_NOTE_ON, 36 + i % 16, 0, -1, 0, 0.9);
            pads.cmd (SAT_I_STYLE, 2, i % 6);
            synth.cmd (SAT_I_NOTE_ON, 50 + i % 20, 0, -1, 0, 0.9);
            synth.cmd (SAT_I_NOTE, 60, 0, 1.0 + i % 9, 0.5, 0.5);
            synth.cmd (SAT_I_PRESET, i % SAT_INST_PRESETS);
            synth.cmd (SAT_I_ALL_OFF);
        }
    }
    check (gAllocations == before, "no operator new in process or command (20 s, kit and preset changes, live notes)");
}

// ---------------------------------------------------------------------------------- clicks
float maxStep (const std::vector<float>& v, long long from, long long to)
{
    float m = 0;
    for (long long i = std::max (1LL, from); i < to && i < (long long) v.size(); ++i)
        m = std::max (m, std::fabs (v[(size_t) i] - v[(size_t) i - 1]));
    return m;
}
// The largest second difference: a click shows here even under a loud smooth signal.
float maxBend (const std::vector<float>& v, long long from, long long to)
{
    float m = 0;
    for (long long i = std::max (2LL, from); i < to && i < (long long) v.size(); ++i)
        m = std::max (m, std::fabs (v[(size_t) i] - 2 * v[(size_t) i - 1] + v[(size_t) i - 2]));
    return m;
}

void pureSynth (Inst& in)
{
    in.param (SAT_P_WAVE1, 0);
    in.param (SAT_P_MIX, 0);
    in.param (SAT_P_CUTOFF_HZ, 20000);
    in.param (SAT_P_ENV_AMOUNT, 0);
    in.param (SAT_P_KEYTRACK, 0);
    in.param (SAT_P_RESONANCE, 0);
    in.param (SAT_P_AMP_A, 0.005);
    in.param (SAT_P_AMP_S, 1.0);
    in.param (SAT_P_AMP_R, 0.2);
    in.param (SAT_P_MONO, 0);
    in.param (SAT_P_LIMITER, 0);
}

void clicks()
{
    std::printf ("\n-- voice stealing --\n");
    const int hit = 48000;
    auto run = [] (int type, int held, bool extra, int burst)
    {
        Inst in (type);
        if (type == SAT_INST_SYNTH) pureSynth (in);
        else
        {
            in.source (0, sine (110, 3.0));
            in.param (SAT_P_LIMITER, 0);
            for (int p = 0; p < 16; ++p) { in.cmd (SAT_I_PAD_SAMPLE, p, 0); in.cmd (SAT_I_PAD_PARAM, p, SAT_PAD_ATTACK_S, 0.005); }
        }
        in.param (SAT_P_LEVEL_DB, -12);
        for (int i = 0; i < held; ++i)
            in.cmd (SAT_I_NOTE_ON, type == SAT_INST_SYNTH ? 33 + i % 24 : 36 + i % 16, 0, -1, 0, 1.0);
        Stereo a = render (in, hit, { 128 });
        if (extra) for (int i = 0; i < burst; ++i) in.cmd (SAT_I_NOTE_ON, type == SAT_INST_SYNTH ? 40 + i : 36 + i % 16, 0, -1, 0, 1.0);
        Stereo b = render (in, 9600, { 128 }, hit);
        a.l.insert (a.l.end(), b.l.begin(), b.l.end());
        return std::make_pair (a.l, std::make_pair (in.get (SAT_R_STOLEN), in.get (SAT_R_REFUSED)));
    };
    for (int type = 0; type < 2; ++type)
    {
        const int limit = type == SAT_INST_PADBANK ? SAT_INST_PAD_VOICES : SAT_INST_SYNTH_VOICES;
        const auto steal = run (type, limit, true, 1);
        const float steady = maxBend (steal.first, hit - 24000, hit);
        const float around = maxBend (steal.first, hit, hit + 960);
        // The control: the same new note when a voice is free, so nothing is stolen.
        const auto room = run (type, limit - 1, true, 1);
        const float control = maxBend (room.first, hit, hit + 960);
        // What cutting a voice dead would look like: one voice's own output vanishes in one sample.
        const auto one = run (type, 1, false, 0);
        float voicePeak = 0;
        for (float s : one.first) voicePeak = std::max (voicePeak, std::fabs (s));
        std::printf ("      %s: largest second difference %.6f while stealing, %.6f for the same note with a voice free, "
                     "%.6f steady; one voice peaks at %.4f\n",
                     type == 0 ? "pads " : "synth", around, control, steady, voicePeak);
        check (steal.second.first >= 1 && room.second.first == 0,
               type == 0 ? "a 33rd pad sound takes a voice" : "a 17th note takes a voice");
        check (around < voicePeak * 0.01f && around < control * 1.5f,
               type == 0 ? "pad stealing adds no click" : "synth stealing adds no click");
        const auto flood = run (type, limit, true, limit * 2);
        const float during = maxBend (flood.first, hit, hit + 960);
        std::printf ("      %s flood of %d at once: stolen %.0f, refused %.0f, largest second difference %.6f\n",
                     type == 0 ? "pads " : "synth", limit * 2, flood.second.first, flood.second.second, during);
        check (during < voicePeak * 0.25f, "a flood past the spare voices drops notes, not clicks");
    }
    {
        Inst in (SAT_INST_PADBANK);
        in.source (0, sine (110, 3.0));
        in.param (SAT_P_LIMITER, 0);
        for (int p = 2; p < 4; ++p)
        {
            in.cmd (SAT_I_PAD_SAMPLE, p, 0);
            in.cmd (SAT_I_PAD_PARAM, p, SAT_PAD_CHOKE, 1);
            in.cmd (SAT_I_PAD_PARAM, p, SAT_PAD_ATTACK_S, 0.005);
        }
        in.cmd (SAT_I_NOTE_ON, 39, 0, -1, 0, 1.0);
        Stereo a = render (in, 24000, { 128 });
        in.cmd (SAT_I_NOTE_ON, 38, 0, -1, 0, 0.001);    // the closed hat, very quiet
        Stereo b = render (in, 4800, { 128 }, 24000);
        const float cut = maxStep (b.l, 0, 4800), tail = peakOf (std::vector<float> (b.l.begin() + 600, b.l.end()));
        std::printf ("      choke: largest step %.5f, level 12 ms later %.1f dB\n", cut, db (tail));
        check (tail < 0.002f && cut < maxStep (a.l, 12000, 24000) * 1.5f, "a choke group cuts the ringing pad without a step");
    }
}

// -------------------------------------------------------------------------------- headroom
void headroom()
{
    std::printf ("\n-- headroom --\n");
    for (int kit = 0; kit < SAT_INST_KITS; ++kit)
    {
        float peaks[2];
        for (int limited = 0; limited < 2; ++limited)
        {
            Inst in (SAT_INST_PADBANK);
            in.cmd (SAT_I_KIT, kit);
            in.param (SAT_P_LIMITER, limited);
            in.param (SAT_P_LEVEL_DB, limited ? -6 : 0);
            for (int p = 0; p < 16; ++p) { in.cmd (SAT_I_PAD_PARAM, p, SAT_PAD_CHOKE, 0); in.cmd (SAT_I_NOTE_ON, 36 + p, 0, -1, 0, 1.0); }
            const Stereo out = render (in, 48000, { 128 });
            peaks[limited] = std::max (peakOf (out.l), peakOf (out.r));
        }
        std::printf ("      kit %d, all 16 pads at once: %.1f dBFS raw at 0 dB; %.2f dBFS after -6 dB and the limiter\n",
                     kit, db (peaks[0]), db (peaks[1]));
        check (peaks[1] <= 0.89126f, "the kit never passes the -1 dBFS ceiling");
    }
    for (int kit = 0; kit < SAT_INST_KITS; ++kit)
    {
        Inst in (SAT_INST_PADBANK);
        std::printf ("      kit %d pad peaks (dBFS) and seconds:", kit);
        bool fine = true;
        for (int p = 0; p < 16; ++p)
        {
            int n = 0;
            const float* s = sat_inst_kit_sound (in.p, kit, p, &n);
            float peak = 0;
            bool finite = true;
            for (int i = 0; i < n; ++i) { peak = std::max (peak, std::fabs (s[i])); finite = finite && std::isfinite (s[i]); }
            int last = n - 1;
            while (last > 0 && std::fabs (s[last]) < 1.0e-4f) --last;
            std::printf (" %.0f/%.2f", db (peak), last / kSr);
            fine = fine && finite && peak > 0.05f && peak <= 1.0f && std::fabs (s[n - 1]) < 1.0e-4f;
        }
        std::printf ("\n");
        check (fine, "every sound is audible, within full scale and ends at silence");
    }
}

// ------------------------------------------------------------------------- notes and pitch
double tone (const std::vector<float>& v, long long from, long long n, double hz)
{
    double re = 0, im = 0;
    for (long long i = 0; i < n; ++i)
    {
        const double w = 0.5 - 0.5 * std::cos (2 * kPi * (double) i / (double) n);
        const double a = 2 * kPi * hz * (double) i / kSr;
        re += w * v[(size_t) (from + i)] * std::cos (a);
        im += w * v[(size_t) (from + i)] * std::sin (a);
    }
    return 4.0 * std::sqrt (re * re + im * im) / (double) n;
}
double hzOf (int midi) { return 440.0 * std::pow (2.0, (midi - 69) / 12.0); }

// Which MIDI notes are sounding (one second of a steady synth).
std::vector<int> heard (const std::vector<float>& v)
{
    std::vector<double> at (128, 0.0);
    double top = 0;
    for (int m = 36; m < 96; ++m) { at[(size_t) m] = tone (v, 9600, 38400, hzOf (m)); top = std::max (top, at[(size_t) m]); }
    std::vector<int> found;
    for (int m = 36; m < 96; ++m)
        if (at[(size_t) m] > top * 0.5 && at[(size_t) m] >= at[(size_t) m - 1] && at[(size_t) m] >= at[(size_t) m + 1]) found.push_back (m);
    return found;
}

void notes()
{
    std::printf ("\n-- notes --\n");
    auto play = [] (int key, int scale, int lock, int chord, int note)
    {
        Inst in (SAT_INST_SYNTH);
        pureSynth (in);
        in.param (SAT_P_KEY, key);
        in.param (SAT_P_SCALE, scale);
        in.param (SAT_P_SCALE_LOCK, lock);
        in.param (SAT_P_CHORD, chord);
        in.cmd (SAT_I_NOTE_ON, note, 0, -1, 0, 1.0);
        return heard (render (in, 48000, { 128 }).l);
    };
    auto is = [] (const std::vector<int>& got, std::vector<int> want)
    {
        if (got != want) { std::printf ("      heard:"); for (int m : got) std::printf (" %d", m); std::printf ("\n"); }
        return got == want;
    };
    check (is (play (9, 1, 0, 0, 61), { 61 }), "scale lock off: C sharp stays C sharp");
    check (is (play (9, 1, 1, 0, 61), { 60 }), "scale lock, A minor: C sharp becomes C");
    check (is (play (9, 1, 1, 0, 66), { 65 }), "scale lock, A minor: F sharp becomes F");
    check (is (play (9, 1, 1, 1, 57), { 57, 60, 64 }), "one note A in A minor: A C E");
    check (is (play (9, 1, 1, 1, 64), { 64, 67, 71 }), "one note E in A minor: E G B");
    check (is (play (0, 0, 1, 1, 59), { 59, 62, 65 }), "one note B in C major: B D F");
    check (is (play (0, 0, 1, 2, 55), { 55, 59, 62, 65 }), "seventh on G in C major: G B D F");
    check (is (play (0, 10, 1, 1, 60), { 60, 64, 67 }), "C major pentatonic borrows the major triad");
    check (is (play (0, 0, 0, 3, 48), { 48, 55 }), "root and fifth");

    // Resampling: a 44.1 kHz sine of 441 Hz an octave up on a 48 kHz pad.
    Inst in (SAT_INST_PADBANK);
    in.source (1, sine (441, 2.0, 44100), 44100);
    in.cmd (SAT_I_PAD_SAMPLE, 5, 1);
    in.cmd (SAT_I_PAD_PARAM, 5, SAT_PAD_PITCH, 12);
    in.cmd (SAT_I_NOTE_ON, 41, 0, -1, 0, 1.0);
    const Stereo out = render (in, 40000, { 128 });
    check (tone (out.l, 4800, 33600, 882) > 0.2 && tone (out.l, 4800, 33600, 441) < 0.01,
           "a 44.1 kHz sample pitched up an octave sounds at twice the frequency");
    // The same pad as a keyboard: notes move the pitch and stop when let go.
    in.param (SAT_P_PITCHED_PAD, 5);
    in.cmd (SAT_I_PAD_PARAM, 5, SAT_PAD_PITCH, 0);
    in.cmd (SAT_I_ALL_OFF);
    render (in, 4800, { 128 });
    in.cmd (SAT_I_NOTE_ON, 67, 0, -1, 0, 1.0);
    const Stereo held = render (in, 24000, { 128 });
    in.cmd (SAT_I_NOTE_OFF, 67, 0, -1);
    const Stereo after = render (in, 24000, { 128 });
    check (tone (held.l, 2400, 19200, 441 * std::pow (2.0, 7.0 / 12.0)) > 0.2
               && peakOf (std::vector<float> (after.l.begin() + 14400, after.l.end())) < 0.001f,
           "a pad played as keys follows the note and stops after the note off");

    // Glide and mono: the second note slides from the first.
    Inst bass (SAT_INST_SYNTH);
    pureSynth (bass);
    bass.param (SAT_P_MONO, 1);
    bass.param (SAT_P_GLIDE_S, 0.1);
    bass.cmd (SAT_I_NOTE_ON, 45, 0, -1, 0, 1.0);
    render (bass, 24000, { 128 });
    bass.cmd (SAT_I_NOTE_ON, 57, 0, -1, 0, 1.0);
    const Stereo glide = render (bass, 48000, { 128 });
    check (bass.get (SAT_R_VOICES) == 1 && tone (glide.l, 0, 2400, 220) < tone (glide.l, 40000, 2400, 220) * 0.6,
           "mono glide: one voice, and the pitch arrives over time");

    // A pad given another kit sound sounds like that sound on its own pad.
    {
        Inst a (SAT_INST_PADBANK), b (SAT_INST_PADBANK);
        a.cmd (SAT_I_PAD_SOUND, 0, 16 + 1);                        // pad 1 takes the second kit's snare
        b.cmd (SAT_I_KIT, 1);
        a.cmd (SAT_I_NOTE_ON, 36, 0, -1, 0, 1.0);
        b.cmd (SAT_I_NOTE_ON, 37, 0, -1, 0, 1.0);
        const Stereo x = render (a, 24000, { 128 }), y = render (b, 24000, { 128 });
        check (peakOf (x.l) > 0.05f && same (x, y), "a swapped pad plays the other kit's sound, sample for sample");
    }

    // One-note mode remembers what is still held.
    {
        Inst m (SAT_INST_SYNTH);
        pureSynth (m);
        m.param (SAT_P_MONO, 1);
        auto note = [&] (int n, bool on) { m.cmd (on ? SAT_I_NOTE_ON : SAT_I_NOTE_OFF, n, 0, -1, 0, 1.0); return render (m, 24000, { 128 }).l; };
        // the asked-for pitch, and nothing near as strong at the other two
        auto only = [] (const std::vector<float>& v, long long from, double hz, double o1, double o2)
        {
            const double a = tone (v, from, 14400, hz);
            return a > 0.02 && a > 10 * tone (v, from, 14400, o1) && a > 10 * tone (v, from, 14400, o2);
        };
        note (45, true);
        const bool up = only (note (57, true), 4800, 220, 110, 165);
        const bool back = only (note (57, false), 4800, 110, 220, 165);
        note (57, true);
        const bool under = only (note (45, false), 4800, 220, 110, 165);       // the lower one let go: nothing moves
        note (57, false);
        const auto after = render (m, 96000, { 128 }).l;
        check (up && back && under && m.get (SAT_R_VOICES) <= 1 && peakOf (std::vector<float> (after.end() - 9600, after.end())) < 0.001f,
               "one-note mode returns to the older held note, and stops when none is held");

        // The same from clip notes: a short note over a long one, and a long one ending underneath.
        Inst c (SAT_INST_SYNTH);
        pureSynth (c);
        c.param (SAT_P_MONO, 1);
        c.cmd (SAT_I_NOTE, 45, 0, 0.0, 4.0, 1.0);
        c.cmd (SAT_I_NOTE, 57, 0, 1.0, 1.0, 1.0);                  // beats 1..2
        c.cmd (SAT_I_NOTE, 52, 0, 3.0, 3.0, 1.0);                  // beats 3..6, the first ends at 4
        const auto out = render (c, 24000 * 10, { 128, 1, 4096, 77 });
        const double e = 440.0 * std::pow (2.0, (52 - 69) / 12.0);
        auto in = [&] (double beat, double hz, double o1, double o2) { return only (out.l, (long long) (beat * 24000) + 4800, hz, o1, o2); };
        check (in (0, 110, 220, e) && in (1, 220, 110, e) && in (2, 110, 220, e) && in (3, e, 110, 220) && in (4.5, e, 110, 220)
                   && peakOf (std::vector<float> (out.l.begin() + 24000 * 9, out.l.end())) < 0.001f,
               "clip notes in one-note mode return to the note still sounding, and end on time");
    }

    // Probability, chain.
    int counts[2] = {};
    for (int pass = 0; pass < 2; ++pass)
    {
        Inst p (SAT_INST_PADBANK);
        impulsePad (p);
        for (int s = 0; s < 16; ++s) p.step (0, s, 0, 1.0, 0.5);
        p.param (SAT_P_SEED, pass == 0 ? 1 : 1);
        counts[pass] = (int) nonZero (render (p, (long long) (125 * kSr), { 128 })).size();
    }
    std::printf ("      probability 0.5: %d of 1000 steps played\n", counts[0]);
    check (counts[0] == counts[1] && counts[0] > 440 && counts[0] < 560, "probability is near its figure and repeats exactly");
    {
        Inst p (SAT_INST_PADBANK);
        impulsePad (p);
        p.step (0, 0, 0, 1.0);
        p.step (1, 3, 0, 1.0);
        p.cmd (SAT_I_CHAIN, 1, 1, 2);
        const auto at = nonZero (render (p, 48000 * 8, { 128 }));
        const int lat = sat_inst_latency (p.p);
        const long long six = 6000;                                          // a sixteenth at 120
        check (at == std::vector<long long> { lat, 19 * six + lat, 32 * six + lat, 51 * six + lat },
               "a chain plays its patterns in order and starts again");
    }
    {
        Inst p (SAT_INST_PADBANK);
        bool fine = true;
        for (int style = 0; style < SAT_INST_PATTERN_STYLES; ++style)
        {
            sat_inst_reset (p.p);
            p.cmd (SAT_I_STYLE, 0, style);
            const Stereo out = render (p, 96000, { 128 });
            fine = fine && peakOf (out.l) > 0.1f && p.get (SAT_R_HITS) > 4;
        }
        check (fine, "all six starting patterns play");
    }
}

// ------------------------------------------------------------------------------------ chop
void chop()
{
    std::printf ("\n-- chop --\n");
    Inst in (SAT_INST_PADBANK);
    const int frames = (int) (8 * kSr);
    std::vector<float> audio ((size_t) frames, 0.0f);
    std::vector<int> truth;
    const int order[] = { 0, 2, 1, 2, 0, 4, 1, 2, 5, 6, 7, 0, 11, 12, 13, 15 };
    for (int i = 0; i < 16; ++i)
    {
        const int at = 4800 + i * 22000 + (i % 3) * 317;
        truth.push_back (at);
        int n = 0;
        const float* s = sat_inst_kit_sound (in.p, 1, order[i], &n);
        for (int k = 0; k < n && at + k < frames; ++k) audio[(size_t) (at + k)] += 0.7f * s[k];
    }
    sat_slices* slices = sat_slices_create (kSr);
    const int found = sat_slices_detect (slices, audio.data(), frames, 0.6);
    double worst = 0;
    int matched = 0;
    for (int t : truth)
    {
        double best = 1e12;
        for (int i = 0; i < sat_slices_count (slices); ++i)
        {
            const double d = sat_slices_at (slices, i) - t;
            if (std::fabs (d) < std::fabs (best)) best = d;
        }
        if (std::fabs (best) < 480) { ++matched; worst = std::max (worst, std::fabs (best)); }
        else std::printf ("      missed the hit at %d (kit pad %d)\n", t, order[(int) (std::find (truth.begin(), truth.end(), t) - truth.begin())]);
    }
    std::printf ("      16 generated hits (Tight kit, one per 0.46 s): %d markers, %d matched, worst error %.0f samples (%.2f ms)\n",
                 found, matched, worst, worst / 48.0);
    check (matched >= 15 && found <= 18, "onsets of clear hits are found, without many extras");
    sat_slices_add (slices, 100);
    sat_slices_remove (slices, truth[3]);
    const int before = sat_slices_count (slices);
    sat_slices_detect (slices, audio.data(), frames, 0.6);
    bool added = false, deleted = true;
    for (int i = 0; i < sat_slices_count (slices); ++i)
    {
        if (sat_slices_at (slices, i) == 100) added = true;
        if (std::fabs (sat_slices_at (slices, i) - truth[3]) < 480) deleted = false;
    }
    check (added && deleted && sat_slices_count (slices) == before, "hand edits survive a new search");
    std::vector<float> silence (48000, 0.0f);
    sat_slices* none = sat_slices_create (kSr);
    check (sat_slices_detect (none, silence.data(), 48000, 1.0) == 0, "silence has no slices");
    sat_slices_destroy (none);
    sat_slices_destroy (slices);
}

// ------------------------------------------------------------------------------------ cost
void cost()
{
    std::printf ("\n-- cost (native, one block of 128 at 48 kHz = 2666.7 us) --\n");
    Inst pads (SAT_INST_PADBANK), synth (SAT_INST_SYNTH);
    pads.source (0, sine (220, 30.0));
    for (int p = 0; p < 16; ++p) { pads.cmd (SAT_I_PAD_SAMPLE, p, 0); pads.cmd (SAT_I_PAD_PARAM, p, SAT_PAD_PITCH, 0.37); }
    pureSynth (synth);
    synth.cmd (SAT_I_PRESET, 5);
    synth.param (SAT_P_AMP_S, 1.0);
    for (int i = 0; i < 16; ++i) { pads.cmd (SAT_I_NOTE_ON, 36 + i, 0, -1, 0, 0.5); synth.cmd (SAT_I_NOTE_ON, 36 + i * 3, 0, -1, 0, 0.5); }
    std::vector<float> l (128), r (128);
    std::vector<double> us;
    for (int b = 0; b < 8000; ++b)
    {
        const auto t0 = std::chrono::steady_clock::now();
        sat_inst_process (pads.p, l.data(), r.data(), 128, (double) b * 128, 1);
        sat_inst_process (synth.p, l.data(), r.data(), 128, (double) b * 128, 1);
        us.push_back (std::chrono::duration<double, std::micro> (std::chrono::steady_clock::now() - t0).count());
    }
    std::sort (us.begin(), us.end());
    std::printf ("      16 resampled pad sounds + 16 synth voices: p50 %.1f us, p95 %.1f us, p99 %.1f us, max %.1f us (%.0f voices)\n",
                 us[us.size() / 2], us[us.size() * 95 / 100], us[us.size() * 99 / 100], us.back(),
                 pads.get (SAT_R_VOICES) + synth.get (SAT_R_VOICES));
    check (pads.get (SAT_R_VOICES) == 16 && synth.get (SAT_R_VOICES) == 16, "the cost run really had 32 voices sounding");
}

} // namespace

int main()
{
    timing();
    blocks();
    allocation();
    clicks();
    headroom();
    notes();
    chop();
    cost();
    std::printf ("\n%d checks, %d failed\n", gChecks, gFailed);
    return gFailed == 0 ? 0 : 1;
}
