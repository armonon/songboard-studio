// Native checks of the engine (no browser). Run by wasm/engine/build-native.sh.
// Every check prints one line; the program returns 1 if any failed.
#include "sattari_engine.h"
#include "fx_api.h"
#include "inst_api.h"
#include "sattari_dsp.h"

#include <atomic>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <new>
#include <thread>
#include <vector>

static std::atomic<long long> gAllocations { 0 };
static std::atomic<long long> gBytes { 0 };
void* operator new (std::size_t n) { ++gAllocations; gBytes += (long long) n; if (void* p = std::malloc (n ? n : 1)) return p; std::abort(); }
void* operator new[] (std::size_t n) { ++gAllocations; gBytes += (long long) n; if (void* p = std::malloc (n ? n : 1)) return p; std::abort(); }
void* operator new (std::size_t n, const std::nothrow_t&) noexcept { ++gAllocations; gBytes += (long long) n; return std::malloc (n ? n : 1); }
void* operator new[] (std::size_t n, const std::nothrow_t&) noexcept { ++gAllocations; gBytes += (long long) n; return std::malloc (n ? n : 1); }
void operator delete (void* p) noexcept { std::free (p); }
void operator delete[] (void* p) noexcept { std::free (p); }
void operator delete (void* p, std::size_t) noexcept { std::free (p); }
void operator delete[] (void* p, std::size_t) noexcept { std::free (p); }

static int gFailed = 0, gChecks = 0;
static void check (bool ok, const char* what, double value = 0)
{
    ++gChecks;
    if (! ok) ++gFailed;
    std::printf ("%s  %s (%.10g)\n", ok ? "ok  " : "FAIL", what, value);
}

static const double kSr = 48000.0;
static const int kTrackChain0 = 0, kReturn0 = SAT_ENGINE_MAX_TRACKS;

struct Rig
{
    sat_engine* e = nullptr;
    std::vector<float> left, right;
    std::vector<float> a, b;

    Rig (int tracks, int tuners, int echoes, int maxBlock = 512) { e = sat_engine_create (kSr, maxBlock, tracks, tuners, echoes); }
    ~Rig() { sat_engine_destroy (e); }
    int cmd (double frame, int type, int p = 0, int q = 0, int r = 0, double x = 0, double y = 0, double z = 0)
    {
        return sat_engine_push (e, frame, type, p, q, r, x, y, z);
    }
    void run (long long frames, int block)
    {
        a.resize ((size_t) block);
        b.resize ((size_t) block);
        for (long long done = 0; done < frames;)
        {
            const int n = (int) std::min<long long> (block, frames - done);
            sat_engine_process (e, a.data(), b.data(), n);
            left.insert (left.end(), a.begin(), a.begin() + n);
            right.insert (right.end(), b.begin(), b.begin() + n);
            done += n;
        }
    }
    // Render without keeping the audio.
    void skip (long long frames, int block)
    {
        a.resize ((size_t) block);
        b.resize ((size_t) block);
        for (long long done = 0; done < frames;)
        {
            const int n = (int) std::min<long long> (block, frames - done);
            sat_engine_process (e, a.data(), b.data(), n);
            done += n;
        }
    }
    double m (int index) const { return sat_engine_mirror (e)[index]; }
    float* source (int slot, int channels, int frames, bool valid = true)
    {
        float* p = sat_engine_source_alloc (e, slot, channels, frames);
        if (valid) cmd (0, SAT_CMD_SOURCE_VALID, slot, 0, 0, frames);
        return p;
    }
};

static unsigned gSeed = 1;
static float noise() { gSeed = gSeed * 1664525u + 1013904223u; return (float) ((double) gSeed / 2147483648.0 - 1.0); }

static double largestDifference (const std::vector<float>& x, const std::vector<float>& y)
{
    if (x.size() != y.size()) return 1e9;
    double worst = 0;
    for (size_t i = 0; i < x.size(); ++i) worst = std::max (worst, (double) std::fabs (x[i] - y[i]));
    return worst;
}

// ---------------------------------------------------------------------------------------------

static void delayCompensation()
{
    std::printf ("-- delay compensation\n");
    // Track 0: an impulse through a 777-sample latent module and the tuner (bypassed: 96 samples),
    // panned left. Track 1: the same impulse dry, panned right, with a send to a return that
    // carries a 100-sample latent module. Everything must arrive on the same sample.
    Rig r (2, 1, 2);
    float* s = r.source (0, 1, 48000);
    s[12000] = 0.25f;        // late enough for the pan smoothing to have finished
    r.cmd (0, SAT_CMD_CLIP_SET, 0, 0, 0, 0.0, 0, 48000);
    r.cmd (0, SAT_CMD_CLIP_SET, 1, 1, 0, 0.0, 0, 48000);
    r.cmd (0, SAT_CMD_INSERT_SET, 0, 0, SAT_FX_LATENCY);
    r.cmd (0, SAT_CMD_INSERT_PARAM, 0, 0, 0, 777);
    r.cmd (0, SAT_CMD_INSERT_SET, 0, 1, SAT_FX_TUNER);
    r.cmd (0, SAT_CMD_INSERT_PARAM, 0, 1, SAT_TUNER_BYPASS, 1);
    r.cmd (0, SAT_CMD_TRACK_PARAM, 0, SAT_TRACK_PAN, 0, -1);
    r.cmd (0, SAT_CMD_TRACK_PARAM, 1, SAT_TRACK_PAN, 0, 1);
    r.cmd (0, SAT_CMD_TRACK_PARAM, 1, SAT_TRACK_SEND_1, 0, 1.0);
    r.cmd (0, SAT_CMD_INSERT_SET, kReturn0, 0, SAT_FX_LATENCY);
    r.cmd (0, SAT_CMD_INSERT_PARAM, kReturn0, 0, 0, 100);
    r.cmd (0, SAT_CMD_PLAY);
    r.run (36000, 128);
    const int latency = sat_engine_latency (r.e);
    check (latency == 777 + 96 + 100 + SAT_ENGINE_LIMITER_LATENCY, "reported latency is 777 + 96 (tuner) + 100 (return) + 64 (limiter)", latency);
    const size_t at = (size_t) (12000 + latency);
    int others = 0;
    for (size_t i = 0; i < r.left.size(); ++i)
        if (i != at && (r.left[i] != 0.0f || r.right[i] != 0.0f)) ++others;
    check (r.left[at] == 0.25f, "latent track: the impulse is on the expected sample, exact value", r.left[at]);
    check (r.right[at] == 0.5f, "dry track and its return copy are on the same sample (0.25 + 0.25)", r.right[at]);
    check (others == 0, "no other sample is non-zero", others);

    // Taking the latent module away moves every path at once.
    r.cmd (0, SAT_CMD_INSERT_SET, 0, 0, SAT_FX_NONE);
    r.cmd (0, SAT_CMD_SEEK, 0, 0, 0, 0.0);
    r.left.clear(); r.right.clear();
    r.run (36000, 128);
    const size_t again = (size_t) (12000 + 96 + 100 + SAT_ENGINE_LIMITER_LATENCY);
    check (r.left[again] == 0.25f && r.right[again] == 0.5f, "after removing the 777-sample module both paths line up again", r.left[again]);
}

// The exact sample position of a beat for a tempo map, worked out here in long double from the
// definition, independently of the engine's code.
struct Map { std::vector<double> beat, bpm; };
static long double exactSample (const Map& m, long double b)
{
    long double s = 0;
    for (size_t i = 0; i < m.beat.size(); ++i)
    {
        const bool last = i + 1 == m.beat.size() || (long double) m.beat[i + 1] > b;
        const long double to = last ? b : (long double) m.beat[i + 1];
        s += (to - (long double) m.beat[i]) * (long double) kSr * 60.0L / (long double) m.bpm[i];
        if (last) break;
    }
    return s;
}
static long double exactBeat (const Map& m, long double sample)
{
    long double s = 0;
    for (size_t i = 0; i < m.beat.size(); ++i)
    {
        const long double perBeat = (long double) kSr * 60.0L / (long double) m.bpm[i];
        if (i + 1 == m.beat.size()) return (long double) m.beat[i] + (sample - s) / perBeat;
        const long double span = ((long double) m.beat[i + 1] - (long double) m.beat[i]) * perBeat;
        if (sample < s + span) return (long double) m.beat[i] + (sample - s) / perBeat;
        s += span;
    }
    return 0;
}

static void sendMap (Rig& r, const Map& m)
{
    r.cmd (0, SAT_CMD_TEMPO_BEGIN);
    for (size_t i = 0; i < m.beat.size(); ++i) r.cmd (0, SAT_CMD_TEMPO_POINT, 0, 0, 0, m.beat[i], m.bpm[i]);
    r.cmd (0, SAT_CMD_TEMPO_END);
}

