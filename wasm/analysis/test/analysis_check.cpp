// The port on generated material (clicks and chords, which are not real music). With DESKTOP
// defined it is linked with the desktop's own code instead, and the same checks apply to it.
#include "sattari_analysis.h"

#include <cmath>
#include <cstdio>
#include <vector>

static int failed = 0, checks = 0;
static void check (bool ok, const char* what, double got)
{
    ++checks;
    if (! ok) { ++failed; std::printf ("FAIL  %s (%.6g)\n", what, got); }
}

// 30 s of clicks: a decaying 1.8 kHz burst on every beat, the first one at `lead` seconds.
static std::vector<float> clicks (double bpm, double rate, double lead)
{
    std::vector<float> x ((size_t) (30.0 * rate), 0.0f);
    for (int beat = 0;; ++beat)
    {
        const size_t at = (size_t) std::llround ((lead + beat * 60.0 / bpm) * rate);
        if (at >= x.size()) break;
        for (size_t i = 0; i < (size_t) (0.03 * rate) && at + i < x.size(); ++i)
            x[at + i] = (float) (0.8 * std::exp (-(double) i / (0.005 * rate))
                                 * std::sin (6.283185307179586 * 1800.0 * (double) i / rate));
    }
    return x;
}

static std::vector<double> run (const std::vector<float>& x, double rate)
{
    std::vector<double> out (4096, 0.0);
    sat_analysis_run (x.data(), 1, (int) x.size(), rate, out.data(), (int) out.size());
    return out;
}

int main()
{
    for (const double rate : { 44100.0, 48000.0 })
    {
        double worstTempo = 0.0, worstBeat = 0.0;
        int wrong = 0, other = 0;
        for (int bpm = 90; bpm <= 174; ++bpm)
        {
            const double lead = 0.5;
            const auto r = run (clicks (bpm, rate, lead), rate);
            const double off = std::fabs (r[SAT_AN_BPM] / bpm - 1.0);
            if (off > 0.005)
            {
                // The desktop's 3:2 and octave steps take some bare click tracks up; it does the
                // same on this material, which is what compare.mjs holds the port to.
                ++wrong;
                std::printf ("      %g Hz, %d BPM read as %.2f\n", rate, bpm, r[SAT_AN_BPM]);
                const double times = r[SAT_AN_BPM] / bpm;
                if (std::fabs (times - 1.5) > 0.01 && std::fabs (times - 2.0) > 0.01) ++other;
                continue;
            }
            worstTempo = std::fmax (worstTempo, off);
            // Every beat against the click nearest to it.
            const int beats = (int) r[SAT_AN_BEATS];
            for (int i = 0; i < beats; ++i)
            {
                const double k = (r[SAT_AN_HEADER + i] - lead) * bpm / 60.0;
                worstBeat = std::fmax (worstBeat, std::fabs (k - std::round (k)) * 60.0 / bpm);
            }
        }
        std::printf ("      %g Hz: %d of 85 tempos off by more than 0.5%%; else worst %.3f%%; worst beat %.1f ms\n",
                     rate, wrong, 100.0 * worstTempo, 1000.0 * worstBeat);
        check (wrong <= 6 && other == 0, "clicks from 90 to 174 BPM: at most 6 of 85 read 3:2 or double, none otherwise wrong", wrong);
        check (worstBeat < 0.020, "where the tempo is right, the beats are within 20 ms of the clicks", worstBeat);
    }

    // A minor, then C major: triads held for 10 s.
    for (const int minor : { 1, 0 })
    {
        const double rate = 44100.0;
        const double tonic = minor ? 220.0 : 261.625565;
        const double third = tonic * std::pow (2.0, (minor ? 3 : 4) / 12.0);
        const double fifth = tonic * std::pow (2.0, 7 / 12.0);
        std::vector<float> x ((size_t) (10.0 * rate));
        for (size_t i = 0; i < x.size(); ++i)
        {
            double v = 0.0;
            for (const double f : { tonic, tonic * 2.0, third, fifth })
                v += std::sin (6.283185307179586 * f * (double) i / rate);
            x[i] = (float) (0.2 * v);
        }
        const auto r = run (x, rate);
        check (r[SAT_AN_KEY] == (minor ? 9 : 0) && r[SAT_AN_MINOR] == minor, "a held triad reads as its key", r[SAT_AN_KEY]);
    }

    const auto silent = run (std::vector<float> (44100, 0.0f), 44100.0);
    check (silent[SAT_AN_BPM] == 0.0 && silent[SAT_AN_KEY] == -1.0 && silent[SAT_AN_BEATS] == 0.0,
           "silence has no tempo, no key and no beats", silent[SAT_AN_BPM]);
    std::printf ("%s: %d checks, %d failed\n", failed ? "FAIL" : "PASS", checks, failed);
    return failed ? 1 : 0;
}
