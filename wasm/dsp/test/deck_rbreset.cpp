// Rubber Band alone: does reset() give back a new stretcher? Run by hand:
//   clang++ -std=c++17 -O2 -ffp-contract=off test/deck_rbreset.cpp build/native/deck_rubberband.o -o build/native/deck_rbreset
// Measured 2026-12-26: the faster engine (R2) does, to the sample; the finer one (R3) does not.
#include <cmath>
#include <cstdio>
#include <vector>
#include "../vendor/rubberband/rubberband/RubberBandStretcher.h"
using RubberBand::RubberBandStretcher;
static std::vector<float> take(RubberBandStretcher& rb, int seed, int frames, double tr, double ps) {
  rb.setTimeRatio(tr); rb.setPitchScale(ps);
  std::vector<float> in(512), outL, o(4096), o2(4096);
  unsigned s = (unsigned)seed; double ph = 0;
  for (int done = 0; done < frames; done += 512) {
    for (auto& v : in) { s = s * 1664525u + 1013904223u; ph += 0.05; v = 0.3f * (float)std::sin(ph) + 0.1f * ((s >> 8) / 8388608.f - 1.f); }
    const float* ip[2] = {in.data(), in.data()};
    rb.process(ip, 512, false);
    int a;
    while ((a = rb.available()) > 0) { float* op[2] = {o.data(), o2.data()}; size_t g = rb.retrieve(op, (size_t)std::min(a, 4096)); outL.insert(outL.end(), o.begin(), o.begin() + (long)g); }
  }
  return outL;
}
int main() {
  for (int engine = 0; engine < 2; ++engine)
    for (double ps : {1.0, 0.91875}) {
      const int opt = RubberBandStretcher::OptionProcessRealTime | (engine ? RubberBandStretcher::OptionEngineFaster : RubberBandStretcher::OptionEngineFiner) |
                      RubberBandStretcher::OptionPitchHighConsistency | RubberBandStretcher::OptionChannelsTogether;
      RubberBandStretcher fresh(48000, 2, opt), used(48000, 2, opt);
      auto want = take(fresh, 7, 48000, 1.05, ps);
      take(used, 99, 60000, 0.9, ps * 1.1);
      used.reset();
      auto got = take(used, 7, 48000, 1.05, ps);
      double worst = 0; size_t n = std::min(want.size(), got.size());
      for (size_t i = 0; i < n; ++i) worst = std::fmax(worst, std::fabs(want[i] - got[i]));
      std::printf("%s pitch %.5f: fresh %zu frames, after reset %zu frames, largest difference %g\n", engine ? "R2" : "R3", ps, want.size(), got.size(), worst);
      RubberBandStretcher twice(48000, 2, opt);
      take(twice, 7, 48000, 1.05, ps); twice.reset();
      auto again = take(twice, 7, 48000, 1.05, ps);
      worst = 0; n = std::min(want.size(), again.size());
      for (size_t i = 0; i < n; ++i) worst = std::fmax(worst, std::fabs(want[i] - again[i]));
      std::printf("   same take twice with reset between: %zu frames, largest difference %g\n", again.size(), worst);
    }
}
