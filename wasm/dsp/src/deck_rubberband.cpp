// Rubber Band 3.3.0 as one compilation unit, for the song player.
// The vendored library is not edited (vendor/PROVENANCE.md). This file is its own
// single/RubberBandSingle.cpp with three differences, both made here and not there:
//   - the built-in FFT on every platform, so the native build and the WebAssembly build run
//     the same code (its own file picks Apple's vDSP on a Mac);
//   - plain sine and cosine calls (LACK_SINCOS), for the same reason;
//   - without its C interface and its Java interface, which nothing here calls.
// Licence: GPL version 2 or later (vendor/rubberband/COPYING).
#define ALREADY_CONFIGURED 1
#define USE_BQRESAMPLER 1
#define NO_TIMING 1
#define NO_THREADING 1
#define NO_THREAD_CHECKS 1
#define USE_BUILTIN_FFT 1
#define LACK_SINCOS 1 // plain sinf and cosf everywhere, so both builds agree


// ── Memory ───────────────────────────────────────────────────────────────────
// Rubber Band asks the system for memory in two places that the song player reaches while
// it plays: BinClassifier::reset() frees and takes its buffers again on every reset, and
// BQResampler::state_for_ratio() builds a new filter when the pitch ratio changes. Measured
// 2026-12-26: 6 malloc or free calls per stretcher on every jump.
// The library is not edited. Instead every malloc and free in this unit goes to the pool
// below: freed blocks are kept by size and handed out again, so once the player has warmed
// the pool at prepare (deck_pool_stock, and one reset per stretcher) nothing reaches the
// system while playing. sat_deck_get(SAT_DECK_POOL_MISSES) counts the times it did.
// One thread at a time may use the pool: in the browser everything runs on the audio thread.
#include <algorithm>
#include <array>
#include <atomic>
#include <cassert>
#include <chrono>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <fstream>
#include <functional>
#include <iostream>
#include <list>
#include <map>
#include <memory>
#include <new>
#include <set>
#include <sstream>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>
#include <stdlib.h>
#include <string.h>

namespace deckpool {
constexpr int CLASSES = 20;          // 64 bytes ... 32 MB
constexpr size_t HEAD = 64;          // keeps every block aligned to 64 bytes
struct Block { Block* next; uint32_t cls; uint32_t magic; };
Block* freeList[CLASSES] = {};
long misses = 0;
inline int classOf(size_t n) {
  int c = 0;
  size_t size = 64;
  while (size < n && c < CLASSES - 1) { size <<= 1; ++c; }
  return size >= n ? c : -1;
}
inline void* take(size_t n) {
  const int c = classOf(n ? n : 1);
  if (c < 0) return nullptr;
  if (Block* b = freeList[c]) {
    freeList[c] = b->next;
    return (char*)b + HEAD;
  }
  ++misses;
  void* raw = nullptr;
  if (::posix_memalign(&raw, 64, HEAD + ((size_t)64 << c)) != 0 || !raw) return nullptr;
  Block* b = (Block*)raw;
  b->cls = (uint32_t)c;
  b->magic = 0x5a77dec0u;
  return (char*)raw + HEAD;
}
inline void give(void* p) {
  if (!p) return;
  Block* b = (Block*)((char*)p - HEAD);
  if (b->magic != 0x5a77dec0u) return;  // not ours: leave it rather than corrupt the heap
  b->next = freeList[b->cls];
  freeList[b->cls] = b;
}
}  // namespace deckpool

extern "C" long deck_pool_misses(void) { return deckpool::misses; }
// Puts `each` spare blocks of every size up to `upTo` bytes into the pool.
extern "C" void deck_pool_stock(int each, long upTo) {
  for (int c = 0; c < deckpool::CLASSES && ((long)64 << c) <= upTo; ++c) {
    void* held[64];
    const int n = each > 64 ? 64 : each;
    for (int i = 0; i < n; ++i) held[i] = deckpool::take((size_t)64 << c);
    for (int i = 0; i < n; ++i) deckpool::give(held[i]);
  }
}
static inline void* deck_pool_alloc(size_t n) { return deckpool::take(n); }
static inline void deck_pool_free(void* p) { deckpool::give(p); }
#define MALLOC_IS_ALIGNED 1
#define malloc deck_pool_alloc
#define free deck_pool_free

#include "../vendor/rubberband/src/faster/AudioCurveCalculator.cpp"
#include "../vendor/rubberband/src/faster/CompoundAudioCurve.cpp"
#include "../vendor/rubberband/src/faster/HighFrequencyAudioCurve.cpp"
#include "../vendor/rubberband/src/faster/SilentAudioCurve.cpp"
#include "../vendor/rubberband/src/faster/PercussiveAudioCurve.cpp"
#include "../vendor/rubberband/src/common/Log.cpp"
#include "../vendor/rubberband/src/common/Profiler.cpp"
#include "../vendor/rubberband/src/common/FFT.cpp"
#include "../vendor/rubberband/src/common/Resampler.cpp"
#include "../vendor/rubberband/src/common/BQResampler.cpp"
#include "../vendor/rubberband/src/common/Allocators.cpp"
#include "../vendor/rubberband/src/common/StretchCalculator.cpp"
#include "../vendor/rubberband/src/common/sysutils.cpp"
#include "../vendor/rubberband/src/common/mathmisc.cpp"
#include "../vendor/rubberband/src/common/Thread.cpp"
#include "../vendor/rubberband/src/faster/StretcherChannelData.cpp"
#include "../vendor/rubberband/src/faster/R2Stretcher.cpp"
#include "../vendor/rubberband/src/faster/StretcherProcess.cpp"
#include "../vendor/rubberband/src/finer/R3Stretcher.cpp"
#include "../vendor/rubberband/src/RubberBandStretcher.cpp"

#undef malloc
#undef free
