// analysis_cli <file.f32> <channels> <rate>: raw 32-bit float audio, one channel after the
// other. Prints the result, header then beats, as one JSON array.
#include "sattari_analysis.h"

#include <cstdio>
#include <cstdlib>
#include <vector>

int main (int argc, char** argv)
{
    if (argc != 4) return 2;
    std::FILE* f = std::fopen (argv[1], "rb");
    if (f == nullptr) return 2;
    std::fseek (f, 0, SEEK_END);
    const long bytes = std::ftell (f);
    std::fseek (f, 0, SEEK_SET);
    std::vector<float> audio ((size_t) bytes / sizeof (float));
    if (std::fread (audio.data(), sizeof (float), audio.size(), f) != audio.size()) return 2;
    std::fclose (f);
    const int channels = std::atoi (argv[2]);
    std::vector<double> out (16384);
    const int total = sat_analysis_run (audio.data(), channels, (int) audio.size() / channels,
                                        std::atof (argv[3]), out.data(), (int) out.size());
    std::printf ("[");
    for (int i = 0; i < total; ++i) std::printf ("%s%.17g", i ? "," : "", out[(size_t) i]);
    std::printf ("]\n");
    return 0;
}
