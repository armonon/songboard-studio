// The song player of live mixing. See deck_api.h.
//
// How it works, in the order sound flows:
//   sources   the four stems (and the whole song until they exist), all the same length
//   a line    one read position in the file, feeding one stretcher (the stems summed first)
//             or four (one for each stem). A song has two lines: the one heard and a spare.
//   a move    Play or a jump warms the spare up at the new place, then the two lines cross
//             over in 10 ms. So a move never clicks and never costs more than its share of a
//             block; the new place is heard START_DELAY frames after the move, already
//             moved on by that much, so it lands where it was sent.
//   the map   while the song follows, its song beat advances at the shared tempo; the speed
//             of the line is the slope of the beat map there, corrected a little (at most
//             2%) towards where the map says the sound should be.
//
// Everything is decided on a grid of SAT_DECK_QUANTUM output frames, so the output does not
// depend on how process is called.
#include "deck_api.h"

#include <cmath>
#include <cstdlib>
#include <cstring>
#include <new>

#include "../vendor/rubberband/rubberband/RubberBandStretcher.h"

extern "C" long deck_pool_misses(void);
extern "C" void deck_pool_stock(int each, long upTo);

namespace {

using RubberBand::RubberBandStretcher;

constexpr int Q = SAT_DECK_QUANTUM;
constexpr int STEMS = SAT_DECK_STEMS;
constexpr int SOURCES = STEMS + 1;
constexpr int FEED_MAX = 1024;   // most source frames given to a stretcher at once
constexpr int WARM_MAX = 4;      // a spare warms up at most this many times faster than it plays
constexpr double STEM_GLIDE = 0.030;
constexpr double MOVE_GLIDE = 0.020;
constexpr double CROSS = 0.010;
constexpr int COMMANDS = 64;
constexpr int SPREAD = 128;      // see pump

struct Source {
  float* data = nullptr;  // channel after channel
  int channels = 0;
  int frames = 0;
  bool there = false;
};

// A value that glides in a straight line to its target.
struct Glide {
  float now = 1, target = 1, step = 0;
  void jump(float v) { now = target = v; step = 0; }
  void to(float v, double frames) {
    target = v;
    step = frames > 1 ? (float)((v - now) / frames) : (v - now);
  }
  float next() {
    if (now != target) {
      now += step;
      if ((step > 0 && now > target) || (step < 0 && now < target) || step == 0) now = target;
    }
    return now;
  }
};

struct Line {
  RubberBandStretcher* rb[STEMS] = {};
  int count = 0;            // stretchers: 1 or STEMS
  long long cursor[STEMS] = {};  // next file frame to feed, for each stretcher
  double heard = 0;         // file frame now coming out
  int warm = 0;             // output frames still to throw away
  double speedSet = -1, pitchSet = -1;
  Glide feedGain[SOURCES];  // sum: what each source adds to the feed. each: stems ready or not
  bool live = false;        // has sound to give
};

}  // namespace

struct sat_deck {
  double sr = 48000;
  int maxBlock = 128;
  int mode = SAT_DECK_SUM;
  int engine = SAT_DECK_FINER;
  int spread = 0;            // output frames each further stretcher is kept ahead by (see pump)
  int warmSpeed = WARM_MAX;  // 4 for one stretcher, 2 for four: the peak cost of a move
  bool prepared = false;
  long long memory = 0;

  Source src[SOURCES];
  double srcRate = 48000;
  int srcFrames = 0;

  double* mapBeat = nullptr;
  double* mapSec = nullptr;
  int mapCount = 0;
  double bpm = 120;

  Line lines[2];
  int cur = 0;
  bool crossing = false;
  int crossLeft = 0, crossTotal = 1;
  int spareWait = -1;       // quanta until the spare is heard; -1 = no move under way

  bool playing = false;
  bool follow = true;
  bool stemsReady = false;
  bool stemIn[STEMS] = {true, true, true, true};
  double songBeat = 0;
  double semitones = 0;
  double speed = 1;
  double offMap = 0;
  Glide gain;               // level and blend
  Glide stemOut[STEMS];     // each: a stem's level after its stretcher
  Glide lineGain[2];        // the cross between the two lines

  struct Command { int type; double a, b; } queue[COMMANDS];
  int queued = 0;