static void tempoMap()
{
    std::printf ("-- tempo map against the closed form\n");
    const Map map { { 0, 8, 24, 100.5, 2000 }, { 120, 97.3, 180.5, 61.7, 133.33 } };
    for (int block : { 128, 1000 })
    {
        Rig r (1, 0, 0);
        sendMap (r, map);
        r.cmd (0, SAT_CMD_PLAY);
        const long long hour = (long long) (3600 * kSr);
        long double worst = 0;
        long long frames = 0;
        for (int part = 0; part < 60; ++part)
        {
            r.skip (hour / 60, block);
            frames += hour / 60;
            worst = std::max (worst, std::fabs ((long double) r.m (SAT_M_POS_BEATS) - exactBeat (map, (long double) frames)));
        }
        std::printf ("     block %d: one hour, %lld samples, at beat %.6f\n", block, frames, r.m (SAT_M_POS_BEATS));
        check (r.m (SAT_M_POS_SAMPLES) == (double) frames, "position in samples is exactly the samples rendered", r.m (SAT_M_POS_SAMPLES));
        check (worst < 1e-8L, "position in beats agrees with the closed form over an hour, checked every minute (worst, beats)", (double) worst);
    }

    // Clips land on round(exact sample) for their beat, across tempo changes.
    Rig r (1, 0, 0);
    sendMap (r, map);
    float* s = r.source (0, 1, 16);
    s[0] = 0.5f;
    const double beats[] = { 0, 3.25, 8, 11.123456, 24, 57.5, 100.5, 180.0625 };
    int index = 0;
    for (double b : beats) r.cmd (0, SAT_CMD_CLIP_SET, index++, 0, 0, b, 0, 16);
    r.cmd (0, SAT_CMD_PLAY);
    const long long total = (long long) std::ceil ((double) exactSample (map, 181.0L)) + 1000;
    r.run (total, 333);
    int wrong = 0, found = 0;
    for (double b : beats)
    {
        const long long want = (long long) std::floor ((double) exactSample (map, (long double) b) + 0.5) + SAT_ENGINE_LIMITER_LATENCY;
        if (r.left[(size_t) want] != 0.5f) ++wrong;
    }
    for (float v : r.left) if (v != 0.0f) ++found;
    check (wrong == 0 && found == 8, "8 clips across 4 tempo changes each start on round(exact sample)", wrong);
}

static void drumsOnTheTimeline()
{
    std::printf ("-- drums on the timeline\n");
    // A rim shot on every beat, through three tempo changes, for ten minutes. The first sample
    // of every hit must be on round(exact sample of its beat).
    const Map map { { 0, 16, 64, 300 }, { 120, 93.7, 171.3, 88.8 } };
    std::vector<float> reference;
    for (int block : { 128, 333, 1, 4096 })
    {
        Rig r (1, 0, 0);
        sendMap (r, map);
        r.cmd (0, SAT_CMD_TRACK_PARAM, 0, SAT_TRACK_SOURCE, 0, 1);
        for (int step = 0; step < 16; step += 4) r.cmd (0, SAT_CMD_DRUM_PARAM, SAT_DRUMS_CELL + 6 * 64 + step, 0, 0, 1.0);
        r.cmd (0, SAT_CMD_PLAY);
        const long long total = block == 1 ? (long long) (60 * kSr) : (long long) (600 * kSr);
        r.run (total, block);
        if (block == 128)
        {
            // A rim shot rings for under 150 ms and then the kit gives exact zeros, so a hit
            // starts at the first non-zero sample after a silence.
            std::vector<long long> starts;
            long long quiet = 1000;
            for (size_t i = 0; i < r.left.size(); ++i)
            {
                if (r.left[i] == 0.0f) { ++quiet; continue; }
                if (quiet >= 1000) starts.push_back ((long long) i);
                quiet = 0;
            }
            const long double lastBeat = exactBeat (map, (long double) total);
            const long long beatsDue = (long long) std::floor ((double) lastBeat) + 1;
            long long worst = 0;
            const long long offset = SAT_ENGINE_LIMITER_LATENCY;
            for (size_t k = 0, shown = 0; k < starts.size() && shown < 6; ++k)
            {
                const long long want = (long long) std::floor ((double) exactSample (map, (long double) k) + 0.5);
                if (starts[k] - offset != want) { std::printf ("     hit %zu at %lld, wanted %lld\n", k, starts[k] - offset, want); ++shown; }
            }
            for (size_t k = 0; k < starts.size(); ++k)
            {
                const long long want = (long long) std::floor ((double) exactSample (map, (long double) k) + 0.5);
                worst = std::max (worst, (long long) std::llabs (starts[k] - offset - want));
            }
            std::printf ("     ten minutes, %zu hits found, %lld beats due, %g hits counted by the kit\n", starts.size(), beatsDue, r.m (SAT_M_DRUM_HITS));
            check ((long long) starts.size() == beatsDue || (long long) starts.size() + 1 == beatsDue, "one rim shot per beat, none lost or doubled", (double) starts.size());
            check (r.m (SAT_M_DRUM_HITS) == (double) beatsDue || r.m (SAT_M_DRUM_HITS) + 1 == (double) beatsDue, "the kit's own count agrees", r.m (SAT_M_DRUM_HITS));
            check (worst == 0, "every hit is on round(exact sample) across three tempo changes (worst, samples)", (double) worst);
            reference = r.left;
        }
        else
        {
            std::vector<float> head (reference.begin(), reference.begin() + (long) r.left.size());
            char what[96];
            std::snprintf (what, sizeof what, "drums: blocks of %d give the same samples as blocks of 128 (largest difference)", block);
            check (largestDifference (head, r.left) == 0.0, what, largestDifference (head, r.left));
        }
    }

    // A loop: the downbeat at the loop start plays once per pass, and nothing plays twice at the seam.
    Rig r (1, 0, 0);
    r.cmd (0, SAT_CMD_TRACK_PARAM, 0, SAT_TRACK_SOURCE, 0, 1);
    r.cmd (0, SAT_CMD_DRUM_PARAM, SAT_DRUMS_CELL + 6 * 64, 0, 0, 1.0);      // rim on step 0 only
    r.cmd (0, SAT_CMD_LOOP, 1, 0, 0, 4.0, 8.0);
    r.cmd (0, SAT_CMD_SEEK, 0, 0, 0, 4.0);
    r.cmd (0, SAT_CMD_PLAY);
    r.run ((long long) (20 * kSr), 128);       // ten passes of a two-second loop
    check (r.m (SAT_M_LOOP_WRAPS) == 10, "ten loop passes in twenty seconds", r.m (SAT_M_LOOP_WRAPS));
    check (r.m (SAT_M_DRUM_HITS) == 10 || r.m (SAT_M_DRUM_HITS) == 11, "one downbeat per pass, none doubled at the seam", r.m (SAT_M_DRUM_HITS));
}

static void echoLoopExtra()
{
    std::printf ("-- echo: extra delay in the feedback path\n");
    Rig r (1, 0, 1);
    float* s = r.source (0, 1, 8);
    for (int i = 0; i < 8; ++i) s[i] = 0.0f;
    s[0] = 0.5f;
    r.cmd (0, SAT_CMD_INSERT_SET, 0, 0, SAT_FX_ECHO);
    r.cmd (0, SAT_CMD_INSERT_PARAM, 0, 0, 0, 300);
    r.cmd (0, SAT_CMD_INSERT_PARAM, 0, 0, 1, 0.5);
    r.cmd (0, SAT_CMD_INSERT_PARAM, 0, 0, 2, 1.0);
    r.cmd (0, SAT_CMD_INSERT_PARAM, 0, 0, 3, 0.0);
    r.cmd (0, SAT_CMD_INSERT_PARAM, 0, 0, 4, 128.0);
    r.cmd (0, SAT_CMD_CLIP_SET, 0, 0, 0, 0.0, 0, 8);
    r.cmd (0, SAT_CMD_PLAY);
    r.run (2000, 128);
    std::vector<int> at;
    for (size_t i = 0; i < r.left.size(); ++i)
        if (std::fabs (r.left[i]) > 1e-3f) at.push_back ((int) i - SAT_ENGINE_LIMITER_LATENCY);
    check (at.size() >= 3 && at[0] == 300 && at[1] == 728 && at[2] == 1156,
           "first repeat at the delay time, each later one 128 samples further", at.size() > 1 ? at[1] : -1);
}

static void instrumentSteps()
{
    std::printf ("-- instruments: steps follow the engine's tempo map\n");
    std::vector<float> reference;
    for (int block : { 128, 1, 97, 512 })
    {
        Rig r (2, 0, 0);
        float* s = sat_engine_inst_source_alloc (r.e, 0, 0, 1, 8, kSr);
        for (int i = 0; i < 8; ++i) s[i] = i == 0 ? 0.8f : 0.0f;
        const auto inst = [&r] (int command, int a, int b, double x = 0, double y = 0)
        { r.cmd (0, SAT_CMD_INST, 0, command, (a + 1) * 4096 + b, x, y); };
        r.cmd (0, SAT_CMD_TEMPO_BEGIN);
        r.cmd (0, SAT_CMD_TEMPO_POINT, 0, 0, 0, 0.0, 120.0);
        r.cmd (0, SAT_CMD_TEMPO_POINT, 0, 0, 0, 2.0, 60.0);
        r.cmd (0, SAT_CMD_TEMPO_END);
        r.cmd (0, SAT_CMD_TRACK_PARAM, 0, SAT_TRACK_SOURCE, 0, 2);
        inst (SAT_I_SOURCE_VALID, 0, 0, 8);
        inst (SAT_I_PATTERN_CLEAR, -1, 0);
        inst (SAT_I_PAD_SAMPLE, 0, 0);
        for (int step : { 0, 4, 8, 12 }) inst (SAT_I_STEP, 0, step, 1.0, 1.0);
        r.cmd (0, SAT_CMD_PLAY);
        r.a.resize ((size_t) block);
        r.b.resize ((size_t) block);
        r.left.reserve (110000 + 512);
        r.right.reserve (110000 + 512);
        const long start = gAllocations.load();
        r.run (110000, block);
        const long made = gAllocations.load() - start;
        std::vector<int> at;
        for (size_t i = 0; i < r.left.size(); ++i)
            if (std::fabs (r.left[i]) > 1e-3f && (at.empty() || (int) i - at.back() > 1000)) at.push_back ((int) i);
        const int late = (int) r.m (SAT_M_LATENCY);
        const bool onTime = at.size() == 4 && at[0] == late && at[1] == 24000 + late && at[2] == 48000 + late && at[3] == 96000 + late;
        char what[96];
        std::snprintf (what, sizeof what, "blocks of %d: every step is on its sample across a tempo change (latency)", block);
        check (onTime && late == 48 + SAT_ENGINE_LIMITER_LATENCY, what, late);
        check (made == 0, "no operator new while the instrument plays", (double) made);
        if (reference.empty()) reference = r.left;
        else check (largestDifference (reference, r.left) == 0.0, "bit identical to blocks of 128", largestDifference (reference, r.left));
    }
}

