// Writes a generated song and the song player's output for it, for comparing the native
// build with the WebAssembly build (test/deck_compare.mjs).
//   build/native/deck_render <folder>
// Writes, as raw 32-bit floats: stem0..3.f32 and whole.f32 (left then right, 44.1 kHz),
// and out_<mode>_<engine>.f32 (left then right, 48 kHz) for each way of running.
#include <cmath>
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>

#include "../src/deck_api.h"

static const double PI = 3.14159265358979323846;
static const double SRC = 44100, OUT = 48000;
static const int SECONDS = 20, OUT_SECONDS = 12;

static void save(const std::string& path, const float* a, size_t n) {
  FILE* f = std::fopen(path.c_str(), "wb");
  if (!f) { std::perror(path.c_str()); std::exit(2); }
  std::fwrite(a, sizeof(float), n, f);
  std::fclose(f);
}

int main(int argc, char** argv) {
  if (argc < 2) { std::fprintf(stderr, "usage: deck_render <folder>\n"); return 2; }
  const std::string dir = argv[1];
  const int frames = (int)(SECONDS * SRC);
  std::vector<float> stem[4], whole((size_t)frames * 2, 0.f);
  const double tone[4] = {440, 0, 110, 660};
  for (int s = 0; s < 4; ++s) {
    stem[s].assign((size_t)frames * 2, 0.f);
    if (tone[s] == 0) continue;
    for (int i = 0; i < frames; ++i) {
      // Whole numbers of samples per cycle are avoided on purpose; the table of values is
      // made here once and read by both builds, so no sine has to agree between them.
      const float v = (float)(0.2 * std::sin(2 * PI * tone[s] * i / SRC));
      stem[s][(size_t)i] = v;
      stem[s][(size_t)frames + (size_t)i] = 0.8f * v;
    }
  }
  unsigned seed = 4242;
  for (int b = 0; 0.5 + b * 0.5 < SECONDS - 0.5; ++b) {
    const int at = (int)((0.5 + b * 0.5) * SRC);
    for (int i = 0; i < 500; ++i) {
      seed = seed * 1664525u + 1013904223u;
      const float v = (float)(0.7 * ((double)(seed >> 8) / 8388608.0 - 1.0) * std::exp(-i / 90.0));
      stem[1][(size_t)(at + i)] = v;
      stem[1][(size_t)frames + (size_t)(at + i)] = v;
    }
  }
  for (int s = 0; s < 4; ++s) {
    for (size_t i = 0; i < whole.size(); ++i) whole[i] += stem[s][i];
    save(dir + "/stem" + std::to_string(s) + ".f32", stem[s].data(), stem[s].size());
  }
  save(dir + "/whole.f32", whole.data(), whole.size());

  for (int mode = 0; mode < 2; ++mode)
    for (int engine = 0; engine < 3; ++engine) {
      sat_deck* d = sat_deck_create();
      sat_deck_prepare(d, OUT, 128, mode, engine);
      for (int s = 0; s < 4; ++s)
        std::memcpy(sat_deck_source_alloc(d, s, 2, frames, SRC), stem[s].data(), sizeof(float) * stem[s].size());
      std::memcpy(sat_deck_source_alloc(d, SAT_DECK_WHOLE, 2, frames, SRC), whole.data(), sizeof(float) * whole.size());
      double beats[2] = {0, 32}, secs[2] = {0.5, 16.5};
      sat_deck_map_set(d, beats, secs, 2, 120);
      const int total = (int)(OUT_SECONDS * OUT);
      std::vector<float> out((size_t)total * 2);
      // The same moves as deck_compare.mjs, at the same blocks.
      for (int at = 0, block = 0; at < total; at += 128, ++block) {
        if (block == 0) sat_deck_command(d, SAT_DECK_PLAY, 0, 0);
        if (block == 375) sat_deck_command(d, SAT_DECK_STEMS_READY, 0, 0);   // 1 s
        if (block == 750) sat_deck_command(d, SAT_DECK_KEY, 2, 0);           // 2 s
        if (block == 1125) sat_deck_command(d, SAT_DECK_STEM, 1, 0);         // 3 s
        if (block == 1500) sat_deck_command(d, SAT_DECK_JUMP, 20, 0);        // 4 s
        if (block == 1875) sat_deck_command(d, SAT_DECK_STEM, 1, 1);         // 5 s
        if (block == 2250) sat_deck_command(d, SAT_DECK_GAIN, 0.5, 0);       // 6 s
        const int n = total - at < 128 ? total - at : 128;
        sat_deck_process(d, out.data() + at, out.data() + total + at, n, block < 3000 ? 126.0 : 118.0);
      }
      save(dir + "/out_" + std::to_string(mode) + "_" + std::to_string(engine) + ".f32", out.data(), out.size());
      sat_deck_destroy(d);
    }
  return 0;
}