  // One quantum of output waiting to be handed over.
  float fifoL[Q], fifoR[Q];
  int fifoAt = Q;

  // Work room, sized at prepare.
  float* feed[STEMS][2] = {};
  float* out[STEMS][2] = {};
  float* mixL = nullptr;
  float* mixR = nullptr;
};

namespace {

template <typename T>
T* room(sat_deck* d, size_t n) {
  d->memory += (long long)(n * sizeof(T));
  return (T*)std::calloc(n, sizeof(T));
}

double mapSeconds(const sat_deck* d, double beat) {
  const double beatSec = 60.0 / d->bpm;
  if (d->mapCount < 2) return beat * beatSec;
  const double* b = d->mapBeat;
  const double* s = d->mapSec;
  const int n = d->mapCount;
  if (beat <= b[0]) return s[0] + (beat - b[0]) * beatSec;
  if (beat >= b[n - 1]) return s[n - 1] + (beat - b[n - 1]) * beatSec;
  int lo = 0, hi = n - 1;
  while (hi - lo > 1) {
    const int mid = (lo + hi) >> 1;
    if (b[mid] <= beat) lo = mid; else hi = mid;
  }
  return s[lo] + (beat - b[lo]) / (b[hi] - b[lo]) * (s[hi] - s[lo]);
}

double mapBeatAt(const sat_deck* d, double seconds) {
  const double beatSec = 60.0 / d->bpm;
  if (d->mapCount < 2) return seconds / beatSec;
  const double* b = d->mapBeat;
  const double* s = d->mapSec;
  const int n = d->mapCount;
  if (seconds <= s[0]) return b[0] + (seconds - s[0]) / beatSec;
  if (seconds >= s[n - 1]) return b[n - 1] + (seconds - s[n - 1]) / beatSec;
  int lo = 0, hi = n - 1;
  while (hi - lo > 1) {
    const int mid = (lo + hi) >> 1;
    if (s[mid] <= seconds) lo = mid; else hi = mid;
  }
  return b[lo] + (seconds - s[lo]) / (s[hi] - s[lo]) * (b[hi] - b[lo]);
}

// File seconds per beat at this beat: the slope of the map.
double mapSlope(const sat_deck* d, double beat) {
  return (mapSeconds(d, beat + 0.01) - mapSeconds(d, beat)) / 0.01;
}

float feedTarget(const sat_deck* d, int source) {
  if (source == SAT_DECK_WHOLE) return d->stemsReady ? 0.f : 1.f;
  if (!d->stemsReady) return 0.f;
  if (d->mode == SAT_DECK_EACH) return 1.f;  // in and out happen after the stretcher
  return d->stemIn[source] ? 1.f : 0.f;
}

void setFeedTargets(sat_deck* d, Line& line, bool atOnce) {
  const double frames = STEM_GLIDE * d->srcRate;
  for (int s = 0; s < SOURCES; ++s) {
    const float t = feedTarget(d, s);
    if (atOnce) line.feedGain[s].jump(t);
    else if (line.feedGain[s].target != t) line.feedGain[s].to(t, frames);
  }
}

// Puts `n` file frames from stretcher v's cursor into its feed buffer and moves the cursor.
// Summed: stretcher 0 is fed every source. Each: stretcher v is fed stem v, and stretcher 0
// the whole song as well, until the stems are ready.
void fillFeed(sat_deck* d, Line& line, int v, int n) {
  float* fl = d->feed[v][0];
  float* fr = d->feed[v][1];
  std::memset(fl, 0, sizeof(float) * (size_t)n);
  std::memset(fr, 0, sizeof(float) * (size_t)n);
  const bool each = d->mode == SAT_DECK_EACH;
  for (int s = 0; s < SOURCES; ++s) {
    if (each && s != v && !(s == SAT_DECK_WHOLE && v == 0)) continue;
    Glide& glide = line.feedGain[s];
    const Source& source = d->src[s];
    const bool silent = !source.there || (glide.now == 0.f && glide.target == 0.f);
    for (int i = 0; i < n; ++i) {
      const float g = glide.next();
      if (silent) continue;
      const long long at = line.cursor[v] + i;
      if (at < 0 || at >= d->srcFrames || g == 0.f) continue;
      const float l = source.data[at];
      const float r = source.channels > 1 ? source.data[(size_t)source.frames + (size_t)at] : l;
      fl[i] += g * l;
      fr[i] += g * r;
    }
  }
  line.cursor[v] += n;
}

void setSpeed(Line& line, double timeRatio, double pitchScale) {
  if (std::fabs(timeRatio - line.speedSet) > 1e-7 * timeRatio) {
    for (int v = 0; v < line.count; ++v) line.rb[v]->setTimeRatio(timeRatio);
    line.speedSet = timeRatio;
  }
  if (std::fabs(pitchScale - line.pitchSet) > 1e-9) {
    for (int v = 0; v < line.count; ++v) line.rb[v]->setPitchScale(pitchScale);
    line.pitchSet = pitchScale;
  }
}

// Makes sure `n` output frames are waiting in every stretcher of the line.
// The cheaper engines work in bursts: nothing for a few blocks, then a whole step at once.
// With four stretchers fed together the four bursts fall in the same block. So each further
// stretcher is kept `spread` output frames further ahead, which moves its bursts to other
// blocks. What is heard does not change: every stretcher still gives the same stream.
void pump(sat_deck* d, Line& line, int n) {
  for (int v = 0; v < line.count; ++v) {
    const int want = n + v * d->spread;
    for (int guard = 0; guard < 256 && line.rb[v]->available() < want; ++guard) {
      int need = (int)line.rb[v]->getSamplesRequired();
      if (need <= 0) need = Q;
      if (need > FEED_MAX) need = FEED_MAX;
      fillFeed(d, line, v, need);
      const float* in[2] = {d->feed[v][0], d->feed[v][1]};
      line.rb[v]->process(in, (size_t)need, false);
    }
  }
}

// Takes n frames out of every stretcher of the line into d->out. Returns false if short.
bool take(sat_deck* d, Line& line, int n) {
  pump(d, line, n);
  bool whole = true;
  for (int v = 0; v < line.count; ++v) {
    float* o[2] = {d->out[v][0], d->out[v][1]};
    const size_t got = line.rb[v]->retrieve(o, (size_t)n);
    if ((int)got < n) {
      whole = false;
      for (int c = 0; c < 2; ++c)
        std::memset(o[c] + got, 0, sizeof(float) * (size_t)(n - (int)got));
    }
  }
  return whole;
}

double pitchScale(const sat_deck* d) {
  return d->srcRate / d->sr * std::pow(2.0, d->semitones / 12.0);
}

// Readies a line for a new start at this speed and pitch (its delay depends on both).
void readyLine(Line& line, double timeRatio, double pitch) {
  for (int v = 0; v < line.count; ++v) line.rb[v]->reset();
  line.speedSet = line.pitchSet = -1;
  setSpeed(line, timeRatio, pitch);
}

int startDelayQuanta(const Line& line, int warmSpeed) {
  const int delay = (int)line.rb[0]->getStartDelay();
  return (delay + warmSpeed * Q - 1) / (warmSpeed * Q) + 1;
}

// Starts a readied line at a place in the file. It must be warmed before it is heard.
// The stretcher asks for some sound before the start: it is given the sound that really
// comes before that place (silence before the song begins), so the start is not an edge.
void startLine(sat_deck* d, Line& line, double fileFrame) {
  const int pad = (int)line.rb[0]->getPreferredStartPad();
  line.warm = (int)line.rb[0]->getStartDelay();
  const long long landing = (long long)std::floor(fileFrame + 0.5);
  for (int v = 0; v < STEMS; ++v) line.cursor[v] = landing - pad;
  line.heard = (double)landing;
  line.live = true;
  setFeedTargets(d, line, true);
}


// A move: the spare line is started where the song will be when it is heard.
void beginMove(sat_deck* d, double toBeat, double sharedBpm) {
  Line& spare = d->lines[1 - d->cur];
  // If a move is already crossing, finish it at once: the spare becomes the line heard.
  if (d->crossing) {
    d->crossing = false;
    d->lines[d->cur].live = false;
    d->cur = 1 - d->cur;
    d->lineGain[d->cur].jump(1);
    d->lineGain[1 - d->cur].jump(0);
  }
  Line& fresh = d->lines[1 - d->cur];
  (void)spare;
  const double natural = d->srcRate / d->sr;
  double fileSpeed = d->follow ? mapSlope(d, toBeat) * sharedBpm / 60.0 * natural : natural;
  if (fileSpeed < 0.25 * natural) fileSpeed = 0.25 * natural;
  if (fileSpeed > 4 * natural) fileSpeed = 4 * natural;
  readyLine(fresh, 1.0 / fileSpeed, pitchScale(d));
  const int wait = startDelayQuanta(fresh, d->warmSpeed);
  const double beatsPerQuantum = d->follow ? sharedBpm / 60.0 * Q / d->sr : 0;
  double landing;
  if (d->follow) {
    landing = mapSeconds(d, toBeat + wait * beatsPerQuantum) * d->srcRate;
  } else {
    landing = mapSeconds(d, toBeat) * d->srcRate + wait * (double)Q * d->srcRate / d->sr;
  }
  startLine(d, fresh, landing);
  d->songBeat = toBeat;
  d->spareWait = wait;
}

void apply(sat_deck* d, const sat_deck::Command& c, double sharedBpm) {
  switch (c.type) {
    case SAT_DECK_PLAY:
      d->playing = true;
      beginMove(d, c.a, sharedBpm);
      break;
    case SAT_DECK_STOP:
      if (d->playing) {
        d->playing = false;
        d->spareWait = -1;
        d->lines[1 - d->cur].live = d->crossing;
        // The line heard fades over the cross time, then is dropped.
        d->lineGain[d->cur].to(0, CROSS * d->sr);
        d->lineGain[1 - d->cur].to(0, CROSS * d->sr);
      }
      break;
    case SAT_DECK_JUMP:
      if (d->playing) beginMove(d, c.a, sharedBpm);
      else d->songBeat = c.a;
      break;
    case SAT_DECK_FOLLOW:
      d->follow = c.a != 0;
      break;
    case SAT_DECK_KEY:
      d->semitones = c.a < -24 ? -24 : c.a > 24 ? 24 : c.a;
      break;
    case SAT_DECK_STEM: {
      const int s = (int)c.a;
      if (s < 0 || s >= STEMS) break;
      d->stemIn[s] = c.b != 0;
      d->stemOut[s].to(d->stemIn[s] ? 1.f : 0.f, STEM_GLIDE * d->sr);
      for (Line& line : d->lines) setFeedTargets(d, line, false);
      break;
    }
    case SAT_DECK_STEMS_READY:
      d->stemsReady = true;
      for (Line& line : d->lines) setFeedTargets(d, line, false);
      break;
    case 99:  // for measuring only: the spread between stretchers, before Play
      d->spread = (int)c.a;
      break;
    case SAT_DECK_GAIN:
      d->gain.to((float)(c.a < 0 ? 0 : c.a > 4 ? 4 : c.a), MOVE_GLIDE * d->sr);
      break;
    default:
      break;
  }
}

// Adds one line's next quantum into the mix, through its cross gain.
void renderLine(sat_deck* d, int index, double timeRatio, double pitch) {
  Line& line = d->lines[index];
  setSpeed(line, timeRatio, pitch);
  take(d, line, Q);
  line.heard += Q / timeRatio;
  Glide& cross = d->lineGain[index];
  const bool each = d->mode == SAT_DECK_EACH;
  for (int i = 0; i < Q; ++i) {
    float l = 0, r = 0;
    if (each) {
      for (int v = 0; v < STEMS; ++v) {
        // The stem levels glide once per output frame, whichever line is heard.
        const float g = index == d->cur ? d->stemOut[v].next() : d->stemOut[v].now;
        l += g * d->out[v][0][i];
        r += g * d->out[v][1][i];
      }
    } else {
      l = d->out[0][0][i];
      r = d->out[0][1][i];
    }
    const float g = cross.next();
    d->mixL[i] += g * l;
    d->mixR[i] += g * r;
  }
}

void quantum(sat_deck* d, double sharedBpm) {
  for (int i = 0; i < d->queued; ++i) apply(d, d->queue[i], sharedBpm);
  d->queued = 0;
  std::memset(d->mixL, 0, sizeof(float) * Q);
  std::memset(d->mixR, 0, sizeof(float) * Q);

  Line& heard = d->lines[d->cur];
  Line& spare = d->lines[1 - d->cur];
  const double pitch = pitchScale(d);
  const double natural = d->srcRate / d->sr;  // file frames per output frame at the song's own speed

  // Where the song is, and how fast the file should run.
  double fileSpeed = natural;
  double target = 0;
  if (d->playing) {
    if (d->follow) {
      fileSpeed = mapSlope(d, d->songBeat) * sharedBpm / 60.0 * natural;
      target = mapSeconds(d, d->songBeat) * d->srcRate;
      d->songBeat += sharedBpm / 60.0 * Q / d->sr;
    } else {
      target = mapSeconds(d, d->songBeat) * d->srcRate;
      d->songBeat = mapBeatAt(d, (target + Q * natural) / d->srcRate);
    }
  }
  if (fileSpeed < 0.25 * natural) fileSpeed = 0.25 * natural;
  if (fileSpeed > 4 * natural) fileSpeed = 4 * natural;

  // The spare warms up, then crosses in.
  if (d->spareWait >= 0 && spare.live) {
    setSpeed(spare, 1.0 / fileSpeed, pitch);
    if (spare.warm > 0) {
      int n = d->warmSpeed * Q;
      if (n > spare.warm) n = spare.warm;
      take(d, spare, n);
      spare.warm -= n;
    }
    if (d->spareWait == 0) {
      d->crossTotal = (int)(CROSS * d->sr);
      d->lineGain[1 - d->cur].jump(0);
      d->lineGain[1 - d->cur].to(1, d->crossTotal);
      d->lineGain[d->cur].to(0, d->crossTotal);
      d->crossing = true;
      d->crossLeft = d->crossTotal;
      d->cur = 1 - d->cur;
      d->spareWait = -1;
    } else {
      d->spareWait -= 1;
    }
  }

  Line& now = d->lines[d->cur];
  Line& old = d->lines[1 - d->cur];
  (void)heard;
  if (now.live && d->spareWait < 0 && now.warm == 0) {
    // Keep the line heard on the map: at most 2% faster or slower.
    double speed = fileSpeed;
    if (d->playing) {
      const double late = target - now.heard;  // + : the sound is behind the map
      d->offMap = late / d->srcRate;
      double nudge = late / (0.5 * d->srcRate);
      if (nudge > 0.02) nudge = 0.02;
      if (nudge < -0.02) nudge = -0.02;
      speed *= 1 + nudge;
    }
    d->speed = speed / natural;
    renderLine(d, d->cur, 1.0 / speed, pitch);
  } else if (now.live && now.warm == 0) {
    // The old sound plays on at its own speed while the spare warms up.
    renderLine(d, d->cur, 1.0 / fileSpeed, pitch);
  }
  if (d->crossing && old.live) {
    renderLine(d, 1 - d->cur, 1.0 / fileSpeed, pitch);
    d->crossLeft -= Q;
    if (d->crossLeft <= 0) {
      d->crossing = false;
      old.live = false;
    }
  }
  if (!d->playing && d->lineGain[d->cur].now == 0 && d->lineGain[1 - d->cur].now == 0) {
    d->lines[0].live = d->lines[1].live = false;
    d->crossing = false;
  }

  for (int i = 0; i < Q; ++i) {
    const float g = d->gain.next();
    d->fifoL[i] = g * d->mixL[i];
    d->fifoR[i] = g * d->mixR[i];
  }
  d->fifoAt = 0;
}

void clearState(sat_deck* d) {
  d->cur = 0;
  d->crossing = false;
  d->spareWait = -1;
  d->playing = false;
  d->follow = true;
  d->stemsReady = false;
  d->songBeat = 0;
  d->semitones = 0;
  d->speed = 1;
  d->offMap = 0;
  d->queued = 0;
  d->fifoAt = Q;
  d->gain.jump(1);
  for (int s = 0; s < STEMS; ++s) {
    d->stemIn[s] = true;
    d->stemOut[s].jump(1);
  }
  for (int l = 0; l < 2; ++l) {
    Line& line = d->lines[l];
    d->lineGain[l].jump(l == 0 ? 1.f : 0.f);
    line.live = false;
    line.warm = 0;
    for (int v = 0; v < STEMS; ++v) line.cursor[v] = 0;
    line.heard = 0;
    line.speedSet = line.pitchSet = -1;
    for (int v = 0; v < line.count; ++v)
      if (line.rb[v]) {
        line.rb[v]->reset();
        line.rb[v]->setTimeRatio(1.0);
        line.rb[v]->setPitchScale(1.0);
      }
    for (int s = 0; s < SOURCES; ++s) line.feedGain[s].jump(s == SAT_DECK_WHOLE ? 1.f : 0.f);
  }
}

}  // namespace