// ------------------------------------------------------------------ the effect rack in slots

static std::vector<float> material (int frames)
{
    std::vector<float> x ((size_t) frames);
    unsigned seed = 7;
    for (int i = 0; i < frames; ++i)
    {
        seed = seed * 1664525u + 1013904223u;
        const double burst = i % 12000 < 1200 ? ((double) seed / 2147483648.0 - 1.0) * 0.2 : 0.0;
        x[(size_t) i] = (float) (0.3 * std::sin (2.0 * 3.14159265358979 * 220.0 * i / kSr) + burst);
    }
    return x;
}

static void putRack (Rig& r, int handle, int type, int chain, int slot, double frame = 0)
{
    sat_engine_rack_create (r.e, handle, type);
    sat_engine_rack_prepare (r.e, handle);
    r.cmd (frame, SAT_CMD_INSERT_SET, chain, slot, SAT_FX_RACK, handle);
}

static void putClip (Rig& r, const std::vector<float>& x, int clip, int track)
{
    float* s = r.source (clip, 1, (int) x.size());
    std::copy (x.begin(), x.end(), s);
    r.cmd (0, SAT_CMD_CLIP_SET, clip, track, clip, 0.0, 0, (double) x.size());
}

static void rackSlots()
{
    std::printf ("-- the effect rack in insert slots\n");
    const int frames = 48000;
    const std::vector<float> x = material (frames);
    int wrong = 0, lateWrong = 0;
    double worst = 0;
    long made = 0;
    for (int type = 1; type < SAT_RACK_TYPE_END; ++type)
        for (int block : { 128, 97 })
        {
            // The effect by itself.
            sat_rack* alone = sat_rack_create (type);
            sat_rack_prepare (alone, kSr, 512);
            std::vector<float> l = x, rr = x;
            for (int done = 0; done < frames; done += 128)
            {
                const int n = std::min (128, frames - done);
                sat_rack_set_transport (alone, 120.0, done / 24000.0, 1);
                sat_rack_process (alone, l.data() + done, rr.data() + done, l.data() + done, rr.data() + done, n);
            }
            const int latency = sat_rack_latency (alone);
            sat_rack_destroy (alone);

            Rig r (1, 0, 0);
            putRack (r, 0, type, 0, 0);
            putClip (r, x, 0, 0);
            r.cmd (0, SAT_CMD_MASTER_PARAM, SAT_MASTER_LIMITER, 0, 0, 0);
            r.cmd (0, SAT_CMD_PLAY);
            r.left.reserve (frames + 512);
            r.right.reserve (frames + 512);
            r.a.resize ((size_t) block);
            r.b.resize ((size_t) block);
            const long before = gAllocations.load();
            r.run (frames, block);
            made += gAllocations.load() - before;
            if ((int) r.m (SAT_M_LATENCY) != latency + SAT_ENGINE_LIMITER_LATENCY) ++lateWrong;
            double off = 0;
            for (int i = 0; i + SAT_ENGINE_LIMITER_LATENCY < frames; ++i)
                off = std::max (off, (double) std::fabs (r.left[(size_t) i + SAT_ENGINE_LIMITER_LATENCY] - l[(size_t) i]));
            // The echo and the rest of the tempo-following effects see the same transport.
            worst = std::max (worst, off);
            if (off > 1e-6) { ++wrong; std::printf ("     type %d, blocks of %d: differs by %g\n", type, block, off); }
        }
    check (wrong == 0, "all 13 effects in a slot give the effect's own output (worst difference)", worst);
    check (lateWrong == 0, "and the engine reports each one's latency", lateWrong);
    check (made == 0, "no operator new while they play", (double) made);
}

static void rackAlignment()
{
    std::printf ("-- the effect rack: delay compensation, returns and the master chain\n");
    std::vector<float> x (4000, 0.0f);
    x[1000] = 0.25f;
    Rig r (2, 0, 0);
    putRack (r, 0, SAT_RACK_LIMITER, 0, 0);          // 127 samples late
    putRack (r, 1, SAT_RACK_LIMITER, SAT_ENGINE_MASTER_CHAIN, 0);
    putClip (r, x, 0, 0);
    putClip (r, x, 1, 1);
    r.cmd (0, SAT_CMD_PLAY);
    r.run (4000, 128);
    const int latency = (int) r.m (SAT_M_LATENCY);
    int others = 0;
    for (size_t i = 0; i < r.left.size(); ++i) if (i != (size_t) (1000 + latency) && std::fabs (r.left[i]) > 1e-6f) ++others;
    check (latency == 127 + 127 + SAT_ENGINE_LIMITER_LATENCY, "latency: the track's effect, the master's and the engine's", latency);
    check (std::fabs (r.left[(size_t) (1000 + latency)] - 0.5f) < 1e-5f && others == 0,
           "the delayed track and the dry one arrive on the same sample", r.left[(size_t) (1000 + latency)]);
}

static void rackChanges()
{
    std::printf ("-- the effect rack: adding and removing while playing\n");
    const int frames = 96000;
    std::vector<float> x ((size_t) frames);
    for (int i = 0; i < frames; ++i) x[(size_t) i] = (float) (0.3 * std::sin (2.0 * 3.14159265358979 * 220.0 * i / kSr));
    Rig r (2, 0, 0);
    putClip (r, x, 0, 0);
    putClip (r, x, 1, 1);
    sat_engine_rack_create (r.e, 0, SAT_RACK_SATURATION);
    sat_engine_rack_param (r.e, 0, 1, 3.0);
    sat_engine_rack_prepare (r.e, 0);
    sat_engine_rack_create (r.e, 1, SAT_RACK_LIMITER);
    sat_engine_rack_prepare (r.e, 1);
    r.cmd (0, SAT_CMD_PLAY);
    r.cmd (12000, SAT_CMD_INSERT_SET, 0, 0, SAT_FX_RACK, 0);      // add: 32 samples of latency
    r.cmd (36000, SAT_CMD_INSERT_SET, 1, 0, SAT_FX_RACK, 1);      // add on the other track: 127
    r.cmd (60000, SAT_CMD_INSERT_SET, 0, 0, SAT_FX_NONE);         // remove
    r.run (frames, 128);
    // A click is a step far bigger than the signal's own; silence is a gap.
    double step = 0;
    int gaps = 0, quiet = 0;
    for (int i = 1000; i < frames - 100; ++i)
    {
        step = std::max (step, (double) std::fabs (r.left[(size_t) i] - r.left[(size_t) i - 1]));
        quiet = std::fabs (r.left[(size_t) i]) < 0.01f ? quiet + 1 : 0;
        if (quiet == 64) ++gaps;
    }
    check (step < 0.025, "no step larger than the signal's own through three changes", step);
    check (gaps == 0, "and no gap", gaps);
    sat_engine_rack_free (r.e, 1);
    r.run (4800, 128);
    check ((int) r.m (SAT_M_LATENCY) == SAT_ENGINE_LIMITER_LATENCY, "freeing an effect takes it out of its slot", r.m (SAT_M_LATENCY));
}

// ------------------------------------------------------------------ recording

// A rig with an input: the input at engine frame f is a number that names f.
struct InputRig
{
    sat_engine* e;
    std::vector<float> left, right, in, take, takeRight;
    int64_t at = 0;
    InputRig() : e (sat_engine_create (kSr, 512, 2, 0, 0)) { sat_engine_record_prepare (e, 2.0); }
    ~InputRig() { sat_engine_destroy (e); }
    static float value (int64_t f) { return (float) (f % 100000) * 1.0e-6f; }
    void cmd (double frame, int type, int a = 0, int b = 0, int c = 0, double x = 0, double y = 0, double z = 0)
    {
        sat_engine_push (e, frame, type, a, b, c, x, y, z);
    }
    void run (int frames, int block, bool signal = true)
    {
        std::vector<float> l ((size_t) block), r ((size_t) block), x ((size_t) block), got ((size_t) 8192);
        for (int done = 0; done < frames; done += block)
        {
            const int n = std::min (block, frames - done);
            for (int k = 0; k < n; ++k) x[(size_t) k] = signal ? value (at + k) : 0.0f;
            sat_engine_process_in (e, x.data(), nullptr, l.data(), r.data(), n);
            left.insert (left.end(), l.begin(), l.begin() + n);
            at += n;
            int read;
            while ((read = sat_engine_record_read (e, got.data(), 4096)) > 0)
            {
                take.insert (take.end(), got.begin(), got.begin() + read);
                takeRight.insert (takeRight.end(), got.begin() + 4096, got.begin() + 4096 + read);
            }
        }
    }
    double m (int i) const { return sat_engine_mirror (e)[i]; }
    // The engine frame a take sample came from.
    bool fromFrame (size_t i, int64_t f) const { return i < take.size() && take[i] == value (f) && takeRight[i] == value (f); }
};

static std::vector<int> onsetsOf (const std::vector<float>& x, float threshold)
{
    std::vector<int> found;
    int quiet = 100000;
    for (size_t i = 0; i < x.size(); ++i)
    {
        if (std::fabs (x[i]) > threshold) { if (quiet > 2000) found.push_back ((int) i); quiet = 0; }
        else ++quiet;
    }
    return found;
}

