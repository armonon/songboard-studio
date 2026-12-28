// Renders one module through the C interface, natively, in blocks of 128, and times every block.
// The browser comparison runs the same input and the same settings through the WebAssembly build
// and compares the two outputs.
//
//   sat_render tuner <sample rate> <settings.txt> <in.f32>  <out.f32>
//   sat_render drums <sample rate> <settings.txt> <frames>  <out.f32>
//
// settings.txt: one "id value" pair per line, applied in order before the first block.
// .f32 files are raw mono 32-bit float, little-endian. Prints one line of JSON.
#include "sattari_dsp.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <vector>

static std::vector<float> readF32 (const char* path)
{
    std::vector<float> x;
    if (FILE* f = std::fopen (path, "rb"))
    {
        std::fseek (f, 0, SEEK_END);
        const long bytes = std::ftell (f);
        std::fseek (f, 0, SEEK_SET);
        x.resize ((size_t) bytes / sizeof (float));
        if (std::fread (x.data(), sizeof (float), x.size(), f) != x.size()) x.clear();
        std::fclose (f);
    }
    return x;
}

/// One-sample steps the input lacks: the definition used by the engine's own reports (mark L3 in
/// the source repository's tests/premier/engine/test_least.cpp). A second difference over 0.02
/// that is also over 1.5 times the largest the input has in the 50 ms before and 2 ms after.
/// `y` must already be moved back by the latency.
static int steps (const std::vector<float>& x, const float* y, size_t n, double sr, double& worst, std::vector<size_t>& where)
{
    auto d2 = [] (const float* v, size_t i) { return std::abs ((double) v[i] - 2.0 * v[i - 1] + v[i - 2]); };
    const size_t back = (size_t) (0.05 * sr), ahead = (size_t) (sr / 480.0);
    int count = 0;
    size_t last = 0;
    worst = 0;
    for (size_t i = 2; i < n; ++i)
    {
        const double v = d2 (y, i);
        if (v <= 0.02) continue;
        double most = 0;
        for (size_t j = i > back + 2 ? i - back : 2; j < std::min (n, i + ahead); ++j) most = std::max (most, d2 (x.data(), j));
        if (v > 1.5 * most)
        {
            worst = std::max (worst, v);
            if (count == 0 || i > last + 64) { ++count; last = i; if (where.size() < 16) where.push_back (i); }
        }
    }
    return count;
}