extern "C" {

int sat_deck_abi_version(void) { return SAT_DECK_ABI; }

sat_deck* sat_deck_create(void) { return new (std::nothrow) sat_deck(); }

int sat_deck_prepare(sat_deck* d, double sampleRate, int maxBlock, int mode, int engine) {
  if (!d || d->prepared || sampleRate < 8000 || maxBlock < 1) return 0;
  d->sr = sampleRate;
  d->maxBlock = maxBlock;
  d->mode = mode == SAT_DECK_EACH ? SAT_DECK_EACH : SAT_DECK_SUM;
  d->engine = engine == SAT_DECK_FASTER || engine == SAT_DECK_FINER_SHORT ? engine : SAT_DECK_FINER;
  d->warmSpeed = d->mode == SAT_DECK_EACH ? 2 : WARM_MAX;
  d->spread = d->mode == SAT_DECK_EACH && d->engine != SAT_DECK_FINER ? SPREAD : 0;
  const int count = d->mode == SAT_DECK_EACH ? STEMS : 1;
  const int options = RubberBandStretcher::OptionProcessRealTime |
                      (d->engine == SAT_DECK_FASTER ? RubberBandStretcher::OptionEngineFaster
                                                    : RubberBandStretcher::OptionEngineFiner) |
                      (d->engine == SAT_DECK_FINER_SHORT ? RubberBandStretcher::OptionWindowShort : 0) |
                      RubberBandStretcher::OptionPitchHighConsistency |
                      RubberBandStretcher::OptionChannelsTogether;
  for (Line& line : d->lines) {
    line.count = count;
    for (int v = 0; v < count; ++v) {
      line.rb[v] = new (std::nothrow) RubberBandStretcher((size_t)sampleRate, 2, options, 1.0, 1.0);
      if (!line.rb[v]) return 0;
      line.rb[v]->setMaxProcessSize(FEED_MAX);
    }
  }
  const size_t outRoom = (size_t)(WARM_MAX * Q);
  for (int v = 0; v < STEMS; ++v)
    for (int c = 0; c < 2; ++c) {
      d->feed[v][c] = room<float>(d, FEED_MAX);
      d->out[v][c] = room<float>(d, outRoom);
      if (!d->feed[v][c] || !d->out[v][c]) return 0;
    }
  d->mixL = room<float>(d, Q);
  d->mixR = room<float>(d, Q);
  if (!d->mixL || !d->mixR) return 0;
  // Warm the stretchers' memory pool: every reset and every change of key takes and gives
  // back blocks, and after this they are all there to be handed out again.
  for (Line& line : d->lines)
    for (int v = 0; v < count; ++v)
      for (double st = -12; st <= 12; st += 1) {
        line.rb[v]->reset();
        line.rb[v]->setPitchScale(std::pow(2.0, st / 12.0));
        const float* in[2] = {d->feed[0][0], d->feed[0][1]};
        line.rb[v]->process(in, FEED_MAX, false);
        float* o[2] = {d->out[0][0], d->out[0][1]};
        while (line.rb[v]->available() > 0)
          line.rb[v]->retrieve(o, (size_t)(WARM_MAX * Q));
      }
  deck_pool_stock(8, 1 << 17);
  d->prepared = true;
  clearState(d);
  return 1;
}

float* sat_deck_source_alloc(sat_deck* d, int which, int channels, int frames, double sourceRate) {
  if (!d || which < 0 || which >= SOURCES || channels < 1 || channels > 2 || frames < 1) return nullptr;
  Source& s = d->src[which];
  std::free(s.data);
  s.data = (float*)std::calloc((size_t)channels * (size_t)frames, sizeof(float));
  if (!s.data) { s.there = false; return nullptr; }
  s.channels = channels;
  s.frames = frames;
  s.there = true;
  d->srcRate = sourceRate;
  d->srcFrames = frames;
  d->memory += (long long)channels * frames * (long long)sizeof(float);
  return s.data;
}

int sat_deck_map_set(sat_deck* d, const double* beats, const double* seconds, int count, double bpm) {
  if (!d || !(bpm >= 20 && bpm <= 400)) return 0;
  std::free(d->mapBeat);
  std::free(d->mapSec);
  d->mapBeat = d->mapSec = nullptr;
  d->mapCount = 0;
  d->bpm = bpm;
  if (count < 2 || !beats || !seconds) return 1;
  for (int i = 1; i < count; ++i)
    if (!(beats[i] > beats[i - 1] && seconds[i] > seconds[i - 1])) return 0;
  d->mapBeat = (double*)std::malloc(sizeof(double) * (size_t)count);
  d->mapSec = (double*)std::malloc(sizeof(double) * (size_t)count);
  if (!d->mapBeat || !d->mapSec) return 0;
  std::memcpy(d->mapBeat, beats, sizeof(double) * (size_t)count);
  std::memcpy(d->mapSec, seconds, sizeof(double) * (size_t)count);
  d->mapCount = count;
  return 1;
}

void sat_deck_command(sat_deck* d, int command, double a, double b) {
  if (!d || d->queued >= COMMANDS) return;
  d->queue[d->queued++] = {command, a, b};
}

void sat_deck_process(sat_deck* d, float* left, float* right, int frames, double sharedBpm) {
  if (!d || !d->prepared) {
    if (left) std::memset(left, 0, sizeof(float) * (size_t)frames);
    if (right) std::memset(right, 0, sizeof(float) * (size_t)frames);
    return;
  }
  if (!(sharedBpm >= 20)) sharedBpm = 20;
  if (sharedBpm > 400) sharedBpm = 400;
  int done = 0;
  while (done < frames) {
    if (d->fifoAt >= Q) quantum(d, sharedBpm);
    int n = Q - d->fifoAt;
    if (n > frames - done) n = frames - done;
    std::memcpy(left + done, d->fifoL + d->fifoAt, sizeof(float) * (size_t)n);
    std::memcpy(right + done, d->fifoR + d->fifoAt, sizeof(float) * (size_t)n);
    d->fifoAt += n;
    done += n;
  }
}

double sat_deck_get(sat_deck* d, int reading) {
  if (!d || !d->prepared) return 0;
  switch (reading) {
    case SAT_DECK_SONG_BEAT: return d->songBeat;
    case SAT_DECK_SECONDS: return d->lines[d->cur].heard / d->srcRate;
    case SAT_DECK_PLAYING: return d->playing ? 1 : 0;
    case SAT_DECK_SPEED: return d->speed;
    case SAT_DECK_START_DELAY: return (double)startDelayQuanta(d->lines[0], d->warmSpeed) * Q;
    case SAT_DECK_MEMORY: return (double)d->memory;
    case SAT_DECK_OFF_MAP: return d->offMap;
    case SAT_DECK_POOL_MISSES: return (double)deck_pool_misses();
    default: return 0;
  }
}

int sat_deck_latency(sat_deck*) { return 0; }

void sat_deck_reset(sat_deck* d) {
  if (d && d->prepared) clearState(d);
}

void sat_deck_destroy(sat_deck* d) {
  if (!d) return;
  for (Line& line : d->lines)
    for (RubberBandStretcher* rb : line.rb) delete rb;
  for (Source& s : d->src) std::free(s.data);
  for (int v = 0; v < STEMS; ++v)
    for (int c = 0; c < 2; ++c) { std::free(d->feed[v][c]); std::free(d->out[v][c]); }
  std::free(d->mixL);
  std::free(d->mixR);
  std::free(d->mapBeat);
  std::free(d->mapSec);
  delete d;
}

float* sat_deck_buffer_create(int frames) {
  return frames > 0 ? (float*)std::calloc((size_t)frames, sizeof(float)) : nullptr;
}
void sat_deck_buffer_destroy(float* p) { std::free(p); }

}  // extern "C"