static void recording()
{
    std::printf ("-- recording: count-in, take start, click, monitoring, loop passes\n");
    const int beat = 24000;                                   // 120 bpm
    const int latency = SAT_ENGINE_LIMITER_LATENCY;
    for (int block : { 128, 1, 97, 512 })
    {
        InputRig r;
        r.cmd (0, SAT_CMD_ARM, 0, 1, 0);
        r.cmd (1000, SAT_CMD_RECORD, 0, 0, 0, 8.0, 700.0, 4.0);   // bar 3, 700 frames of round trip
        r.run (1000 + 6 * beat, block);
        // Count-in from frame 1000 for four beats; the transport is on beat 8 at 97000.
        const size_t wanted = (size_t) (2 * beat - 700);
        bool ok = r.take.size() == wanted && r.fromFrame (0, 1000 + 4 * beat + 700)
                  && r.fromFrame (wanted - 1, 1000 + 4 * beat + 700 + (int64_t) wanted - 1);
        check (ok, "count-in: the take opens on the input 700 frames after its beat, to the sample (blocks)", block);
        const std::vector<int> clicks = onsetsOf (r.left, 0.05f);
        bool four = clicks.size() == 4;
        for (size_t i = 0; four && i < 4; ++i) four = clicks[i] == 1000 + (int) i * beat + latency;
        check (four, "four clicks, each on its beat of the count-in, and none after (click off)", (double) clicks.size());
    }
    {
        InputRig r;
        r.cmd (0, SAT_CMD_ARM, 0, 1, 0);
        r.cmd (0, SAT_CMD_CLICK, 1, 0, 0, 0.8);
        r.cmd (0, SAT_CMD_RECORD, 0, 0, 0, 0.0, 0.0, 0.0);
        r.run (5 * beat, 128, false);
        double top = 0;
        for (float v : r.take) top = std::max (top, (double) std::fabs (v));
        check (onsetsOf (r.left, 0.05f).size() == 5 && top == 0.0, "the metronome is heard on every beat and is never in the take", top);
    }
    {
        InputRig r;                                             // punch in while playing
        r.cmd (0, SAT_CMD_ARM, 0, 1, 0);
        r.cmd (500, SAT_CMD_PLAY);
        r.cmd (600, SAT_CMD_RECORD, 0, 0, 0, 2.0, 0.0, 0.0);
        r.cmd (600, SAT_CMD_RECORD_STOP, 0, 0, 0, -1.0);        // cancels while still waiting ...
        r.cmd (700, SAT_CMD_RECORD, 0, 0, 0, 2.0, 0.0, 0.0);    // ... asked again
        r.cmd (700 + 100, SAT_CMD_LOOP, 0, 0, 0, 0, 0);
        r.run (beat, 128);
        r.cmd (0, SAT_CMD_INSERT_PARAM, 0, 0, 0, 0);
        r.run (beat + 2000, 128);
        check (r.fromFrame (0, 500 + 2 * beat), "playing: the take opens when the transport reaches its beat", (double) r.take.size());
        r.cmd (0, SAT_CMD_RECORD_STOP, 0, 0, 0, 3.0);
        r.run (2 * beat, 97);
        check (r.take.size() == (size_t) beat && r.fromFrame ((size_t) beat - 1, 500 + 3 * beat - 1),
               "and ends on the beat it was told to, to the sample", (double) r.take.size());
    }
    {
        InputRig r;                                             // loop passes
        r.cmd (0, SAT_CMD_ARM, 0, 1, 0);
        r.cmd (0, SAT_CMD_LOOP, 1, 0, 0, 0.0, 2.0);
        r.cmd (0, SAT_CMD_RECORD, 0, 0, 0, 0.0, 300.0, 0.0);
        r.run (5 * 2 * beat / 2, 128);                          // two and a half passes
        r.cmd (0, SAT_CMD_STOP);
        r.run (2000, 128);
        double marks[8];
        const int count = sat_engine_record_marks (r.e, marks, 8);
        check (count == 2 && marks[0] == 2.0 * beat && marks[1] == 4.0 * beat, "loop passes are marked on the sample", count > 0 ? marks[0] : -1);
        check (r.take.size() == (size_t) (5 * beat) && r.fromFrame (0, 300) && r.fromFrame (r.take.size() - 1, 300 + 5 * beat - 1),
               "one unbroken take, all of it, including the round trip's tail", (double) r.take.size());
        check (r.m (SAT_M_REC_LOST) == 0 && r.m (SAT_M_REC_STATE) == 0, "nothing lost, and the take is closed", r.m (SAT_M_REC_LOST));
    }
    {
        InputRig r;                                             // monitoring
        r.cmd (0, SAT_CMD_ARM, 0, 1, 1);
        r.cmd (0, SAT_CMD_INSERT_SET, 0, 0, SAT_FX_GAIN);
        r.cmd (0, SAT_CMD_INSERT_PARAM, 0, 0, 0, -6.020599913);       // gain: half
        r.run (48000, 128);
        const size_t i = 40000;
        check (std::fabs (r.left[i] - 0.5f * InputRig::value ((int64_t) i - latency)) < 1e-6f,
               "monitoring through the track's effects, as late as the engine", r.left[i]);
        r.cmd (0, SAT_CMD_ARM, 0, 1, 2);
        r.run (24000, 128);
        const size_t j = 70000;
        check (std::fabs (r.left[j] - InputRig::value ((int64_t) j)) < 1e-6f, "direct monitoring: no effects and no delay", r.left[j]);
        const long before = gAllocations.load();
        r.left.reserve (400000);
        const long reserved = gAllocations.load() - before;
        r.cmd (0, SAT_CMD_CLICK, 1, 0, 0, 0.5);
        r.cmd (0, SAT_CMD_RECORD, 0, 0, 0, 0.0, 100.0, 2.0);
        std::vector<float> l (128), rr (128), x (128, 0.1f), got (8192);
        const long start = gAllocations.load();
        for (int b = 0; b < 800; ++b)
        {
            sat_engine_process_in (r.e, x.data(), nullptr, l.data(), rr.data(), 128);
            sat_engine_record_read (r.e, got.data(), 4096);
        }
        check (gAllocations.load() - start == 0, "no operator new while counting in, clicking and recording", (double) reserved);
    }
}

static void loopWrap()
{
    std::printf ("-- loop wrap\n");
    // The source holds its own frame number, so the output says which frame was played.
    const int frames = 200000;
    std::vector<float> reference;
    for (int block : { 128, 333, 1 })
    {
        Rig r (1, 0, 0);
        float* s = r.source (0, 1, frames);
        for (int i = 0; i < frames; ++i) s[i] = (float) (i + 1) / 16777216.0f;
        r.cmd (0, SAT_CMD_CLIP_SET, 0, 0, 0, 0.0, 0, frames);
        r.cmd (0, SAT_CMD_LOOP, 1, 0, 0, 2.0, 3.37);       // 120 bpm: samples 48000 .. 80880
        r.cmd (0, SAT_CMD_PLAY);
        r.run (300000, block);
        const long long start = 48000, end = 80880;
        long long wrong = 0, position = 0;
        for (size_t i = SAT_ENGINE_LIMITER_LATENCY; i < r.left.size(); ++i)
        {
            if (r.left[i] != (float) (position + 1) / 16777216.0f) ++wrong;
            if (++position == end) position = start;
        }
        char what[96];
        std::snprintf (what, sizeof what, "blocks of %d: every sample is the expected frame, through %g wraps (wrong samples)", block, r.m (SAT_M_LOOP_WRAPS));
        check (wrong == 0 && r.m (SAT_M_LOOP_WRAPS) == 7, what, (double) wrong);
    }
}

static double settled (Rig& r)
{
    r.left.clear(); r.right.clear();
    r.run (24000, 128);
    return r.left.back();
}

static void muteSoloSends()
{
    std::printf ("-- mute, solo, sends, pan, gain\n");
    Rig r (3, 0, 0);
    const float levels[3] = { 0.1f, 0.2f, 0.04f };
    for (int t = 0; t < 3; ++t)
    {
        float* s = r.source (t, 1, 480000);
        for (int i = 0; i < 480000; ++i) s[i] = levels[t];
        r.cmd (0, SAT_CMD_CLIP_SET, t, t, t, 0.0, 0, 480000);
    }
    r.cmd (0, SAT_CMD_PLAY);
    auto near = [] (double got, double want) { return std::fabs (got - want) < 2e-6; };
    double v = settled (r);
    check (near (v, 0.34), "three tracks sum (0.1 + 0.2 + 0.04)", v);
    r.cmd (0, SAT_CMD_TRACK_PARAM, 1, SAT_TRACK_MUTE, 0, 1);
    v = settled (r);
    check (near (v, 0.14), "track 2 muted", v);
    r.cmd (0, SAT_CMD_TRACK_PARAM, 1, SAT_TRACK_MUTE, 0, 0);
    r.cmd (0, SAT_CMD_TRACK_PARAM, 2, SAT_TRACK_SOLO, 0, 1);
    v = settled (r);
    check (near (v, 0.04), "track 3 solo: only it is heard", v);
    r.cmd (0, SAT_CMD_TRACK_PARAM, 0, SAT_TRACK_SOLO, 0, 1);
    v = settled (r);
    check (near (v, 0.14), "tracks 1 and 3 solo", v);
    r.cmd (0, SAT_CMD_TRACK_PARAM, 0, SAT_TRACK_SOLO, 0, 0);
    r.cmd (0, SAT_CMD_TRACK_PARAM, 2, SAT_TRACK_SOLO, 0, 0);
    r.cmd (0, SAT_CMD_TRACK_PARAM, 0, SAT_TRACK_SEND_1, 0, 0.5);
    r.cmd (0, SAT_CMD_TRACK_PARAM, 1, SAT_TRACK_SEND_2, 0, 0.25);
    v = settled (r);
    check (near (v, 0.34 + 0.05 + 0.05), "send 1 at 0.5 from track 1 and send 2 at 0.25 from track 2 add 0.05 each", v);
    r.cmd (0, SAT_CMD_TRACK_PARAM, kReturn0, SAT_TRACK_MUTE, 0, 1);
    r.cmd (0, SAT_CMD_TRACK_PARAM, kReturn0 + 1, SAT_TRACK_GAIN_DB, 0, -6.0206);
    v = settled (r);
    check (near (v, 0.34 + 0.025), "return 1 muted, return 2 at -6 dB", v);
    r.cmd (0, SAT_CMD_TRACK_PARAM, 0, SAT_TRACK_MUTE, 0, 1);
    v = settled (r);
    check (near (v, 0.24 + 0.025), "a muted track sends nothing (sends are after the fader)", v);
    r.cmd (0, SAT_CMD_TRACK_PARAM, 0, SAT_TRACK_MUTE, 0, 0);
    r.cmd (0, SAT_CMD_TRACK_PARAM, 0, SAT_TRACK_SEND_1, 0, 0);
    r.cmd (0, SAT_CMD_TRACK_PARAM, 1, SAT_TRACK_SEND_2, 0, 0);
    r.cmd (0, SAT_CMD_TRACK_PARAM, 1, SAT_TRACK_PAN, 0, 1);
    r.cmd (0, SAT_CMD_TRACK_PARAM, 2, SAT_TRACK_GAIN_DB, 0, 6.0206);
    v = settled (r);
    r.skip (5 * 48000, 128);        // the RMS meter averages over 300 ms
    check (near (v, 0.1 + 0.08) && near (r.right.back(), 0.1 + 0.2 + 0.08), "track 2 panned right leaves the left side; track 3 at +6 dB", v);
    check (near (r.m (SAT_M_CHAINS + 2), 0.2) && std::fabs (r.m (SAT_M_CHAINS + 3) - 0.2 / std::sqrt (2.0)) < 1e-4,
           "track 2 meter: peak 0.2, RMS 0.2 / sqrt 2 (one side only)", r.m (SAT_M_CHAINS + 3));
    check (near (r.m (SAT_M_MASTER_PEAK_R), 0.38), "master meter, right side", r.m (SAT_M_MASTER_PEAK_R));
}

