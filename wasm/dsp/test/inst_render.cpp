// Renders one instrument scene natively, for inst_compare.mjs.
//   inst_render <scene.txt> <out.f32>
// scene.txt: "type <0|1> rate <hz> frames <n>", then "source <slot> <frames> <rate> <file.f32>"
// lines, then "<frame> <cmd> <a> <b> <x> <y> <z>" in rising frame order. Blocks of 128, split
// at command frames. out.f32: all of the left channel, then all of the right.
#include "inst_api.h"

#include <algorithm>
#include <cstdio>
#include <cstring>
#include <vector>

int main (int argc, char** argv)
{
    if (argc != 3) return 2;
    FILE* in = std::fopen (argv[1], "r");
    if (in == nullptr) return 2;
    int type = 0;
    double rate = 48000;
    long long frames = 0;
    if (std::fscanf (in, " type %d rate %lf frames %lld", &type, &rate, &frames) != 3) return 2;
    sat_inst* inst = sat_inst_create (type);
    if (inst == nullptr || ! sat_inst_prepare (inst, rate, 128)) return 2;

    int slot = 0, n = 0;
    double sourceRate = 0;
    char path[1024];
    while (std::fscanf (in, " source %d %d %lf %1023s", &slot, &n, &sourceRate, path) == 4)
    {
        float* at = sat_inst_source_alloc (inst, slot, 1, n, sourceRate);
        FILE* f = std::fopen (path, "rb");
        if (at == nullptr || f == nullptr || std::fread (at, 4, (size_t) n, f) != (size_t) n) return 2;
        std::fclose (f);
        sat_inst_command (inst, SAT_I_SOURCE_VALID, slot, 0, n, 0, 0);
    }

    struct Cmd { long long frame; int cmd, a, b; double x, y, z; };
    std::vector<Cmd> cmds;
    Cmd c;
    while (std::fscanf (in, " %lld %d %d %d %lf %lf %lf", &c.frame, &c.cmd, &c.a, &c.b, &c.x, &c.y, &c.z) == 7)
        cmds.push_back (c);
    std::fclose (in);

    std::vector<float> left ((size_t) frames), right ((size_t) frames);
    size_t next = 0;
    for (long long done = 0; done < frames;)
    {
        while (next < cmds.size() && cmds[next].frame <= done)
        {
            const Cmd& k = cmds[next++];
            sat_inst_command (inst, k.cmd, k.a, k.b, k.x, k.y, k.z);
        }
        long long m = std::min<long long> (128, frames - done);
        if (next < cmds.size()) m = std::min (m, cmds[next].frame - done);
        sat_inst_process (inst, left.data() + done, right.data() + done, (int) m, (double) done, 1);
        done += m;
    }
    FILE* out = std::fopen (argv[2], "wb");
    if (out == nullptr) return 2;
    std::fwrite (left.data(), 4, left.size(), out);
    std::fwrite (right.data(), 4, right.size(), out);
    std::fclose (out);
    sat_inst_destroy (inst);
    return 0;
}
