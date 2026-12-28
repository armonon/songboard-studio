// Renders a list of cases through the native amp and cabinet, for the comparison with the
// WebAssembly build (amp_compare.mjs). The cases are described by the caller, so both builds
// get the same ones:
//
//   amp_render <cases.txt> <input.f32> <output.f32>
//
// cases.txt, one case a line:  <sample rate> <frames> <block> <steps...>
//   a step is  T<type>  (1 amp, 2 cabinet: adds that unit to the chain)
//              S<unit>:<param>:<value>@<frame>   set a parameter of chain unit <unit> at <frame>
//              B<unit>:<0|1>@<frame>             bypass
// The input file holds every case's mono input one after another; the output the same.
#include "amp_api.h"

#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>

struct Step { char kind; int unit, param; double value; long frame; };

int main (int argc, char** argv)
{
    if (argc < 4) { std::fprintf (stderr, "usage: amp_render cases.txt input.f32 output.f32\n"); return 2; }
    FILE* cases = std::fopen (argv[1], "r");
    FILE* in = std::fopen (argv[2], "rb");
    FILE* out = std::fopen (argv[3], "wb");
    if (! cases || ! in || ! out) { std::fprintf (stderr, "cannot open the files\n"); return 2; }
    char line[4096];
    while (std::fgets (line, sizeof line, cases))
    {
        double sr = 0;
        long frames = 0;
        int block = 0, used = 0;
        if (std::sscanf (line, "%lf %ld %d%n", &sr, &frames, &block, &used) != 3) continue;
        std::vector<sat_amp*> chain;
        std::vector<Step> steps;
        for (char* tok = std::strtok (line + used, " \n"); tok; tok = std::strtok (nullptr, " \n"))
        {
            if (tok[0] == 'T')
            {
                sat_amp* u = sat_amp_create (std::atoi (tok + 1));
                sat_amp_prepare (u, sr, 4096);
                chain.push_back (u);
            }
            else if (tok[0] == 'S')
            {
                Step s { 'S', 0, 0, 0, 0 };
                std::sscanf (tok + 1, "%d:%d:%lf@%ld", &s.unit, &s.param, &s.value, &s.frame);
                steps.push_back (s);
            }
            else if (tok[0] == 'B')
            {
                Step s { 'B', 0, 0, 0, 0 };
                std::sscanf (tok + 1, "%d:%lf@%ld", &s.unit, &s.value, &s.frame);
                steps.push_back (s);
            }
        }
        std::vector<float> x ((size_t) frames), l ((size_t) frames), r ((size_t) frames);
        if (std::fread (x.data(), sizeof (float), (size_t) frames, in) != (size_t) frames) { std::fprintf (stderr, "short input\n"); return 2; }
        for (long at = 0; at < frames; at += block)
        {
            for (const Step& s : steps)
                if (s.frame >= at && s.frame < at + block)
                {
                    if (s.kind == 'S') sat_amp_set_param (chain[(size_t) s.unit], s.param, s.value);
                    else sat_amp_set_bypass (chain[(size_t) s.unit], s.value != 0.0);
                }
            const int n = (int) std::min ((long) block, frames - at);
            const float* a = x.data() + at;
            const float* b = x.data() + at;
            for (sat_amp* u : chain)
            {
                sat_amp_process (u, a, b, l.data() + at, r.data() + at, n);
                a = l.data() + at;
                b = r.data() + at;
            }
        }
        std::fwrite (l.data(), sizeof (float), (size_t) frames, out);
        for (sat_amp* u : chain) sat_amp_destroy (u);
    }
    std::fclose (out);
    return 0;
}