static void dropNotStop()
{
    std::printf ("-- drop, not stop\n");
    Rig r (2, 0, 0);
    float* s = r.source (0, 1, 48000, false);
    for (int i = 0; i < 48000; ++i) s[i] = 0.25f + 0.25f * (float) i / 48000.0f;
    r.cmd (0, SAT_CMD_SOURCE_VALID, 0, 0, 0, 10000);            // only the first 10,000 frames are there
    r.cmd (0, SAT_CMD_CLIP_SET, 0, 0, 0, 0.0, 0, 48000);
    r.cmd (0, SAT_CMD_CLIP_SET, 1, 1, 5, 0.0, 0, 24000);        // a source that was never loaded
    r.cmd (0, SAT_CMD_PLAY);
    r.run (48000 + SAT_ENGINE_LIMITER_LATENCY, 128);
    long long wrong = 0;
    for (int i = 0; i < 48000; ++i)
        if (r.left[(size_t) (i + SAT_ENGINE_LIMITER_LATENCY)] != (i < 10000 ? s[i] : 0.0f)) ++wrong;
    check (wrong == 0, "the ready part plays, the rest is silence (wrong samples)", (double) wrong);
    check (r.m (SAT_M_DROPPED_FRAMES) == 38000 + 24000, "dropped frames counted: 38,000 + 24,000", r.m (SAT_M_DROPPED_FRAMES));
    check (r.m (SAT_M_DROPPED_BLOCKS) > 0, "dropped blocks counted", r.m (SAT_M_DROPPED_BLOCKS));
    check (r.m (SAT_M_PLAYING) == 1 && r.m (SAT_M_POS_SAMPLES) == 48000 + SAT_ENGINE_LIMITER_LATENCY, "the transport kept running", r.m (SAT_M_POS_SAMPLES));
    const double before = r.m (SAT_M_DROPPED_FRAMES);
    r.cmd (0, SAT_CMD_SOURCE_VALID, 0, 0, 0, 48000);
    r.cmd (0, SAT_CMD_CLIP_CLEAR, 1);
    r.cmd (0, SAT_CMD_SEEK, 0, 0, 0, 0.0);
    r.left.clear(); r.right.clear();
    r.run (48000 + SAT_ENGINE_LIMITER_LATENCY, 128);
    wrong = 0;
    for (int i = 0; i < 48000; ++i)
        if (r.left[(size_t) (i + SAT_ENGINE_LIMITER_LATENCY)] != s[i]) ++wrong;
    check (wrong == 0 && r.m (SAT_M_DROPPED_FRAMES) == before, "once the audio arrives the clip plays whole and the counter stops", (double) wrong);
}

static void commandTiming()
{
    std::printf ("-- commands land on their frame\n");
    for (int block : { 128, 333, 1 })
    {
        Rig r (1, 0, 0);
        float* s = r.source (0, 1, 48000);
        for (int i = 0; i < 48000; ++i) s[i] = 0.125f;
        r.cmd (0, SAT_CMD_CLIP_SET, 0, 0, 0, 0.0, 0, 48000);
        r.cmd (0, SAT_CMD_INSERT_SET, 0, 0, SAT_FX_GAIN);
        r.cmd (1000, SAT_CMD_PLAY);                             // not a block edge
        r.cmd (5001, SAT_CMD_INSERT_PARAM, 0, 0, 0, 6.0206);
        r.cmd (9000, SAT_CMD_STOP);
        r.run (12000, block);
        long long wrong = 0;
        const float doubled = 0.125f * (float) std::pow (10.0, 6.0206 / 20.0);
        for (int i = 0; i < 12000 - SAT_ENGINE_LIMITER_LATENCY; ++i)
        {
            const float want = i < 1000 || i >= 9000 ? 0.0f : (i < 5001 ? 0.125f : doubled);
            if (r.left[(size_t) (i + SAT_ENGINE_LIMITER_LATENCY)] != want) ++wrong;
        }
        char what[112];
        std::snprintf (what, sizeof what, "blocks of %d: play at frame 1000, gain at 5001, stop at 9000, each on its sample (wrong samples)", block);
        check (wrong == 0, what, (double) wrong);
        check (r.m (SAT_M_POS_SAMPLES) == 8000 && r.m (SAT_M_LATE_COMMANDS) == 0, "position stopped at 8000 samples; no late commands", r.m (SAT_M_POS_SAMPLES));
    }
    Rig r (1, 0, 0);
    r.skip (4096, 128);
    r.cmd (100, SAT_CMD_PLAY);                                  // already past
    r.skip (128, 128);
    check (r.m (SAT_M_LATE_COMMANDS) == 1 && r.m (SAT_M_PLAYING) == 1, "a command stamped in the past is applied at once and counted as late", r.m (SAT_M_LATE_COMMANDS));
    int accepted = 0;
    for (int i = 0; i < SAT_ENGINE_QUEUE + 5; ++i) accepted += r.cmd (0, SAT_CMD_SIGNATURE, 3, 4);
    r.skip (128, 128);
    check (accepted == SAT_ENGINE_QUEUE && r.m (SAT_M_QUEUE_FULL) == 5, "a full queue refuses the push and counts it; nothing breaks", r.m (SAT_M_QUEUE_FULL));
    check (r.m (SAT_M_SIG_NUM) == 3, "time signature reaches the mirror", r.m (SAT_M_SIG_NUM));
}