int main (int argc, char** argv)
{
    if (argc != 6) { std::fprintf (stderr, "usage: sat_render tuner|drums <rate> <settings.txt> <in.f32|frames> <out.f32>\n"); return 2; }
    const bool tuner = std::strcmp (argv[1], "tuner") == 0;
    const double sr = std::atof (argv[2]);

    sat_tuner* t = tuner ? sat_tuner_create() : nullptr;
    sat_drums* d = tuner ? nullptr : sat_drums_create();
    if (FILE* f = std::fopen (argv[3], "r"))
    {
        // Settings that pick sizes (the tuner's delay) are applied before prepare as well.
        int id; double value;
        std::vector<std::pair<int, double>> all;
        while (std::fscanf (f, "%d %lf", &id, &value) == 2) all.push_back ({ id, value });
        std::fclose (f);
        for (auto& s : all) { if (tuner) sat_tuner_set_param (t, s.first, s.second); }
        if (tuner) sat_tuner_prepare (t, sr, 128); else sat_drums_prepare (d, sr, 128);
        for (auto& s : all) { if (tuner) sat_tuner_set_param (t, s.first, s.second); else sat_drums_set_param (d, s.first, s.second); }
    }
    else { std::fprintf (stderr, "cannot read %s\n", argv[3]); return 2; }

    const int latency = tuner ? sat_tuner_latency (t) : 0;
    std::vector<float> x;
    if (tuner)
    {
        x = readF32 (argv[4]);
        if (x.empty()) { std::fprintf (stderr, "cannot read %s\n", argv[4]); return 2; }
    }
    const size_t frames = tuner ? x.size() : (size_t) std::atol (argv[4]);
    std::vector<float> in = x;
    in.resize (((frames + (size_t) latency + 127) / 128) * 128, 0.0f);     // whole blocks, with the tail
    std::vector<float> out (in.size(), 0.0f);
    std::vector<double> micros;
    micros.reserve (in.size() / 128);

    // SAT_REPEATS=n renders n times from a reset and keeps each block's fastest time. The work
    // per block is the same every time, so the fastest run is the DSP and the rest is the machine
    // being busy with something else.
    const int repeats = std::max (1, std::atoi (std::getenv ("SAT_REPEATS") ? std::getenv ("SAT_REPEATS") : "1"));
    using clock = std::chrono::steady_clock;
    for (int r = 0; r < repeats; ++r)
    {
        if (r > 0 && tuner) sat_tuner_reset (t);
        if (r > 0 && ! tuner)
        {
            sat_drums_set_param (d, SAT_DRUMS_PLAYING, 0);
            sat_drums_reset (d);
            sat_drums_set_param (d, SAT_DRUMS_PLAYING, 1);
        }
        for (size_t i = 0, b = 0; i < in.size(); i += 128, ++b)
        {
            const auto a = clock::now();
            if (tuner) sat_tuner_process (t, in.data() + i, out.data() + i, 128);
            else sat_drums_process (d, out.data() + i, 128);
            const double us = std::chrono::duration<double, std::micro> (clock::now() - a).count();
            if (r == 0) micros.push_back (us); else micros[b] = std::min (micros[b], us);
        }
    }

    if (FILE* f = std::fopen (argv[5], "wb")) { std::fwrite (out.data(), sizeof (float), out.size(), f); std::fclose (f); }
    else { std::fprintf (stderr, "cannot write %s\n", argv[5]); return 2; }

    std::sort (micros.begin(), micros.end());
    auto at = [&] (double q) { return micros[std::min (micros.size() - 1, (size_t) (q * (double) micros.size()))]; };
    const double budget = 1.0e6 * 128.0 / sr;
    double peak = 0, worst = 0;
    bool finite = true;
    for (float v : out) { finite = finite && std::isfinite (v); peak = std::max (peak, (double) std::abs (v)); }
    std::vector<size_t> where;
    const int stepCount = tuner ? steps (x, out.data() + latency, frames, sr, worst, where) : 0;
    if (std::getenv ("SAT_SHOW_STEPS"))
        for (size_t w : where)
        {
            std::fprintf (stderr, "step at %.4f s  out:", (double) w / sr);
            for (size_t i = w - 4; i < w + 4; ++i) std::fprintf (stderr, " %+.3f", out[i + (size_t) latency]);
            std::fprintf (stderr, "  in:");
            for (size_t i = w - 4; i < w + 4; ++i) std::fprintf (stderr, " %+.3f", x[i]);
            std::fprintf (stderr, "\n");
        }
    std::printf ("{\"module\":\"%s\",\"sampleRate\":%g,\"frames\":%zu,\"blocks\":%zu,\"latency\":%d,"
                 "\"finite\":%s,\"peak\":%.6f,\"steps\":%d,\"worstStep\":%.4f,\"splices\":%.0f,\"hits\":%.0f,"
                 "\"repeats\":%d,\"blockMicros\":{\"p50\":%.2f,\"p95\":%.2f,\"p99\":%.2f,\"max\":%.2f},\"budgetMicros\":%.1f,"
                 "\"p95ShareOfBudget\":%.4f}\n",
                 argv[1], sr, frames, micros.size(), latency, finite ? "true" : "false", peak, stepCount, worst,
                 tuner ? sat_tuner_get (t, SAT_TUNER_SPLICES) : 0.0, tuner ? 0.0 : sat_drums_get (d, SAT_DRUMS_HITS), repeats,
                 at (0.5), at (0.95), at (0.99), micros.back(), budget, at (0.95) / budget);
    sat_tuner_destroy (t);
    sat_drums_destroy (d);
    return finite ? 0 : 1;
}
