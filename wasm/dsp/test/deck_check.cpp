// Native checks of the song player (deck_api.h), on a generated song.
// The song is not music: a tone for each of three stems and a click on every beat for the
// drums, so that pitch and timing can be read off the output exactly.
//   build/native/deck_check          every check
//   build/native/deck_check cost     only the cost table
#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <new>
#include <vector>

#include "../src/deck_api.h"

static long gNews = 0;
static long gHeap = 0;
static bool gCounting = false;
void* operator new(size_t n) { if (gCounting) ++gNews; return std::malloc(n); }
void* operator new[](size_t n) { if (gCounting) ++gNews; return std::malloc(n); }
void* operator new(size_t n, const std::nothrow_t&) noexcept { if (gCounting) ++gNews; return std::malloc(n); }
void operator delete(void* p) noexcept { std::free(p); }
void operator delete[](void* p) noexcept { std::free(p); }
void operator delete(void* p, size_t) noexcept { std::free(p); }
#ifdef __APPLE__
extern "C" {
typedef void(malloc_logger_t)(uint32_t, uintptr_t, uintptr_t, uintptr_t, uintptr_t, uint32_t);
extern malloc_logger_t* malloc_logger;
}
static void countHeap(uint32_t, uintptr_t, uintptr_t, uintptr_t, uintptr_t, uint32_t) { if (gCounting) ++gHeap; }
static bool hookHeap() { malloc_logger = countHeap; return true; }
#else
static bool hookHeap() { return false; }
#endif

