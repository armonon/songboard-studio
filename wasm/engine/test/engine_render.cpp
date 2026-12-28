// Renders a scene file through the native engine, for the native-against-WebAssembly
// comparison (compare.mjs writes the scene). Lines of the scene file:
//   engine <sample rate> <max block> <tracks> <tuner pool> <echo pool>
//   rack <handle> <type>
//   pad <instrument> <slot> <frames> <rate> <file of raw floats>     audio for an instrument's pads
//   source <slot> <channels> <frames> <file of raw floats, channel after channel>
//   cmd <frame> <type> <a> <b> <c> <x> <y> <z>
//   render <frames> <block> <output file: left then right, raw floats>
// Prints one line of JSON with the render time.
#include "sattari_engine.h"

#include <chrono>
#include <cstdio>
#include <cstring>
#include <vector>

int main (int argc, char** argv)
{
    if (argc < 2) { std::fprintf (stderr, "usage: engine_render scene.txt\n"); return 2; }
    std::FILE* scene = std::fopen (argv[1], "r");
    if (scene == nullptr) { std::fprintf (stderr, "cannot read %s\n", argv[1]); return 2; }
    sat_engine* e = nullptr;
    struct Cmd { double frame; int type, a, b, c; double x, y, z; };
    std::vector<Cmd> commands;
    char word[32], path[1024];
    while (std::fscanf (scene, "%31s", word) == 1)
    {
        if (std::strcmp (word, "engine") == 0)
        {
            double sr; int block, tracks, tuners, echoes;
            if (std::fscanf (scene, "%lf %d %d %d %d", &sr, &block, &tracks, &tuners, &echoes) != 5) return 2;
            e = sat_engine_create (sr, block, tracks, tuners, echoes);
            if (e == nullptr) { std::fprintf (stderr, "create failed\n"); return 1; }
        }
        else if (std::strcmp (word, "rack") == 0)
        {
            int handle, type;
            if (std::fscanf (scene, "%d %d", &handle, &type) != 2 || e == nullptr) return 2;
            if (! sat_engine_rack_create (e, handle, type) || ! sat_engine_rack_prepare (e, handle)) { std::fprintf (stderr, "rack %d failed\n", handle); return 1; }
        }
        else if (std::strcmp (word, "pad") == 0)
        {
            int instrument, slot, frames; double rate;
            if (std::fscanf (scene, "%d %d %d %lf %1023s", &instrument, &slot, &frames, &rate, path) != 5) return 2;
            float* data = sat_engine_inst_source_alloc (e, instrument, slot, 1, frames, rate);
            std::FILE* in = std::fopen (path, "rb");
            if (data == nullptr || in == nullptr || std::fread (data, sizeof (float), (size_t) frames, in) != (size_t) frames) return 1;
            std::fclose (in);
        }
        else if (std::strcmp (word, "source") == 0)
        {
            int slot, channels, frames;
            if (std::fscanf (scene, "%d %d %d %1023s", &slot, &channels, &frames, path) != 4) return 2;
            float* data = sat_engine_source_alloc (e, slot, channels, frames);
            std::FILE* in = std::fopen (path, "rb");
            if (data == nullptr || in == nullptr) { std::fprintf (stderr, "source %d failed\n", slot); return 1; }
            const size_t want = (size_t) channels * (size_t) frames;
            if (std::fread (data, sizeof (float), want, in) != want) return 1;
            std::fclose (in);
            sat_engine_push (e, 0, SAT_CMD_SOURCE_VALID, slot, 0, 0, frames, 0, 0);
        }
        else if (std::strcmp (word, "cmd") == 0)
        {
            Cmd c;
            if (std::fscanf (scene, "%lf %d %d %d %d %lf %lf %lf", &c.frame, &c.type, &c.a, &c.b, &c.c, &c.x, &c.y, &c.z) != 8) return 2;
            commands.push_back (c);
        }
        else if (std::strcmp (word, "render") == 0)
        {
            long long frames; int block;
            if (std::fscanf (scene, "%lld %d %1023s", &frames, &block, path) != 3 || e == nullptr) return 2;
            std::vector<float> left ((size_t) frames), right ((size_t) frames);
            size_t next = 0;
            const auto start = std::chrono::steady_clock::now();
            for (long long done = 0; done < frames; done += block)
            {
                // Feed every command that is due before this block ends, as the worklet does.
                while (next < commands.size() && commands[next].frame < (double) (done + block))
                {
                    const Cmd& c = commands[next];
                    if (sat_engine_push (e, c.frame, c.type, c.a, c.b, c.c, c.x, c.y, c.z) == 0) break;
                    ++next;
                }
                const int n = (int) std::min<long long> (block, frames - done);
                sat_engine_process (e, left.data() + done, right.data() + done, n);
            }
            const double seconds = std::chrono::duration<double> (std::chrono::steady_clock::now() - start).count();
            std::FILE* out = std::fopen (path, "wb");
            if (out == nullptr) return 1;
            std::fwrite (left.data(), sizeof (float), left.size(), out);
            std::fwrite (right.data(), sizeof (float), right.size(), out);
            std::fclose (out);
            const double* m = sat_engine_mirror (e);
            std::printf ("{\"seconds\":%.6f,\"latency\":%d,\"droppedFrames\":%.0f,\"fxRefused\":%.0f,\"late\":%.0f,\"hits\":%.0f,\"wraps\":%.0f,\"memoryBytes\":%.0f}\n",
                         seconds, sat_engine_latency (e), m[SAT_M_DROPPED_FRAMES], m[SAT_M_FX_REFUSED], m[SAT_M_LATE_COMMANDS],
                         m[SAT_M_DRUM_HITS], m[SAT_M_LOOP_WRAPS], sat_engine_memory_bytes (e));
        }
    }
    std::fclose (scene);
    sat_engine_destroy (e);
    return 0;
}