// A busy scene: used for block-size independence and for the allocation count.
static void busyScene (Rig& r)
{
    gSeed = 7;
    const int frames = 96000;
    for (int t = 0; t < 5; ++t)
    {
        float* s = r.source (t, t == 1 ? 2 : 1, frames);
        double phase = 0;
        for (int i = 0; i < frames; ++i)
        {
            const double time = i / kSr;
            if (t == 0)
            {
                // A sung-like line for the tuner: six harmonics, a little flat, with vibrato.
                const double midi = 57 + (int) (time / 0.5) % 5 * 2 - 0.3 + 0.15 * std::sin (2 * 3.14159265 * 5.5 * time);
                phase += 2 * 3.14159265 * 440.0 * std::pow (2.0, (midi - 69) / 12.0) / kSr;
                double v = 0;
                for (int h = 1; h <= 6; ++h) v += std::sin (phase * h) / h;
                s[i] = (float) (0.2 * v);
            }
            else
            {
                s[i] = 0.2f * noise();
                if (t == 1) s[frames + i] = 0.2f * noise();
            }
        }
    }
    r.cmd (0, SAT_CMD_TEMPO_BEGIN);
    r.cmd (0, SAT_CMD_TEMPO_POINT, 0, 0, 0, 0, 120);
    r.cmd (0, SAT_CMD_TEMPO_POINT, 0, 0, 0, 4, 97.3);
    r.cmd (0, SAT_CMD_TEMPO_POINT, 0, 0, 0, 9, 141);
    r.cmd (0, SAT_CMD_TEMPO_END);
    for (int t = 0; t < 5; ++t)
    {
        r.cmd (0, SAT_CMD_CLIP_SET, t, t, t, 0.37 * t, 0, frames);
        r.cmd (0, SAT_CMD_CLIP_SET, 8 + t, t, t, 6.0 + 0.11 * t, 1000 * t, frames - 1000 * t);
        r.cmd (0, SAT_CMD_TRACK_PARAM, t, SAT_TRACK_PAN, 0, -0.8 + 0.4 * t);
        r.cmd (0, SAT_CMD_TRACK_PARAM, t, SAT_TRACK_GAIN_DB, 0, -3.0 - t);
        r.cmd (0, SAT_CMD_TRACK_PARAM, t, SAT_TRACK_SEND_1, 0, 0.2);
        r.cmd (0, SAT_CMD_TRACK_PARAM, t, SAT_TRACK_SEND_2, 0, 0.1 * t);
        r.cmd (0, SAT_CMD_INSERT_SET, t, 0, SAT_FX_EQ);
        r.cmd (0, SAT_CMD_INSERT_PARAM, t, 0, 0, t % 5);
        r.cmd (0, SAT_CMD_INSERT_PARAM, t, 0, 1, 300.0 * (t + 1));
        r.cmd (0, SAT_CMD_INSERT_PARAM, t, 0, 2, 4.0 - 2.0 * t);
        r.cmd (0, SAT_CMD_INSERT_SET, t, 1, SAT_FX_GAIN);
        r.cmd (0, SAT_CMD_INSERT_PARAM, t, 1, 0, 1.5);
    }
    r.cmd (0, SAT_CMD_INSERT_SET, 0, 2, SAT_FX_TUNER);
    r.cmd (0, SAT_CMD_INSERT_SET, 2, 2, SAT_FX_ECHO);
    r.cmd (0, SAT_CMD_INSERT_PARAM, 2, 2, 0, 9000);
    r.cmd (0, SAT_CMD_INSERT_PARAM, 2, 2, 1, 0.6);
    r.cmd (0, SAT_CMD_INSERT_SET, 3, 2, SAT_FX_LATENCY);
    r.cmd (0, SAT_CMD_INSERT_PARAM, 3, 2, 0, 333);
    r.cmd (0, SAT_CMD_INSERT_SET, kReturn0, 0, SAT_FX_ECHO);
    r.cmd (0, SAT_CMD_INSERT_PARAM, kReturn0, 0, 2, 1.0);
    r.cmd (0, SAT_CMD_INSERT_SET, kReturn0 + 1, 0, SAT_FX_EQ);
    r.cmd (0, SAT_CMD_INSERT_PARAM, kReturn0 + 1, 0, 0, 4);
    r.cmd (0, SAT_CMD_TRACK_PARAM, 5, SAT_TRACK_SOURCE, 0, 1);
    r.cmd (0, SAT_CMD_DRUM_PARAM, SAT_DRUMS_SWING, 0, 0, 0.3);
    for (int step = 0; step < 16; ++step)
    {
        if (step % 4 == 0) r.cmd (0, SAT_CMD_DRUM_PARAM, SAT_DRUMS_CELL + step, 0, 0, 1.0);
        if (step % 8 == 4) r.cmd (0, SAT_CMD_DRUM_PARAM, SAT_DRUMS_CELL + 64 + step, 0, 0, 0.9);
        r.cmd (0, SAT_CMD_DRUM_PARAM, SAT_DRUMS_CELL + 128 + step, 0, 0, 0.5);
    }
    r.cmd (0, SAT_CMD_MASTER_PARAM, SAT_MASTER_GAIN_DB, 0, 0, 3.0);
    r.cmd (0, SAT_CMD_LOOP, 1, 0, 0, 3.0, 11.5);
    r.cmd (777, SAT_CMD_PLAY);
    r.cmd (40001, SAT_CMD_TRACK_PARAM, 1, SAT_TRACK_MUTE, 0, 1);
    r.cmd (61234, SAT_CMD_TRACK_PARAM, 1, SAT_TRACK_MUTE, 0, 0);
    r.cmd (61234, SAT_CMD_TRACK_PARAM, 4, SAT_TRACK_SOLO, 0, 1);
    r.cmd (90000, SAT_CMD_TRACK_PARAM, 4, SAT_TRACK_SOLO, 0, 0);
    r.cmd (150000, SAT_CMD_SEEK, 0, 0, 0, 1.5);
    r.cmd (200000, SAT_CMD_INSERT_PARAM, 2, 0, 2, -9.0);
    r.cmd (333333, SAT_CMD_STOP);
    r.cmd (350000, SAT_CMD_PLAY);
}

static void anyBlockSize()
{
    std::printf ("-- the same output at any block size\n");
    const long long total = 480000;
    std::vector<float> left, right;
    for (int block : { 128, 1, 64, 333, 512, 4096 })
    {
        Rig r (6, 1, 4);
        busyScene (r);
        r.run (total, block);
        double peak = 0;
        for (float v : r.left) peak = std::max (peak, (double) std::fabs (v));
        if (block == 128)
        {
            left = r.left;
            right = r.right;
            std::printf ("     scene: 6 tracks, tuner, EQ, echo, latent module, drums with swing, sends, loop, tempo changes; peak %.4f, limiter low %.3f, wraps %g\n",
                         peak, r.m (SAT_M_LIMITER_GAIN), r.m (SAT_M_LOOP_WRAPS));
            double ceiling = std::pow (10.0, -1.0 / 20.0), energy = 0;
            for (float v : r.left) energy += (double) v * v;
            check (peak <= ceiling + 1e-7, "the limiter holds the output at or under the ceiling (-1 dBFS)", peak);
            check (energy > 100.0, "the scene is audible", energy);
            check (r.m (SAT_M_FX_REFUSED) == 0 && r.m (SAT_M_DROPPED_FRAMES) == 0, "no insert refused, nothing dropped", r.m (SAT_M_FX_REFUSED));
            continue;
        }
        char what[96];
        std::snprintf (what, sizeof what, "blocks of %d against blocks of 128 (largest difference, both sides)", block);
        const double d = std::max (largestDifference (left, r.left), largestDifference (right, r.right));
        if (d != 0.0)
            for (size_t i = 0; i < left.size(); ++i)
                if (left[i] != r.left[i] || right[i] != r.right[i]) { std::printf ("     first difference at sample %zu\n", i); break; }
        check (d == 0.0, what, d);
    }
}

static void noAllocation()
{
    std::printf ("-- no allocation in process or push\n");
    Rig r (6, 1, 4);
    r.a.resize (128);
    r.b.resize (128);
    for (int i = 0; i < 5; ++i) sat_engine_source_alloc (r.e, i, i == 1 ? 2 : 1, 96000);
    const long long before = gAllocations.load();
    {
        // busyScene allocates its sources; they exist already, so count only what follows them.
    }
    const long long bytesBefore = gBytes.load();
    busyScene (r);
    const long long sourceAllocations = gAllocations.load() - before;      // the five source_alloc calls
    const long long start = gAllocations.load();
    for (long long done = 0; done < 480000; done += 128) sat_engine_process (r.e, r.a.data(), r.b.data(), 128);
    for (int i = 0; i < 2000; ++i)
    {
        r.cmd (0, SAT_CMD_INSERT_SET, i % 6, 3 + i % 5, 1 + i % 5);
        r.cmd (0, SAT_CMD_INSERT_PARAM, i % 6, 3 + i % 5, 0, 100.0 + i);
        r.cmd (0, SAT_CMD_TRACK_PARAM, i % 6, i % 7, 0, 0.3);
        if (i % 50 == 0) { r.cmd (0, SAT_CMD_TEMPO_BEGIN); r.cmd (0, SAT_CMD_TEMPO_POINT, 0, 0, 0, 0, 100 + i % 40); r.cmd (0, SAT_CMD_TEMPO_END); }
        sat_engine_process (r.e, r.a.data(), r.b.data(), 128);
    }
    check (gAllocations.load() - start == 0, "allocations during 3,750 + 2,000 blocks with commands, insert changes and tempo changes", (double) (gAllocations.load() - start));
    check (sourceAllocations == 5, "the only allocations in scene set-up are the five source buffers", (double) sourceAllocations);
    (void) bytesBefore;
}

static void twoThreads()
{
    std::printf ("-- the queue with a real second thread\n");
    Rig r (2, 0, 0);
    std::atomic<bool> go { false };
    std::atomic<long long> accepted { 0 };
    std::thread producer ([&] {
        while (! go.load()) {}
        for (int i = 0; i < 200000; ++i)
        {
            while (sat_engine_push (r.e, 0, SAT_CMD_TRACK_PARAM, i & 1, SAT_TRACK_GAIN_DB, 0, -(double) (i % 60), 0, 0) == 0) std::this_thread::yield();
            ++accepted;
        }
    });
    go = true;
    r.a.resize (128);
    r.b.resize (128);
    while (r.m (SAT_M_COMMANDS) < 200000) sat_engine_process (r.e, r.a.data(), r.b.data(), 128);
    producer.join();
    check (accepted.load() == 200000 && r.m (SAT_M_COMMANDS) == 200000, "200,000 commands pushed from another thread while rendering: all applied, in order, none lost", r.m (SAT_M_COMMANDS));
}

