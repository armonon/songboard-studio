// Self-checks of the C interface on generated signals. Native only (clang); exits non-zero on a
// failure. Every allocation is counted, so "process never allocates" is measured, not assumed.
#include "sattari_dsp.h"

#include <atomic>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <new>
#include <vector>

static std::atomic<long> gAllocations { 0 };
static std::atomic<long long> gBytes { 0 };
void* operator new (std::size_t n) { ++gAllocations; gBytes += (long long) n; if (void* p = std::malloc (n ? n : 1)) return p; std::abort(); }
void* operator new[] (std::size_t n) { ++gAllocations; gBytes += (long long) n; if (void* p = std::malloc (n ? n : 1)) return p; std::abort(); }
void* operator new (std::size_t n, const std::nothrow_t&) noexcept { ++gAllocations; gBytes += (long long) n; return std::malloc (n ? n : 1); }
void* operator new[] (std::size_t n, const std::nothrow_t&) noexcept { ++gAllocations; gBytes += (long long) n; return std::malloc (n ? n : 1); }
void operator delete (void* p) noexcept { std::free (p); }
void operator delete[] (void* p) noexcept { std::free (p); }
void operator delete (void* p, std::size_t) noexcept { std::free (p); }
void operator delete[] (void* p, std::size_t) noexcept { std::free (p); }

static int gFailed = 0;
static void check (bool ok, const char* what, double value = 0.0)
{
    std::printf ("%s  %s (%g)\n", ok ? "ok  " : "FAIL", what, value);
    if (! ok) ++gFailed;
}

static const double kPi = 3.14159265358979323846;

/// A sung-like tone: six harmonics falling by 1/k, with a slow fade in.
static std::vector<float> tone (double sr, double hz, double seconds)
{
    std::vector<float> x ((size_t) (sr * seconds));
    for (size_t i = 0; i < x.size(); ++i)
    {
        double s = 0;
        for (int k = 1; k <= 6; ++k) s += std::sin (2 * kPi * hz * k * (double) i / sr) / k;
        x[i] = (float) (0.25 * s * std::min (1.0, (double) i / (0.02 * sr)));
    }
    return x;
}

/// A short out-of-tune line with held notes, sudden leaps, gaps and a little vibrato, so notes
/// start, end and change. The leaps have no fade: the pitch jumps while the voice carries on.
static std::vector<float> melody (double sr)
{
    const int notes[] = { 57, 60, 64, 62, 0, 69, 65, 57, 0, 55, 62, 67, 64, 60 };
    std::vector<float> x;
    double phase = 0, level = 0;
    const double glide = std::exp (-1.0 / (0.005 * sr));
    int k = 0;
    for (int note : notes)
    {
        const size_t n = (size_t) (0.45 * sr);
        const double off = ((k++ * 37) % 60 - 30) / 100.0;         // -30..+29 cents
        for (size_t i = 0; i < n; ++i)
        {
            const double t = (double) i / sr;
            level = glide * level + (1 - glide) * (note == 0 ? 0.0 : 0.25);
            const double midi = (note == 0 ? 60 : note) + off + 0.15 * std::sin (2 * kPi * 5.5 * t);
            phase += 2 * kPi * 440.0 * std::exp2 ((midi - 69.0) / 12.0) / sr;
            double v = 0;
            for (int h = 1; h <= 6; ++h) v += std::sin (phase * h) / h;
            x.push_back ((float) (level * v));
        }
    }
    return x;
}

static void runInto (sat_tuner* t, const std::vector<float>& x, std::vector<float>& y, int block)
{
    for (size_t i = 0; i < x.size(); i += (size_t) block)
        sat_tuner_process (t, x.data() + i, y.data() + i, (int) std::min<size_t> ((size_t) block, x.size() - i));
}
static std::vector<float> runTuner (sat_tuner* t, const std::vector<float>& x, int block)
{
    std::vector<float> y (x.size());
    runInto (t, x, y, block);
    return y;
}