namespace {

int fails = 0, passes = 0;
void check(bool ok, const char* what, double value = NAN) {
  if (std::isnan(value)) std::printf("%s  %s\n", ok ? "ok  " : "FAIL", what);
  else std::printf("%s  %s (%g)\n", ok ? "ok  " : "FAIL", what, value);
  ok ? ++passes : ++fails;
}

const double PI = 3.14159265358979323846;
const double SRC_RATE = 44100;
const double OUT_RATE = 48000;
const double SONG_BPM = 120;
const double FIRST_BEAT = 0.5;  // seconds into the file
const int SONG_SECONDS = 40;
const double TONE[4] = {440, 0, 110, 660};  // vocals, drums (clicks), bass, other

struct Song {
  std::vector<float> stem[4];
  std::vector<float> whole;
  int frames = 0;
};

// wobble: the beat drifts by this many seconds, slowly, as a played song does.
Song makeSong(double wobble, std::vector<double>* beats, std::vector<double>* seconds) {
  Song song;
  song.frames = (int)(SONG_SECONDS * SRC_RATE);
  for (auto& s : song.stem) s.assign((size_t)song.frames * 2, 0.f);
  for (int s = 0; s < 4; ++s) {
    if (TONE[s] == 0) continue;
    for (int i = 0; i < song.frames; ++i) {
      const float v = (float)(0.2 * std::sin(2 * PI * TONE[s] * i / SRC_RATE));
      song.stem[s][(size_t)i] = v;
      song.stem[s][(size_t)song.frames + (size_t)i] = v;
    }
  }
  unsigned seed = 12345;
  for (int b = 0;; ++b) {
    const double t = FIRST_BEAT + b * 60.0 / SONG_BPM + wobble * std::sin(2 * PI * b / 37.0);
    if (t > SONG_SECONDS - 0.5) break;
    if (beats) { beats->push_back(b); seconds->push_back(t); }
    const int at = (int)std::floor(t * SRC_RATE + 0.5);
    for (int i = 0; i < (int)(0.012 * SRC_RATE); ++i) {
      seed = seed * 1664525u + 1013904223u;
      const double noise = (double)(seed >> 8) / 8388608.0 - 1.0;
      const float v = (float)(0.7 * noise * std::exp(-i / (0.002 * SRC_RATE)));
      song.stem[1][(size_t)(at + i)] = v;
      song.stem[1][(size_t)song.frames + (size_t)(at + i)] = v;
    }
  }
  song.whole.assign((size_t)song.frames * 2, 0.f);
  for (int s = 0; s < 4; ++s)
    for (size_t i = 0; i < song.whole.size(); ++i) song.whole[i] += song.stem[s][i];
  return song;
}

sat_deck* makeDeck(const Song& song, int mode, int engine, const std::vector<double>& beats,
                   const std::vector<double>& seconds, bool withStems = true) {
  sat_deck* d = sat_deck_create();
  if (!sat_deck_prepare(d, OUT_RATE, 512, mode, engine)) return nullptr;
  for (int s = 0; s < 4; ++s) {
    if (!withStems) break;
    float* to = sat_deck_source_alloc(d, s, 2, song.frames, SRC_RATE);
    std::memcpy(to, song.stem[s].data(), sizeof(float) * song.stem[s].size());
  }
  float* to = sat_deck_source_alloc(d, SAT_DECK_WHOLE, 2, song.frames, SRC_RATE);
  std::memcpy(to, song.whole.data(), sizeof(float) * song.whole.size());
  sat_deck_map_set(d, beats.data(), seconds.data(), (int)beats.size(), SONG_BPM);
  if (withStems) sat_deck_command(d, SAT_DECK_STEMS_READY, 0, 0);
  return d;
}

struct Step { double at; int command; double a, b; };

// Runs the player for `seconds`, in blocks of `block`, doing each step at its time (to the
// frame: a block is cut there). Returns the left channel; right is checked equal elsewhere.
std::vector<float> run(sat_deck* d, double seconds, int block, double bpm, std::vector<Step> steps,
                       std::vector<float>* right = nullptr, std::vector<double>* blockMs = nullptr,
                       double bpmAfter = 0, double bpmAt = 0) {
  const int total = (int)(seconds * OUT_RATE);
  std::vector<float> L((size_t)total), R((size_t)total);
  size_t next = 0;
  int at = 0;
  while (at < total) {
    while (next < steps.size() && (int)(steps[next].at * OUT_RATE) <= at) {
      sat_deck_command(d, steps[next].command, steps[next].a, steps[next].b);
      ++next;
    }
    int n = block;
    if (n > total - at) n = total - at;
    if (next < steps.size()) {
      const int until = (int)(steps[next].at * OUT_RATE) - at;
      if (until > 0 && until < n) n = until;
    }
    const double tempo = bpmAfter > 0 && at >= (int)(bpmAt * OUT_RATE) ? bpmAfter : bpm;
    const auto t0 = std::chrono::steady_clock::now();
    sat_deck_process(d, L.data() + at, R.data() + at, n, tempo);
    if (blockMs)
      blockMs->push_back(std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count());
    at += n;
  }
  if (right) *right = R;
  return L;
}

// Frequency of a steady tone near f0, from the turn of its phase between two windows.
double toneHz(const std::vector<float>& x, double f0, double fromSec, double toSec) {
  const int a = (int)(fromSec * OUT_RATE), b = (int)(toSec * OUT_RATE);
  const int half = (b - a) / 2;
  double ph[2];
  for (int w = 0; w < 2; ++w) {
    double re = 0, im = 0;
    for (int i = 0; i < half; ++i) {
      const int n = a + w * half + i;
      const double win = 0.5 - 0.5 * std::cos(2 * PI * i / half);
      re += win * x[(size_t)n] * std::cos(2 * PI * f0 * n / OUT_RATE);
      im -= win * x[(size_t)n] * std::sin(2 * PI * f0 * n / OUT_RATE);
    }
    ph[w] = std::atan2(im, re);
  }
  double turn = ph[1] - ph[0];
  while (turn > PI) turn -= 2 * PI;
  while (turn < -PI) turn += 2 * PI;
  return f0 + turn / (2 * PI) * OUT_RATE / half;
}
double cents(double hz, double want) { return 1200 * std::log2(hz / want); }

// Level of a tone near f0 in a window starting at a moment (a smooth window, so the other
// tones and the clicks do not leak in). 40 ms unless told otherwise.
double toneLevel(const std::vector<float>& x, double f0, double atSec, double span = 0.040) {
  const int n0 = (int)(atSec * OUT_RATE), len = (int)(span * OUT_RATE);
  double re = 0, im = 0, sum = 0;
  for (int i = 0; i < len; ++i) {
    const int n = n0 + i;
    if (n < 0 || n >= (int)x.size()) return 0;
    const double win = 0.5 - 0.5 * std::cos(2 * PI * i / len);
    re += win * x[(size_t)n] * std::cos(2 * PI * f0 * n / OUT_RATE);
    im += win * x[(size_t)n] * std::sin(2 * PI * f0 * n / OUT_RATE);
    sum += win;
  }
  return 2 * std::sqrt(re * re + im * im) / sum;
}

// Where the clicks are: the loudest moment of fast change in each stretch above a threshold.
std::vector<double> clickTimes(const std::vector<float>& x, double fromSec) {
  std::vector<double> times;
  const int hop = 8;
  std::vector<double> env;
  double prev = 0;
  for (size_t i = 1; i + hop < x.size(); i += hop) {
    double e = 0;
    for (int k = 0; k < hop; ++k) {
      const double dv = x[i + (size_t)k] - x[i + (size_t)k - 1];
      e += dv * dv;
    }
    prev = 0.5 * prev + 0.5 * e;
    env.push_back(prev);
  }
  double top = 0;
  for (double e : env) if (e > top) top = e;
  const double gate = top * 0.08;
  for (size_t i = 0; i < env.size();) {
    if (env[i] < gate) { ++i; continue; }
    // The start of the click: where the rise first passes a tenth of this click's top.
    size_t end = i;
    double peak = 0;
    while (end < env.size() && (env[end] >= gate || end - i < 200)) { if (env[end] > peak) peak = env[end]; ++end; }
    size_t start = i;
    for (size_t k = i > 300 ? i - 300 : 0; k < end; ++k) if (env[k] > peak * 0.1) { start = k; break; }
    const double t = (double)(start * hop) / OUT_RATE;
    if (t >= fromSec) times.push_back(t);
    i = end + 400;
  }
  return times;
}

double percentile(std::vector<double> v, double p) {
  if (v.empty()) return 0;
  std::sort(v.begin(), v.end());
  return v[(size_t)((v.size() - 1) * p)];
}

void costTable(const Song& song, const std::vector<double>& beats, const std::vector<double>& seconds) {
  double load[3] = {0, 0, 0};
  getloadavg(load, 3);
  std::printf("\nCost of one song, blocks of 128 at 48 kHz (budget 2.667 ms), 20 s, shared tempo 128 against the\n"
              "song's 120, key +2, one jump; fastest of 3 runs per block. Generated song. Load average %.1f.\n", load[0]);
  std::printf("| Stems | Engine | p50 ms | p99 ms | max ms | p99 share | Start delay | System memory calls |\n|---|---|---|---|---|---|---|---|\n");
  for (int mode = 0; mode < 2; ++mode)
    for (int engine = 0; engine < 3; ++engine) {
      std::vector<double> best;
      double delay = 0, misses = 0;
      for (int pass = 0; pass < 3; ++pass) {
        sat_deck* d = makeDeck(song, mode, engine, beats, seconds);
        delay = sat_deck_get(d, SAT_DECK_START_DELAY);
        std::vector<double> ms;
        const double missesBefore = sat_deck_get(d, SAT_DECK_POOL_MISSES);
        run(d, 20, 128, 128, {{0, SAT_DECK_KEY, 2, 0}, {0, SAT_DECK_PLAY, 0, 0}, {10, SAT_DECK_JUMP, 40, 0}}, nullptr, &ms);
        misses = sat_deck_get(d, SAT_DECK_POOL_MISSES) - missesBefore;
        sat_deck_destroy(d);
        if (best.empty()) best = ms;
        else for (size_t i = 0; i < ms.size(); ++i) if (ms[i] < best[i]) best[i] = ms[i];
      }
      const double p99 = percentile(best, 0.99);
      std::printf("| %s | %s | %.3f | %.3f | %.3f | %.1f%% | %.0f frames, %.1f ms | %.0f |\n",
                  mode ? "one stretcher each" : "summed, one stretcher", engine == 1 ? "R2 (faster)" : engine == 2 ? "R3, short window" : "R3 (finer)",
                  percentile(best, 0.5), p99, percentile(best, 1.0), 100 * p99 / (128000.0 / OUT_RATE), delay,
                  1000 * delay / OUT_RATE, misses);
    }
}

}  // namespace