static void memory()
{
    std::printf ("-- memory\n");
    auto cost = [] (int tracks, int tuners, int echoes, int block) {
        const long long before = gBytes.load();
        sat_engine* e = sat_engine_create (kSr, block, tracks, tuners, echoes);
        const long long asked = gBytes.load() - before;
        sat_engine_destroy (e);
        return (double) asked;
    };
    const double base = cost (1, 0, 0, 128), mb = 1048576.0;
    const double perTrack = cost (2, 0, 0, 128) - base, perTuner = cost (1, 1, 0, 128) - base, perEcho = cost (1, 0, 1, 128) - base;
    std::printf ("     engine with 1 track, no pools: %.3f MB\n", base / mb);
    std::printf ("     each further track: %.1f KB\n", perTrack / 1024.0);
    std::printf ("     each tuner in the pool: %.3f MB\n", perTuner / mb);
    std::printf ("     each echo buffer in the pool: %.3f MB\n", perEcho / mb);
    std::printf ("     16 tracks, 4 tuners, 32 echoes: %.2f MB;  32 tracks, 8 tuners, 128 echoes: %.2f MB\n",
                 cost (16, 4, 32, 128) / mb, cost (32, 8, 128, 128) / mb);
    check (perTuner < 2.5 * mb, "a tuner costs under 2.5 MB (it was 6.74 MB in phase 0)", perTuner / mb);
    check (perTrack < 64 * 1024, "a track costs under 64 KB", perTrack / 1024.0);
    check (sat_engine_create (kSr, 128, 33, 0, 0) == nullptr && sat_engine_create (1000, 128, 4, 0, 0) == nullptr, "create refuses numbers out of range");
    Rig r (2, 1, 1);
    r.cmd (0, SAT_CMD_INSERT_SET, 0, 0, SAT_FX_TUNER);
    r.cmd (0, SAT_CMD_INSERT_SET, 1, 0, SAT_FX_TUNER);      // the pool has one
    r.cmd (0, SAT_CMD_INSERT_SET, 0, 1, SAT_FX_ECHO);
    r.cmd (0, SAT_CMD_INSERT_SET, 1, 1, SAT_FX_ECHO);       // the pool has one
    r.skip (128, 128);
    check (r.m (SAT_M_FX_REFUSED) == 2, "an insert past the pool is refused and counted, not allocated", r.m (SAT_M_FX_REFUSED));
    r.cmd (0, SAT_CMD_INSERT_SET, 0, 0, SAT_FX_NONE);
    r.cmd (0, SAT_CMD_INSERT_SET, 1, 0, SAT_FX_TUNER);
    r.skip (128, 128);
    check (r.m (SAT_M_FX_REFUSED) == 2 && r.m (SAT_M_LATENCY) == 96 + SAT_ENGINE_LIMITER_LATENCY, "a freed tuner goes back to the pool and can be used again", r.m (SAT_M_LATENCY));
}

static void limiter()
{
    std::printf ("-- limiter\n");
    Rig r (1, 0, 0);
    gSeed = 99;
    float* s = r.source (0, 2, 96000);
    for (int i = 0; i < 192000; ++i) s[i] = 4.0f * noise() * (i % 9000 < 3000 ? 1.0f : 0.02f);
    r.cmd (0, SAT_CMD_CLIP_SET, 0, 0, 0, 0.0, 0, 96000);
    r.cmd (0, SAT_CMD_MASTER_PARAM, SAT_MASTER_CEILING_DB, 0, 0, -3.0);
    r.cmd (0, SAT_CMD_PLAY);
    r.run (96000, 128);
    double peak = 0;
    for (size_t i = 0; i < r.left.size(); ++i) peak = std::max (peak, (double) std::max (std::fabs (r.left[i]), std::fabs (r.right[i])));
    check (peak <= std::pow (10.0, -3.0 / 20.0) + 1e-7, "noise 12 dB over full scale stays at or under a -3 dBFS ceiling", peak);
    // How much of that was the gain computer and how much the final clamp: with a sine the
    // clamp must not be what holds the level.
    Rig q (1, 0, 0);
    float* t = q.source (0, 1, 48000);
    for (int i = 0; i < 48000; ++i) t[i] = 2.0f * (float) std::sin (2 * 3.14159265358979 * 440.0 * i / kSr);
    q.cmd (0, SAT_CMD_CLIP_SET, 0, 0, 0, 0.0, 0, 48000);
    q.cmd (0, SAT_CMD_PLAY);
    q.run (48000, 128);
    int flat = 0;
    const float ceiling = (float) std::pow (10.0, -1.0 / 20.0);
    for (size_t i = 24000; i < q.left.size(); ++i) if (std::fabs (q.left[i]) >= ceiling) ++flat;
    check (flat < 240, "a steady sine 6 dB over is turned down, not clipped (samples sitting on the ceiling in the second half)", flat);
    check (q.m (SAT_M_LIMITER_GAIN) < 0.5 && q.m (SAT_M_LIMITER_GAIN) > 0.4, "gain reduction is reported in the mirror", q.m (SAT_M_LIMITER_GAIN));
}

static void envelope (Rig& r, int slot, std::initializer_list<double> pairs)
{
    double* p = sat_engine_env_alloc (r.e, slot, (int) pairs.size() / 2);
    for (double v : pairs) *p++ = v;
}

// The crossfade and fades are checked at unity master and with the 64-sample limiter delay.
static const int kLatency = SAT_ENGINE_LIMITER_LATENCY;

static void clipShape()
{
    std::printf ("-- clip fades, rate, pan and low-pass\n");
    Rig r (1, 0, 0);
    float* s = r.source (0, 1, 48000);
    for (int i = 0; i < 48000; ++i) s[i] = 0.5f;
    envelope (r, 0, { 0, 0, 480, 1 });                 // fade in over 10 ms
    envelope (r, 1, { 9600 - 480, 1, 9600, 0 });       // fade out over the last 10 ms
    r.cmd (0, SAT_CMD_CLIP_SET, 0, 0, 0, 0.0, 0, 9600);
    r.cmd (0, SAT_CMD_CLIP_ENV, 0, SAT_LANE_FADE_IN, 0);
    r.cmd (0, SAT_CMD_CLIP_ENV, 0, SAT_LANE_FADE_OUT, 1);
    r.cmd (0, SAT_CMD_PLAY);
    r.run (12000, 128);
    check (r.left[kLatency] == 0.0f && r.left[kLatency + 240] == 0.25f && r.left[kLatency + 480] == 0.5f,
           "a fade in is a straight line to the sample", r.left[kLatency + 240]);
    check (std::fabs (r.left[kLatency + 9600 - 240] - 0.25f) < 1e-7 && r.left[kLatency + 9600] == 0.0f,
           "a fade out ends at the clip's end", r.left[kLatency + 9600 - 240]);

    // A source at half the engine's rate, read with linear interpolation; mono panned hard left.
    Rig q (1, 0, 0);
    float* t = q.source (0, 1, 1000);
    for (int i = 0; i < 1000; ++i) t[i] = (float) i / 2000.0f;
    q.cmd (0, SAT_CMD_CLIP_SET, 0, 0, 0, 0.0, 10.5, 800);
    q.cmd (0, SAT_CMD_CLIP_RATE, 0, 0, 0, 0.5);
    q.cmd (0, SAT_CMD_CLIP_PAN, 0, 0, 0, -1.0);
    q.cmd (0, SAT_CMD_PLAY);
    q.run (1024, 128);
    check (std::fabs (q.left[kLatency + 101] - (10.5f + 101 * 0.5f) / 2000.0f) < 1e-7 && q.right[kLatency + 101] == 0.0f,
           "half rate from a fractional frame reads between samples; hard left is left only", q.left[kLatency + 101]);

    Rig c (1, 0, 0);
    float* u = c.source (0, 1, 4800);
    for (int i = 0; i < 4800; ++i) u[i] = 0.5f;
    c.cmd (0, SAT_CMD_CLIP_SET, 0, 0, 0, 0.0, 0, 4800);
    c.cmd (0, SAT_CMD_CLIP_PAN, 0, 0, 0, 0.0);
    c.cmd (0, SAT_CMD_PLAY);
    c.run (512, 128);
    check (std::fabs (c.left[kLatency + 10] - 0.5f * 0.70710678f) < 1e-7, "a mono clip panned to the middle is 3 dB down on each side, as in the old engine", c.left[kLatency + 10]);
}

static void editsWhilePlaying()
{
    std::printf ("-- edits while playing\n");
    // Two sources of constant level; the clip changes from one to the other mid-play.
    Rig r (1, 0, 0);
    float* a = r.source (0, 1, 48000);
    float* b = r.source (1, 1, 48000);
    for (int i = 0; i < 48000; ++i) { a[i] = 0.5f; b[i] = -0.5f; }
    r.cmd (0, SAT_CMD_CLIP_SET, 0, 0, 0, 0.0, 0, 48000);
    r.cmd (0, SAT_CMD_PLAY);
    r.cmd (4096, SAT_CMD_CLIP_EDIT, 0);
    r.cmd (4096, SAT_CMD_CLIP_SET, 0, 0, 1, 0.0, 0, 48000);
    r.cmd (8192, SAT_CMD_CLIP_EDIT, 0);
    r.cmd (8192, SAT_CMD_CLIP_CLEAR, 0);
    r.run (12000, 128);
    double step = 0;
    for (size_t i = (size_t) kLatency + 1; i < r.left.size(); ++i) step = std::max (step, (double) std::fabs (r.left[i] - r.left[i - 1]));
    check (step < 0.0028, "swapping and then removing a playing clip never steps more than the 8 ms ramp", step);
    check (r.left[(size_t) kLatency + 4000] == 0.5f && r.left[(size_t) kLatency + 5000] == -0.5f && r.left[(size_t) kLatency + 9000] == 0.0f,
           "before, after and after removal are exact", r.left[(size_t) kLatency + 5000]);
    check (r.left[(size_t) kLatency + 4096 + 192] == 0.0f, "half way through the crossfade the two cancel", r.left[(size_t) kLatency + 4096 + 192]);
}

static void chunkedSources()
{
    std::printf ("-- chunked sources\n");
    Rig r (1, 0, 0);
    const int frames = 3 * SAT_ENGINE_CHUNK + 100;
    check (sat_engine_source_open (r.e, 0, 2, frames) == 1, "a chunked source opens");
    sat_engine_audio_budget (r.e, 3.0 * 2 * SAT_ENGINE_CHUNK * sizeof (float));
    for (int c : { 0, 1, 3 })
    {
        float* p = sat_engine_source_chunk (r.e, 0, c);
        for (int i = 0; i < SAT_ENGINE_CHUNK; ++i) { p[i] = (float) ((c * SAT_ENGINE_CHUNK + i) % 1000) / 2000.0f; p[SAT_ENGINE_CHUNK + i] = -p[i]; }
        sat_engine_source_chunk_ready (r.e, 0, c);
    }
    check (sat_engine_source_chunk (r.e, 0, 2) == nullptr, "past the budget there is no further chunk");
    r.cmd (0, SAT_CMD_CLIP_SET, 0, 0, 0, 0.0, 0, frames);
    r.cmd (0, SAT_CMD_PLAY);
    r.run (frames + 1024, 128);
    bool good = true;
    for (int i = 0; i < frames; ++i)
    {
        const float want = i / SAT_ENGINE_CHUNK == 2 ? 0.0f : (float) (i % 1000) / 2000.0f;
        good = good && r.left[(size_t) (i + kLatency)] == want && r.right[(size_t) (i + kLatency)] == -want;
    }
    check (good, "resident windows play sample for sample; the missing window is silent");
    check (r.m (SAT_M_DROPPED_FRAMES) == SAT_ENGINE_CHUNK, "and its frames are counted", r.m (SAT_M_DROPPED_FRAMES));
    sat_engine_source_chunk_drop (r.e, 0, 0);
    check (sat_engine_source_chunk (r.e, 0, 2) != nullptr, "a dropped chunk's room is used again");
}