/// Frequency by counting whole cycles between rising zero crossings of the low-passed signal.
static double pitchOf (const std::vector<float>& y, double sr, size_t from, size_t to, double nearHz)
{
    const double a = std::exp (-2 * kPi * nearHz * 1.3 / sr);
    double lp1 = 0, lp2 = 0, prev = 0, first = -1, last = -1;
    int cycles = 0;
    for (size_t i = from > (size_t) sr / 10 ? from - (size_t) sr / 10 : 0; i < to; ++i)
    {
        lp1 = a * lp1 + (1 - a) * y[i];
        lp2 = a * lp2 + (1 - a) * lp1;
        if (i >= from && prev < 0 && lp2 >= 0)
        {
            const double at = (double) i - lp2 / (lp2 - prev);
            if (first < 0) first = at; else ++cycles;
            last = at;
        }
        prev = lp2;
    }
    return cycles > 0 ? sr * cycles / (last - first) : 0.0;
}

static double cents (double hz, double ref) { return 1200.0 * std::log2 (hz / ref); }

int main()
{
    check (sat_dsp_abi_version() == SAT_DSP_ABI_VERSION, "interface version matches the header");

    for (double sr : { 44100.0, 48000.0 })
    {
        std::printf ("-- tuner at %g Hz\n", sr);
        // A3 is 220 Hz. Sing it 35 cents flat; in C major the target is A3.
        const double sung = 220.0 * std::exp2 (-35.0 / 1200.0);
        const auto x = tone (sr, sung, 3.0);

        for (int delay = 0; delay <= 1; ++delay)
        {
            const long long bytesBefore = gBytes.load();
            sat_tuner* t = sat_tuner_create();
            sat_tuner_set_param (t, SAT_TUNER_DELAY, delay);
            check (sat_tuner_prepare (t, sr, 128) == 1, "prepare");
            std::printf ("     create + prepare asked for %.2f MB\n", (double) (gBytes.load() - bytesBefore) / 1048576.0);
            const int latency = sat_tuner_latency (t);
            std::printf ("     delay setting %d: latency %d samples (%.2f ms)\n", delay, latency, 1000.0 * latency / sr);

            // 1. Bypass gives the exact input, late by `latency`.
            sat_tuner_set_param (t, SAT_TUNER_BYPASS, 1);
            auto y = runTuner (t, x, 128);
            double worst = 0;
            for (size_t i = (size_t) latency; i < x.size(); ++i)
                worst = std::max (worst, (double) std::abs (y[i] - x[i - (size_t) latency]));
            check (worst == 0.0, "bypass is the input, delayed by the reported latency (largest difference)", worst);

            // 2. Tuning: the flat A3 comes out on A3.
            sat_tuner_set_param (t, SAT_TUNER_BYPASS, 0);
            sat_tuner_set_param (t, SAT_TUNER_KEY, 0);
            sat_tuner_set_param (t, SAT_TUNER_SCALE, 0);
            sat_tuner_reset (t);
            const long before = gAllocations.load();
            sat_tuner_set_param (t, SAT_TUNER_FEEL, 1);
            sat_tuner_set_param (t, SAT_TUNER_FEEL, 0);
            sat_tuner_reset (t);
            runInto (t, x, y, 128);
            const long during = gAllocations.load() - before;
            check (during == 0, "no allocation in set_param, reset or process", (double) during);
            const double in = pitchOf (x, sr, (size_t) (1.5 * sr), (size_t) (2.9 * sr), sung);
            const double out = pitchOf (y, sr, (size_t) (1.5 * sr), (size_t) (2.9 * sr), 220.0);
            std::printf ("     in %.2f Hz (%+.1f cents from A3), out %.2f Hz (%+.1f cents from A3)\n",
                         in, cents (in, 220.0), out, cents (out, 220.0));
            check (std::abs (cents (in, 220.0) + 35.0) < 1.0, "the checker reads the input pitch right (cents from A3)", cents (in, 220.0));
            check (std::abs (cents (out, 220.0)) < 5.0, "35 cents flat is tuned to within 5 cents of A3", cents (out, 220.0));
            check (std::abs (sat_tuner_get (t, SAT_TUNER_TARGET_MIDI) - 57.0) < 1e-9, "the target reading is A3 (MIDI 57)", sat_tuner_get (t, SAT_TUNER_TARGET_MIDI));
            double peak = 0;
            bool finite = true;
            for (float v : y) { finite = finite && std::isfinite (v); peak = std::max (peak, (double) std::abs (v)); }
            check (finite && peak < 1.0, "output is finite and below full scale (peak)", peak);

            // 3. The same output whatever the block length.
            for (int block : { 1, 64, 480, 4096 })
            {
                sat_tuner_reset (t);
                const auto z = runTuner (t, x, block);
                double diff = 0;
                for (size_t i = 0; i < y.size(); ++i) diff = std::max (diff, (double) std::abs (z[i] - y[i]));
                char what[96];
                std::snprintf (what, sizeof what, "blocks of %d give the same samples as blocks of 128 (largest difference)", block);
                check (diff == 0.0, what, diff);
            }

            // 4. A key the note is not in: in C# major, A3 is not allowed; nearest are G#3 and A#3.
            sat_tuner_set_param (t, SAT_TUNER_KEY, 1);
            sat_tuner_reset (t);
            y = runTuner (t, x, 128);
            const double moved = pitchOf (y, sr, (size_t) (1.5 * sr), (size_t) (2.9 * sr), 220.0);
            const double gs = 220.0 * std::exp2 (-1.0 / 12.0);
            check (std::abs (cents (moved, gs)) < 8.0, "in C# major the same note goes to G#3 (cents from G#3)", cents (moved, gs));

            // 5. A take after reset, and after preparing again, is the same as the first take.
            {
                const auto m = melody (sr);
                sat_tuner* fresh = sat_tuner_create();
                sat_tuner_set_param (fresh, SAT_TUNER_DELAY, delay);
                sat_tuner_prepare (fresh, sr, 128);
                const auto first = runTuner (fresh, m, 128);
                sat_tuner_reset (fresh);
                const auto second = runTuner (fresh, m, 128);
                sat_tuner_prepare (fresh, sr, 128);
                const auto third = runTuner (fresh, m, 128);
                double a = 0, b = 0, moved = 0;
                for (size_t i = 0; i < m.size(); ++i)
                {
                    a = std::max (a, (double) std::abs (second[i] - first[i]));
                    b = std::max (b, (double) std::abs (third[i] - first[i]));
                    if (i >= (size_t) latency) moved = std::max (moved, (double) std::abs (first[i] - m[i - (size_t) latency]));
                }
                check (moved > 0.01, "the melody is really being tuned (largest change to the input)", moved);
                check (a == 0.0, "a take after reset equals the first take (largest difference)", a);
                check (b == 0.0, "a take after preparing again equals the first take (largest difference)", b);
                sat_tuner_destroy (fresh);
            }

            // 6. Silence in, silence out.
            sat_tuner_reset (t);
            std::vector<float> quiet ((size_t) sr / 2, 0.0f);
            y = runTuner (t, quiet, 128);
            peak = 0;
            for (float v : y) peak = std::max (peak, (double) std::abs (v));
            check (peak == 0.0, "silence in gives silence out (peak)", peak);
            sat_tuner_destroy (t);
        }
    }

    for (double sr : { 44100.0, 48000.0 })
    {
        std::printf ("-- drums at %g Hz\n", sr);
        sat_drums* d = sat_drums_create();
        check (sat_drums_prepare (d, sr, 128) == 1, "prepare");
        // Four on the floor, snare on 2 and 4, closed hats on every eighth.
        for (int s = 0; s < 16; s += 4) sat_drums_set_param (d, SAT_DRUMS_CELL + 0 * 64 + s, 1.0);
        for (int s = 4; s < 16; s += 8) sat_drums_set_param (d, SAT_DRUMS_CELL + 1 * 64 + s, 0.9);
        for (int s = 0; s < 16; s += 2) sat_drums_set_param (d, SAT_DRUMS_CELL + 2 * 64 + s, 0.6);
        sat_drums_set_param (d, SAT_DRUMS_BPM, 120);

        // 4 bars at 120, stopping a little before the next bar line.
        std::vector<float> y ((size_t) (sr * 8) - 1024);
        const long before = gAllocations.load();
        sat_drums_process (d, y.data(), 1024);
        double peak = 0;
        for (size_t i = 0; i < 1024; ++i) peak = std::max (peak, (double) std::abs (y[i]));
        check (peak == 0.0, "stopped: silence (peak)", peak);
        sat_drums_set_param (d, SAT_DRUMS_PLAYING, 1);
        for (size_t i = 0; i < y.size(); i += 128)
            sat_drums_process (d, y.data() + i, (int) std::min<size_t> (128, y.size() - i));
        const long during = gAllocations.load() - before;
        check (during == 0, "no allocation in set_param or process", (double) during);
        // 4 bars: 16 kicks + 8 snares + 32 hats.
        check (sat_drums_get (d, SAT_DRUMS_HITS) == 56.0, "4 bars at 120 bpm start 56 hits", sat_drums_get (d, SAT_DRUMS_HITS));
        peak = 0;
        bool finite = true;
        for (float v : y) { finite = finite && std::isfinite (v); peak = std::max (peak, (double) std::abs (v)); }
        check (finite && peak > 0.05 && peak < 4.0, "output is finite and audible (peak)", peak);

        // Timing: a rim shot on every beat rings for under 0.2 s, so each start is the first
        // sound after a silence. Compare the starts with the exact grid, in two block lengths.
        auto starts = [&] (int block, double bpm)
        {
            sat_drums_set_param (d, SAT_DRUMS_PLAYING, 0);
            sat_drums_reset (d);
            sat_drums_set_param (d, SAT_DRUMS_CLEAR, 1);
            for (int s = 0; s < 16; s += 4) sat_drums_set_param (d, SAT_DRUMS_CELL + 6 * 64 + s, 1.0);
            sat_drums_set_param (d, SAT_DRUMS_BPM, bpm);
            sat_drums_set_param (d, SAT_DRUMS_PLAYING, 1);
            std::vector<float> z ((size_t) (sr * 60) - 1000);   // stop short of a beat that falls on the end
            for (size_t i = 0; i < z.size(); i += (size_t) block)
                sat_drums_process (d, z.data() + i, (int) std::min<size_t> ((size_t) block, z.size() - i));
            std::vector<long> at;
            long quiet = (long) sr;
            for (size_t i = 0; i < z.size(); ++i)
            {
                if (z[i] != 0.0f) { if (quiet > (long) (0.1 * sr)) at.push_back ((long) i); quiet = 0; }
                else ++quiet;
            }
            return at;
        };
        for (double bpm : { 120.0, 93.7 })
        {
            const auto a = starts (128, bpm), b = starts (333, bpm);
            double worstGrid = 0, worstBlock = 0;
            for (size_t k = 0; k < a.size(); ++k)
                worstGrid = std::max (worstGrid, std::abs ((double) a[k] - (double) k * sr * 60.0 / bpm));
            for (size_t k = 0; k < std::min (a.size(), b.size()); ++k)
                worstBlock = std::max (worstBlock, std::abs ((double) (a[k] - b[k])));
            const size_t expected = (size_t) std::ceil ((60.0 - 1000.0 / sr) * bpm / 60.0);
            std::printf ("     %g bpm, one minute: %zu beats, worst distance from the grid %.2f samples, "
                         "worst difference between blocks of 128 and 333: %.0f samples\n", bpm, a.size(), worstGrid, worstBlock);
            check (a.size() == expected && b.size() == expected, "one rim shot per beat for a minute, none lost or doubled", (double) a.size());
            // In free-run the clock adds up block lengths, so a hit that falls on a block edge can
            // land one sample early. See docs/web-daw/PHASE0.md.
            check (worstGrid <= 2.0, "every beat within 2 samples of the exact grid after a minute (no drift)", worstGrid);
            check (worstBlock <= 1.0, "block length moves a hit by at most 1 sample", worstBlock);
        }
        sat_drums_destroy (d);
    }

    std::printf ("%s: %d failed\n", gFailed == 0 ? "PASS" : "FAIL", gFailed);
    return gFailed == 0 ? 0 : 1;
}