int main(int argc, char** argv) {
  std::vector<double> beats, seconds;
  const Song song = makeSong(0, &beats, &seconds);
  if (argc > 1 && !std::strcmp(argv[1], "cost")) { costTable(song, beats, seconds); return 0; }
  if (argc > 1 && !std::strcmp(argv[1], "spread")) {
    // How far apart to keep the four stretchers' bursts: p99 of a 128 block for each spread.
    for (int engine = 1; engine < 3; ++engine)
      for (int spread : {0, 32, 64, 96, 128, 192, 256, 384}) {
        std::vector<double> best;
        for (int pass = 0; pass < 3; ++pass) {
          sat_deck* d = makeDeck(song, SAT_DECK_EACH, engine, beats, seconds);
          std::vector<double> ms;
          run(d, 15, 128, 128, {{0, 99, (double)spread, 0}, {0, SAT_DECK_KEY, 2, 0}, {0, SAT_DECK_PLAY, 0, 0}}, nullptr, &ms);
          sat_deck_destroy(d);
          if (best.empty()) best = ms;
          else for (size_t i = 0; i < ms.size(); ++i) if (ms[i] < best[i]) best[i] = ms[i];
        }
        double mean = 0;
        for (double m : best) mean += m / best.size();
        std::printf("engine %d spread %3d: mean %.3f p50 %.3f p99 %.3f max %.3f ms\n", engine, spread, mean,
                    percentile(best, 0.5), percentile(best, 0.99), percentile(best, 1.0));
      }
    return 0;
  }
  const bool canHeap = hookHeap();

  // Two ways are checked in full: the desktop's (summed, R3), and the one picked for the
  // browser (one stretcher for each stem, R3 with its short window). One stretcher each with
  // R2 was tried on 2026-12-26 and failed four of these checks (clicks 6.3 ms off at key +2, a
  // dip to 67% when the stems replace the whole song, memory taken at reset), so it is not used.
  const int WAYS[2][2] = {{SAT_DECK_SUM, SAT_DECK_FINER}, {SAT_DECK_EACH, SAT_DECK_FINER_SHORT}};
  for (const auto& way : WAYS) {
    const int mode = way[0];
    const int ENGINE = way[1];
    std::printf("\n== %s, %s ==\n", mode ? "one stretcher for each stem" : "stems summed, one stretcher",
                ENGINE == 1 ? "R2" : ENGINE == 2 ? "R3 short window" : "R3");
    // 1. The song's own tempo: beats land where the clock says, pitch is the song's.
    {
      sat_deck* d = makeDeck(song, mode, ENGINE, beats, seconds);
      std::vector<float> R;
      auto L = run(d, 12, 128, 120, {{0, SAT_DECK_PLAY, 0, 0}}, &R);
      double worst = 0;
      const auto clicks = clickTimes(L, 1.0);
      for (double t : clicks) {
        const double off = std::remainder(t, 0.5);
        if (std::fabs(off) > std::fabs(worst)) worst = off;
      }
      check(clicks.size() >= 20, "own tempo: a click on every beat", (double)clicks.size());
      check(std::fabs(worst) < 0.005, "own tempo: every click within 5 ms of its beat, worst ms", worst * 1000);
      check(std::fabs(cents(toneHz(L, 440, 4, 10), 440)) < 1, "own tempo: 440 Hz within 1 cent, cents",
            cents(toneHz(L, 440, 4, 10), 440));
      double diff = 0;
      for (size_t i = 0; i < L.size(); ++i) diff = std::fmax(diff, std::fabs(L[i] - R[i]));
      check(diff < 1e-4, "left and right the same for a centred song", diff);
      check(std::fabs(sat_deck_get(d, SAT_DECK_OFF_MAP)) < 0.002, "the sound is on the map at the end, ms off",
            1000 * sat_deck_get(d, SAT_DECK_OFF_MAP));
      sat_deck_destroy(d);
    }
    // 2. A changed tempo: beats at the new tempo, pitch held.
    {
      sat_deck* d = makeDeck(song, mode, ENGINE, beats, seconds);
      auto L = run(d, 14, 128, 128, {{0, SAT_DECK_PLAY, 0, 0}});
      double worst = 0;
      const auto clicks = clickTimes(L, 1.0);
      for (double t : clicks) {
        const double off = std::remainder(t, 60.0 / 128);
        if (std::fabs(off) > std::fabs(worst)) worst = off;
      }
      check(clicks.size() >= 25, "tempo 128: a click on every beat", (double)clicks.size());
      check(std::fabs(worst) < 0.005, "tempo 128: every click within 5 ms of its beat, worst ms", worst * 1000);
      const double c = cents(toneHz(L, 440, 4, 12), 440);
      check(std::fabs(c) < 1, "tempo 128: 440 Hz held within 1 cent, cents", c);
      sat_deck_destroy(d);
    }
    // 3. A changed key: 2 semitones up, tempo unchanged.
    {
      sat_deck* d = makeDeck(song, mode, ENGINE, beats, seconds);
      auto L = run(d, 12, 128, 120, {{0, SAT_DECK_KEY, 2, 0}, {0, SAT_DECK_PLAY, 0, 0}});
      const double want = 440 * std::pow(2.0, 2.0 / 12);
      const double c = cents(toneHz(L, want, 4, 10), want);
      check(std::fabs(c) < 1, "key +2: the tone is 2 semitones up within 1 cent, cents", c);
      double worst = 0;
      for (double t : clickTimes(L, 1.0)) {
        const double off = std::remainder(t, 0.5);
        if (std::fabs(off) > std::fabs(worst)) worst = off;
      }
      check(std::fabs(worst) < 0.005, "key +2: clicks still within 5 ms of their beats, worst ms", worst * 1000);
      sat_deck_destroy(d);
    }
    // 4. The same output however process is called; nothing allocated; the same after reset.
    {
      const std::vector<Step> steps = {{0, SAT_DECK_PLAY, 0, 0}, {1.0, SAT_DECK_STEM, 1, 0},
                                       {2.0, SAT_DECK_JUMP, 24, 0}, {2.5, SAT_DECK_KEY, -1, 0},
                                       {3.0, SAT_DECK_GAIN, 0.5, 0}, {3.5, SAT_DECK_STEM, 1, 1}};
      sat_deck* d = makeDeck(song, mode, ENGINE, beats, seconds);
      gNews = gHeap = 0;
      gCounting = true;
      sat_deck_reset(d);
      sat_deck_command(d, SAT_DECK_STEMS_READY, 0, 0);
      gCounting = false;
      const long resetNews = gNews, resetHeap = gHeap;
      std::vector<float> scratchL(128), scratchR(128);
      gNews = gHeap = 0;
      gCounting = true;
      size_t nextStep = 0;
      for (int i = 0; i < 2000; ++i) {
        const long before = gHeap;
        const int command = nextStep < steps.size() && i % 200 == 0 ? steps[nextStep].command : 0;
        if (command) { sat_deck_command(d, command, steps[nextStep].a, steps[nextStep].b); ++nextStep; }
        sat_deck_process(d, scratchL.data(), scratchR.data(), 128, 126);
        if (gHeap != before && std::getenv("DECK_SHOW_ALLOC")) {
          gCounting = false;
          std::printf("note  block %d (command %d): %ld malloc calls\n", i, command, gHeap - before);
          gCounting = true;
        }
      }
      gCounting = false;
      check(gNews == 0 && resetNews == 0, "no operator new in command, process or reset", (double)(gNews + resetNews));
      if (canHeap) check(gHeap == 0 && resetHeap == 0, "no malloc in command, process or reset", (double)(gHeap + resetHeap));
      else std::printf("note  malloc could not be counted on this system\n");
      // Rubber Band's finer engine does not come back from its own reset exactly as new
      // (measured on the library alone: test/deck_rbreset.cpp). So a reset player plays in
      // time but not sample for sample; a take that must repeat exactly uses a new player.
      sat_deck_reset(d);
      sat_deck_command(d, SAT_DECK_STEMS_READY, 0, 0);
      {
        auto afterReset = run(d, 6, 128, 120, {{0, SAT_DECK_PLAY, 0, 0}});
        double worst = 0;
        int count = 0;
        for (double t : clickTimes(afterReset, 1.0)) {
          const double off = std::remainder(t, 0.5);
          if (std::fabs(off) > std::fabs(worst)) worst = off;
          ++count;
        }
        check(count >= 9 && std::fabs(worst) < 0.005, "after reset the song starts again in time, worst ms", worst * 1000);
      }
      sat_deck* one = makeDeck(song, mode, ENGINE, beats, seconds);
      auto a = run(one, 5, 128, 126, steps);
      sat_deck_destroy(one);
      {
        sat_deck* two = makeDeck(song, mode, ENGINE, beats, seconds);
        auto again = run(two, 5, 128, 126, steps);
        sat_deck_destroy(two);
        double diff = 0;
        for (size_t i = 0; i < a.size(); ++i) diff = std::fmax(diff, std::fabs(a[i] - again[i]));
        check(diff == 0, "the same moves on a new player give the same samples", diff);
      }
      for (int block : {1, 37, 480}) {
        sat_deck* fresh = makeDeck(song, mode, ENGINE, beats, seconds);
        auto b = run(fresh, 5, block, 126, steps);
        sat_deck_destroy(fresh);
        double dd = 0;
        for (size_t i = 0; i < a.size(); ++i) dd = std::fmax(dd, std::fabs(a[i] - b[i]));
        char what[96];
        std::snprintf(what, sizeof what, "blocks of %d give the same output as blocks of 128", block);
        check(dd == 0, what, dd);
      }
      sat_deck_destroy(d);
    }
    // 5. A stem out: how long after the press it starts, and how long it takes.
    {
      sat_deck* d = makeDeck(song, mode, ENGINE, beats, seconds);
      auto L = run(d, 8, 128, 120, {{0, SAT_DECK_PLAY, 0, 0}, {4.0, SAT_DECK_STEM, 0, 0}});
      const double full = toneLevel(L, 440, 3.5);
      double starts = -1, ends = -1;
      for (double t = 3.9; t < 5.0; t += 0.001) {
        const double level = toneLevel(L, 440, t - 0.010, 0.020) / full;
        if (starts < 0 && level < 0.9) starts = t;
        if (ends < 0 && level < 0.1) { ends = t; break; }
      }
      std::printf("note  vocals out at 4.000 s: 90%% at %.3f s, 10%% at %.3f s (wait %.0f ms, fall %.0f ms)\n",
                  starts, ends, (starts - 4.0) * 1000, (ends - starts) * 1000);
      check(ends > 0 && ends - starts > 0.012 && ends - starts < 0.045, "a stem glides out, not a cut: 90% to 10% in ms",
            (ends - starts) * 1000);
      check(toneLevel(L, 440, 6.0) / full < 0.01, "the stem is gone afterwards (under 1%)", toneLevel(L, 440, 6.0) / full);
      check(toneLevel(L, 660, 6.0) > 0.15, "the other stems play on", toneLevel(L, 660, 6.0));
      sat_deck_destroy(d);
    }
    // 6. A jump lands where it was sent, and does not click.
    {
      sat_deck* d = makeDeck(song, mode, ENGINE, beats, seconds);
      sat_deck_command(d, SAT_DECK_STEM, 0, 0);
      sat_deck_command(d, SAT_DECK_STEM, 2, 0);
      sat_deck_command(d, SAT_DECK_STEM, 3, 0);
      auto L = run(d, 8, 128, 120, {{0, SAT_DECK_PLAY, 0, 0}, {3.1, SAT_DECK_JUMP, 32.5, 0}});
      // After the jump at 3.1 s to beat 32.5, beat 33 is due 0.25 s later, then every 0.5 s.
      double worst = 0;
      int after = 0;
      for (double t : clickTimes(L, 3.2)) {
        const double off = std::remainder(t - 3.35, 0.5);
        if (std::fabs(off) > std::fabs(worst)) worst = off;
        ++after;
      }
      check(after >= 8 && std::fabs(worst) < 0.005, "after a jump every click is within 5 ms of its beat, worst ms", worst * 1000);
      sat_deck_destroy(d);
      // A tone only: the largest step between samples around the jump is no bigger than the tone's own.
      d = makeDeck(song, mode, ENGINE, beats, seconds);
      sat_deck_command(d, SAT_DECK_STEM, 1, 0);
      sat_deck_command(d, SAT_DECK_STEM, 2, 0);
      sat_deck_command(d, SAT_DECK_STEM, 3, 0);
      L = run(d, 6, 128, 120, {{0, SAT_DECK_PLAY, 0, 0}, {3.1, SAT_DECK_JUMP, 32.3, 0}});
      double step = 0, usual = 0;
      for (int i = (int)(2.0 * OUT_RATE); i < (int)(3.0 * OUT_RATE); ++i) usual = std::fmax(usual, std::fabs(L[(size_t)i] - L[(size_t)i - 1]));
      for (int i = (int)(3.05 * OUT_RATE); i < (int)(3.4 * OUT_RATE); ++i) step = std::fmax(step, std::fabs(L[(size_t)i] - L[(size_t)i - 1]));
      check(step < 1.6 * usual, "a jump does not click: largest step against the tone's own", step / usual);
      sat_deck_destroy(d);
    }
    // 7. A song whose beat wanders: the player follows the map, so the clicks come out even.
    {
      std::vector<double> wb, ws;
      const Song wobbly = makeSong(0.030, &wb, &ws);
      sat_deck* d = makeDeck(wobbly, mode, ENGINE, wb, ws);
      sat_deck_command(d, SAT_DECK_STEM, 0, 0);
      sat_deck_command(d, SAT_DECK_STEM, 2, 0);
      sat_deck_command(d, SAT_DECK_STEM, 3, 0);
      auto L = run(d, 30, 128, 120, {{0, SAT_DECK_PLAY, 0, 0}});
      std::vector<double> offs;
      for (double t : clickTimes(L, 1.0)) offs.push_back(std::fabs(std::remainder(t, 0.5)) * 1000);
      check(offs.size() >= 50, "a wandering song (30 ms either way): a click on every beat", (double)offs.size());
      check(percentile(offs, 0.5) < 5, "a wandering song: typical click within 5 ms of the straight beat, ms", percentile(offs, 0.5));
      std::printf("note  wandering song: typical %.2f ms, 95th %.2f ms, worst %.2f ms off the straight beat\n",
                  percentile(offs, 0.5), percentile(offs, 0.95), percentile(offs, 1.0));
      sat_deck_destroy(d);
    }
    // 8. The whole song first, then its stems.
    {
      sat_deck* d = makeDeck(song, mode, ENGINE, beats, seconds, false);
      for (int s = 0; s < 4; ++s) {
        float* to = sat_deck_source_alloc(d, s, 2, song.frames, SRC_RATE);
        std::memcpy(to, song.stem[s].data(), sizeof(float) * song.stem[s].size());
      }
      auto L = run(d, 8, 128, 120, {{0, SAT_DECK_PLAY, 0, 0}, {3.0, SAT_DECK_STEMS_READY, 0, 0}, {5.0, SAT_DECK_STEM, 3, 0}});
      const double before = toneLevel(L, 660, 2.0), during = toneLevel(L, 660, 4.0);
      double dip = 1;
      for (double t = 2.9; t < 3.4; t += 0.002) dip = std::fmin(dip, toneLevel(L, 660, t) / before);
      check(std::fabs(during / before - 1) < 0.02, "whole song then stems: the same level before and after", during / before);
      check(dip > 0.9, "whole song then stems: no dip at the change, lowest", dip);
      check(toneLevel(L, 660, 7.0) / before < 0.01, "after the change a stem can be taken out (under 1%)", toneLevel(L, 660, 7.0) / before);
      sat_deck_destroy(d);
    }
  }
  {
    sat_deck* d = makeDeck(song, SAT_DECK_SUM, SAT_DECK_FINER, beats, seconds);
    sat_deck* e = makeDeck(song, SAT_DECK_EACH, SAT_DECK_FINER, beats, seconds);
    const double sourceBytes = 5.0 * 2 * song.frames * sizeof(float);
    std::printf("\nnote  memory the player's own buffers ask for (the stretchers' own are not counted here): "
                "summed %.2f MB, each %.2f MB, of which the song itself %.1f MB\n",
                sat_deck_get(d, SAT_DECK_MEMORY) / 1048576, sat_deck_get(e, SAT_DECK_MEMORY) / 1048576, sourceBytes / 1048576);
    sat_deck_destroy(d);
    sat_deck_destroy(e);
  }
  std::printf("\nA stem out, from the press to the sound (generated song, vocals out at 4.000 s):\n");
  for (int mode = 0; mode < 2; ++mode)
    for (int engine = 0; engine < 3; ++engine) {
      sat_deck* d = makeDeck(song, mode, engine, beats, seconds);
      auto L = run(d, 6, 128, 120, {{0, SAT_DECK_PLAY, 0, 0}, {4.0, SAT_DECK_STEM, 0, 0}});
      const double full = toneLevel(L, 440, 3.5);
      double starts = -1, ends = -1;
      for (double t = 3.9; t < 5.0; t += 0.0005) {
        const double level = toneLevel(L, 440, t - 0.010, 0.020) / full;
        if (starts < 0 && level < 0.9) starts = t;
        if (ends < 0 && level < 0.1) { ends = t; break; }
      }
      std::printf("  %s, engine %d: starts to fall after %.1f ms, falls in %.1f ms\n", mode ? "each" : "summed", engine,
                  (starts - 4.0) * 1000, (ends - starts) * 1000);
      sat_deck_destroy(d);
    }
  costTable(song, beats, seconds);
  std::printf("\n%s: %d checks, %d failed\n", fails ? "FAIL" : "PASS", passes + fails, fails);
  return fails ? 1 : 0;
}
