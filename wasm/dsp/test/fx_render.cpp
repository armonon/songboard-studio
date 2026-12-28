// Renders one effect natively, for the comparison with the WebAssembly build.
//   fx_render <type> <sample rate> <events.txt> <in.f32> <out.f32>
// Audio files are raw float, left then right of the whole length. Events, one per line:
//   <frame> p <id> <value>   set a parameter      <frame> b <0|1>   bypass
//   <frame> t <bpm>          transport (playing, beat = frame's position at that tempo)
// Frames must rise. Blocks are 128 samples, split where an event falls.
// Prints the block times: the fastest of 3 passes per block, as percentiles, in microseconds.
#include "fx_signals.h"

#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <string>

struct Event { long frame; char kind; double a, b; };

int main (int argc, char** argv)
{
    if (argc != 6) { std::fprintf (stderr, "usage: fx_render type rate events in out\n"); return 2; }
    const int type = std::atoi (argv[1]);
    const double sr = std::atof (argv[2]);

    std::vector<Event> events;
    if (FILE* f = std::fopen (argv[3], "r"))
    {
        long frame; char kind;
        while (std::fscanf (f, "%ld %c", &frame, &kind) == 2)
        {
            Event e { frame, kind, 0, 0 };
            if (kind == 'p') { if (std::fscanf (f, "%lf %lf", &e.a, &e.b) != 2) break; }
            else if (std::fscanf (f, "%lf", &e.a) != 1) break;
            events.push_back (e);
        }
        std::fclose (f);
    }
    else return 2;

    FILE* f = std::fopen (argv[4], "rb");
    if (! f) return 2;
    std::fseek (f, 0, SEEK_END);
    const size_t n = (size_t) std::ftell (f) / (2 * sizeof (float));
    std::fseek (f, 0, SEEK_SET);
    sig::Stereo in (n), out (n);
    if (std::fread (in.l.data(), sizeof (float), n, f) != n || std::fread (in.r.data(), sizeof (float), n, f) != n) return 2;
    std::fclose (f);

    std::vector<double> micros;
    for (int pass = 0; pass < 3; ++pass)
    {
        sat_rack* fx = sat_rack_create (type);
        if (! fx) return 2;
        size_t next = 0;
        auto apply = [&] (long at)
        {
            for (; next < events.size() && events[next].frame <= at; ++next)
            {
                const Event& e = events[next];
                if (e.kind == 'p') sat_rack_set_param (fx, (int) e.a, e.b);
                else if (e.kind == 'b') sat_rack_set_bypass (fx, (int) e.a);
                else sat_rack_set_transport (fx, e.a, (double) e.frame * e.a / (60.0 * sr), 1);
            }
        };
        apply (0);
        sat_rack_prepare (fx, sr, 128);
        size_t at = 0, block = 0;
        while (at < n)
        {
            apply ((long) at);
            size_t len = std::min ((size_t) 128, n - at);
            if (next < events.size()) len = std::min (len, (size_t) (events[next].frame - (long) at));
            const auto start = std::chrono::steady_clock::now();
            sat_rack_process (fx, in.l.data() + at, in.r.data() + at, out.l.data() + at, out.r.data() + at, (int) len);
            const double us = std::chrono::duration<double, std::micro> (std::chrono::steady_clock::now() - start).count();
            if (len == 128)
            {
                if (pass == 0) micros.push_back (us);
                else if (block < micros.size()) micros[block] = std::min (micros[block], us);
                ++block;
            }
            at += len;
        }
        sat_rack_destroy (fx);
    }

    f = std::fopen (argv[5], "wb");
    if (! f) return 2;
    std::fwrite (out.l.data(), sizeof (float), n, f);
    std::fwrite (out.r.data(), sizeof (float), n, f);
    std::fclose (f);

    std::sort (micros.begin(), micros.end());
    auto q = [&] (double p) { return micros.empty() ? 0.0 : micros[std::min (micros.size() - 1, (size_t) (p * (double) micros.size()))]; };
    std::printf ("{\"p50\":%.3f,\"p99\":%.3f,\"max\":%.3f}\n", q (0.5), q (0.99), micros.empty() ? 0.0 : micros.back());
    return 0;
}
