// Two independent songs rendered through the native deck. The driver supplies
// PCM16 WAV files, per-song downbeats (in seconds) and tempi from the studio.
// No song audio or rendered output is written to disk.
#include <algorithm>
#include <cmath>
#include <complex>
#include <cstdint>
#include <fstream>
#include <iostream>
#include <stdexcept>
#include <vector>

#include "../src/deck_api.h"
using Samples = std::vector<float>;
constexpr int SR = 44100, N = 2048, Hop = 512;
constexpr double Pi = 3.141592653589793;
struct Song {
  std::string root;
  double bpm, start;
};
static uint32_t readLE(std::ifstream& f, int n) {
  uint32_t v = 0;
  for (int i = 0; i < n; i++) {
    int c = f.get();
    if (c == EOF) throw std::runtime_error("short WAV");
    v |= uint32_t(c) << (8 * i);
  }
  return v;
}
static Samples wave(const std::string& name) {
  std::ifstream f(name, std::ios::binary);
  if (!f || readLE(f, 4) != 0x46464952)
    throw std::runtime_error("Missing RIFF file: " + name);
  f.seekg(8);
  if (readLE(f, 4) != 0x45564157) throw std::runtime_error("Not WAVE");
  bool ok = false;
  while (f) {
    auto tag = readLE(f, 4), size = readLE(f, 4);
    auto end = f.tellg() + std::streamoff(size + (size & 1));
    if (tag == 0x20746d66 && size >= 16) {
      ok = readLE(f, 2) == 1 && readLE(f, 2) == 2 && readLE(f, 4) == SR;
      f.seekg(6, std::ios::cur);
      ok = ok && readLE(f, 2) == 16;
    } else if (tag == 0x61746164 && ok) {
      int frames = std::min<int>(size / 4, 150 * SR);
      std::vector<int16_t> pcm(2 * frames);
      if (!f.read(reinterpret_cast<char*>(pcm.data()), 4 * frames)) break;
      Samples x(2 * frames);
      for (int i = 0; i < frames; ++i)
        for (int c = 0; c < 2; ++c)
          x[c * frames + i] = pcm[2 * i + c] / 32768.f;
      return x;
    }
    f.seekg(end);
  }
  throw std::runtime_error("Expected stereo PCM16 at 44.1 kHz: " + name);
}
static Samples flux(const Samples& x) {
  using Z = std::complex<double>;
  std::vector<Z> a(N);
  std::vector<double> prev(N / 2), window(N);
  for (int i = 0; i < N; i++) window[i] = .5 - .5 * std::cos(2 * Pi * i / N);
  Samples y;
  for (size_t at = 0; at + N <= x.size(); at += Hop) {
    for (int i = 0; i < N; ++i) a[i] = x[at + i] * window[i];
    for (int i = 1, j = 0; i < N; i++) {
      int k = N / 2;
      for (; j & k; k /= 2) j ^= k;
      j ^= k;
      if (i < j) std::swap(a[i], a[j]);
    }
    for (int len = 2; len <= N; len *= 2) {
      Z step = std::polar(1., -2 * Pi / len);
      for (int base = 0; base < N; base += len) {
        Z z(1);
        for (int j = base; j < base + len / 2; j++, z *= step) {
          Z u = a[j], v = a[j + len / 2] * z;
          a[j] = u + v;
          a[j + len / 2] = u - v;
        }
      }
    }
    double sum = 0;
    for (int j = 0; j < N / 2; j++) {
      double m = std::log1p(100 * std::abs(a[j]));
      sum += std::max(0., m - prev[j]);
      prev[j] = m;
    }
    y.push_back(sum);
  }
  return y;
}
static double correlation(const Samples& a, const Samples& b, double speed) {
  double x = 0, y = 0, xy = 0, xx = 0, yy = 0, n = 0;
  for (size_t i = 1; i < b.size() && std::lround(i * speed) < long(a.size());
       i++) {
    double u = a[std::lround(i * speed)], v = b[i];
    x += u;
    y += v;
    xx += u * u;
    yy += v * v;
    xy += u * v;
    n++;
  }
  return (n * xy - x * y) / std::sqrt((n * xx - x * x) * (n * yy - y * y));
}
static Samples render(const Song& s, double tempo, bool each, bool drumsOnly) {
  sat_deck* d = sat_deck_create();
  if (!sat_deck_prepare(d, SR, 128, each ? SAT_DECK_EACH : SAT_DECK_SUM,
                        each ? SAT_DECK_FINER_SHORT : SAT_DECK_FINER))
    throw std::runtime_error("prepare");
  const char* roles[] = {"vocals", "drums", "bass", "other"};
  for (int j = 0; j < 4; j++) {
    auto src = wave(s.root + "/" + roles[j] + ".wav");
    int n = src.size() / 2;
    if (n < SR * (s.start + 60 * tempo / s.bpm))
      throw std::runtime_error("Not enough audio for 60 seconds");
    float* p = sat_deck_source_alloc(d, j, 2, n, SR);
    if (!p) throw std::runtime_error("allocation");
    std::copy(src.begin(), src.end(), p);
  }
  double beats[] = {0, 1}, seconds[] = {s.start, s.start + 60 / s.bpm};
  sat_deck_map_set(d, beats, seconds, 2, s.bpm);
  sat_deck_command(d, SAT_DECK_STEMS_READY, 0, 0);
  if (drumsOnly)
    for (int k : {0, 2, 3}) sat_deck_command(d, SAT_DECK_STEM, k, 0);
  sat_deck_command(d, SAT_DECK_PLAY, -tempo * 0.25 / 60, 0);
  int delay = SR / 4;
  Samples mono(60 * SR);
  float l[128], r[128];
  for (int at = -delay; at < int(mono.size()); at += 128) {
    sat_deck_process(d, l, r, 128, tempo);
    for (int j = 0; j < 128; ++j)
      if (at + j >= 0 && at + j < int(mono.size()))
        mono[at + j] = (l[j] + r[j]) * .5f;
  }
  sat_deck_destroy(d);
  return flux(mono);
}
static int peak(const Samples& f, int at, int radius) {
  int best = at;
  for (int i = at - radius; i <= at + radius; ++i)
    if (f[i] > f[best]) best = i;
  return best;
}
int main(int argc, char** argv) try {
  if (argc != 7)
    throw std::runtime_error(
        "deck_songs dir1 bpm1 downbeat1 dir2 bpm2 downbeat2");
  Song a{argv[1], std::stod(argv[2]), std::stod(argv[3])},
      b{argv[4], std::stod(argv[5]), std::stod(argv[6])};
  for (auto& s : {a, b})
    if (!(s.bpm >= 40 && s.bpm <= 240 && s.start >= 0 && s.start < 30))
      throw std::runtime_error("Check tempo / downbeat");
  for (bool each : {false, true}) {
    std::cout << (each ? "R3-short-each" : "R3-summed") << " ";
    auto f = render(a, a.bpm, each, true), g = render(b, a.bpm, each, true);
    Samples gaps;
    for (double t = 1; t * 60 / a.bpm < 59.8; t++) {
      int i = std::lround(t * 60 / a.bpm * SR / Hop) - 2;
      int j = peak(f, i, 6), k = peak(g, i, 6);
      if (f[j] > 0 && g[k] > 0)
        gaps.push_back(1000. * std::abs(j - k) * Hop / SR);
    }
    if (gaps.empty()) throw std::runtime_error("No drum attacks");
    std::sort(gaps.begin(), gaps.end());
    std::cout << "median drum gap (ms) " << gaps[gaps.size() / 2] << " windows "
              << gaps.size();
    for (auto& s : {a, b}) {
      auto src = wave(s.root + "/mixture.wav");
      int n = src.size() / 2, offset = std::lround(s.start * SR);
      Samples mono(n - offset);
      for (int i = offset; i < n; i++)
        mono[i - offset] = (src[i] + src[i + n]) * .5f;
      std::cout << " flux correlation "
                << correlation(flux(mono), render(s, a.bpm, each, false),
                               a.bpm / s.bpm);
    }
    std::cout << std::endl;
  }
  return 0;
} catch (const std::exception& e) {
  std::cerr << e.what() << std::endl;
  return 2;
}