static void trackCurves()
{
    std::printf ("-- track curves\n");
    Rig r (1, 0, 0);
    float* s = r.source (0, 1, 48000);
    for (int i = 0; i < 48000; ++i) s[i] = 0.5f;
    envelope (r, 0, { 0, 0, 9600, 1 });
    r.cmd (0, SAT_CMD_CLIP_SET, 0, 0, 0, 0.0, 0, 48000);
    r.cmd (0, SAT_CMD_TRACK_ENV, 0, SAT_TRACK_LANE_GAIN, 0);
    r.cmd (0, SAT_CMD_PLAY);
    r.run (12000, 333);
    check (std::fabs (r.left[kLatency + 4800] - 0.25f) < 1e-6 && r.left[kLatency + 11000] == 0.5f, "a volume curve is read at every sample", r.left[kLatency + 4800]);
}

static void signatureMap()
{
    std::printf ("-- time-signature map\n");
    const int beat = 24000, latency = SAT_ENGINE_LIMITER_LATENCY;     // 120 bpm
    Rig r (1, 0, 0);
    r.cmd (0, SAT_CMD_SIGNATURE, 4, 4);
    r.cmd (0, SAT_CMD_SIGNATURE, 3, 4, 1, 8.0);       // bar 3
    r.cmd (0, SAT_CMD_SIGNATURE, 6, 8, 1, 14.0);      // bar 5
    r.cmd (0, SAT_CMD_SIGNATURE, 2, 4, 1, 12.0);      // not rising: ignored
    r.cmd (0, SAT_CMD_CLICK, 1, 0, 0, 0.8);
    r.cmd (0, SAT_CMD_PLAY);
    r.run (18 * beat + 512, 128);
    std::vector<double> want;
    std::vector<bool> accent;
    for (int b = 0; b < 8; ++b) { want.push_back (b); accent.push_back (b % 4 == 0); }
    for (int b = 8; b < 14; ++b) { want.push_back (b); accent.push_back ((b - 8) % 3 == 0); }
    for (int k = 0; k <= 8; ++k) { want.push_back (14 + 0.5 * k); accent.push_back (k % 6 == 0); }
    const std::vector<int> clicks = onsetsOf (r.left, 0.05f);
    int wrong = 0;
    for (size_t i = 0; i < want.size() && i < clicks.size(); ++i)
        if (clicks[i] != (int) (want[i] * beat) + latency) ++wrong;
    check (clicks.size() == want.size() && wrong == 0, "clicks follow 4/4, then 3/4 from bar 3, then 6/8 from bar 5, each on its sample", wrong);
    int odd = 0;
    for (size_t i = 0; i < want.size() && i < clicks.size(); ++i)
    {
        const size_t like = (size_t) (accent[i] ? clicks[0] : clicks[1]);
        for (size_t k = 0; k < 400; ++k)
            if (std::fabs (r.left[(size_t) clicks[i] + k] - r.left[like + k]) > 1e-6f) { ++odd; break; }
    }
    check (odd == 0, "the accent is on the first beat of every bar and nowhere else", odd);
    check (r.m (SAT_M_SIG_NUM) == 6 && r.m (SAT_M_SIG_DEN) == 8 && r.m (SAT_M_BAR) == 6 && r.m (SAT_M_BAR_BEAT) == 17,
           "the mirror gives the signature, the bar and where the bar began", r.m (SAT_M_BAR));
    r.cmd (0, SAT_CMD_SEEK, 0, 0, 0, 6.5);
    r.run (128, 128);
    check (r.m (SAT_M_SIG_NUM) == 4 && r.m (SAT_M_BAR) == 2 && r.m (SAT_M_BAR_BEAT) == 4, "after a seek they are those of the new place", r.m (SAT_M_BAR));
    r.cmd (0, SAT_CMD_SIGNATURE, 5, 4);
    r.run (128, 128);
    check (r.m (SAT_M_SIG_NUM) == 5 && r.m (SAT_M_BAR) == 2, "a signature without a place is the whole song's again", r.m (SAT_M_SIG_NUM));
}

// A scene with everything that rings: the engine's echo, the rack's echo and reverb, and a
// compressor and the loudness meter on the master.
static void ringingScene (Rig& r, const std::vector<float>& x)
{
    putClip (r, x, 0, 0);
    putClip (r, x, 1, 1);
    r.cmd (0, SAT_CMD_INSERT_SET, 0, 0, SAT_FX_ECHO);
    r.cmd (0, SAT_CMD_INSERT_PARAM, 0, 0, 0, 11000);
    r.cmd (0, SAT_CMD_INSERT_PARAM, 0, 0, 1, 0.5);
    r.cmd (0, SAT_CMD_INSERT_PARAM, 0, 0, 2, 0.5);
    putRack (r, 0, SAT_RACK_REVERB, 1, 0);
    putRack (r, 1, SAT_RACK_ECHO, 1, 1);
    putRack (r, 2, SAT_RACK_COMPRESSOR, SAT_ENGINE_MASTER_CHAIN, 0);
    putRack (r, 3, SAT_RACK_LOUDNESS, SAT_ENGINE_MASTER_CHAIN, 1);
}

static void preRoll()
{
    std::printf ("-- starting mid-song with the tails rebuilt\n");
    const std::vector<float> x = material (480000);                    // 10 s
    const int from = 288000;                                           // 6 s in: beat 12
    Rig whole (2, 0, 4, 128);
    ringingScene (whole, x);
    whole.cmd (0, SAT_CMD_PLAY);
    whole.run (from + 96000, 128);

    struct Case { double preroll; const char* name; };
    double worst[3] = {};
    const Case cases[] = { { (double) from, "all of it" }, { 96000.0, "two seconds" }, { 0.0, "none" } };
    for (int c = 0; c < 3; ++c)
    {
        Rig r (2, 0, 4, 128);
        ringingScene (r, x);
        // Play a while first, so that there is something stale to forget.
        r.cmd (0, SAT_CMD_PLAY);
        r.skip (48000, 128);
        r.cmd (0, SAT_CMD_STOP);
        r.skip (128, 128);
        r.cmd (0, SAT_CMD_SEEK, 0, 0, 0, 12.0);
        r.cmd (0, SAT_CMD_PLAY, 0, 0, 0, cases[c].preroll);
        std::vector<float> out;
        out.reserve (90128);                                            // the test's own, not counted
        const long long before = gAllocations.load();
        float a[128], b[128];
        int silent = 0;
        sat_engine_process (r.e, a, b, 128);
        while (r.m (SAT_M_PLAYING) == 2 && silent < 4000)
        {
            if (silent == 0) check (r.m (SAT_M_POS_SAMPLES) == from && a[0] == 0.0f, "during the pre-roll: silence, and the position is where it will start", r.m (SAT_M_POS_SAMPLES));
            ++silent;
            sat_engine_process (r.e, a, b, 128);
        }
        out.assign (a, a + 128);
        while (out.size() < 90000) { sat_engine_process (r.e, a, b, 128); out.insert (out.end(), a, a + 128); }
        check (gAllocations.load() == before, "nothing is allocated by the engine while it pre-rolls", (double) (gAllocations.load() - before));
        for (size_t i = 0; i < 90000; ++i) worst[c] = std::max (worst[c], (double) std::fabs (out[i] - whole.left[(size_t) from + i]));
        const int calls = cases[c].preroll > 0 ? (int) std::ceil (cases[c].preroll / 512.0) - 1 : 0;
        check (silent == calls, "it takes the pre-roll over four blocks a call, in calls", silent);
        std::printf ("      pre-roll %s: largest difference from the whole song %.1f dBFS\n", cases[c].name, 20.0 * std::log10 (worst[c] + 1e-20));
    }
    check (worst[0] < 1e-6, "with everything before it: the same samples as playing from the start", worst[0]);
    check (worst[2] > 10 * worst[1] && worst[2] > 0.01, "without a pre-roll the tails are missing", worst[2]);
}

int main()
{
    check (sat_engine_abi_version() == SAT_ENGINE_ABI_VERSION && sat_engine_mirror_size() == SAT_M_SIZE, "interface version and mirror size match the header");
    delayCompensation();
    tempoMap();
    drumsOnTheTimeline();
    loopWrap();
    instrumentSteps();
    rackSlots();
    rackAlignment();
    rackChanges();
    recording();
    echoLoopExtra();
    muteSoloSends();
    dropNotStop();
    commandTiming();
    anyBlockSize();
    noAllocation();
    twoThreads();
    memory();
    limiter();
    clipShape();
    editsWhilePlaying();
    chunkedSources();
    trackCurves();
    signatureMap();
    preRoll();
    (void) kTrackChain0;
    std::printf ("%s: %d checks, %d failed\n", gFailed == 0 ? "PASS" : "FAIL", gChecks, gFailed);
    return gFailed == 0 ? 0 : 1;
}
