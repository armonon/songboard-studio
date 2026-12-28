// The Sattari engine: one mixer for the web DAW (phase 1). Design: docs/web-daw/PHASE1.md.
// Plain C++17. Everything is allocated in create; process allocates nothing, takes no lock and
// cannot fail. The tuner and the drum kit are used only through sattari_dsp.h.
#include "sattari_engine.h"
#include "fx_api.h"

#include <cstdlib>
#include "inst_api.h"
#include "sattari_dsp.h"

#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <new>

namespace
{
constexpr int kTracks = SAT_ENGINE_MAX_TRACKS;
constexpr int kReturns = SAT_ENGINE_RETURNS;
constexpr int kChains = kTracks + kReturns;
constexpr int kSlots = SAT_ENGINE_SLOTS;
constexpr double kSwapSeconds = 0.020, kWarmSeconds = 0.040;   // one effect of the rack for another
constexpr int kSlotFades = 32;
constexpr int kComp = SAT_ENGINE_MAX_COMP;
constexpr int kEcho = SAT_ENGINE_ECHO_FRAMES;
constexpr int kLook = SAT_ENGINE_LIMITER_LATENCY;
constexpr int kQueue = SAT_ENGINE_QUEUE;
constexpr double kPi = 3.14159265358979323846;

inline double roundSample (double x) noexcept { return std::floor (x + 0.5); }
inline float dbToGain (double db) noexcept { return db <= -120.0 ? 0.0f : (float) std::pow (10.0, db / 20.0); }
// A smoothed gain has arrived when it is within 0.003% of its target (a step of -90 dB of the
// signal). Float rounding stops a one-pole short of the target, so it is moved the last bit.
inline bool arrived (float value, float target) noexcept
{
    return std::fabs (target - value) <= 3e-5f * (std::fabs (target) + 1e-3f);
}
inline float tiny (float x) noexcept { return std::fabs (x) < 1e-20f ? 0.0f : x; }
inline double tiny (double x) noexcept { return std::fabs (x) < 1e-30 ? 0.0 : x; }

// One biquad channel, direct form I in double precision, as browsers run theirs.
struct Biquad
{
    double x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    float run (float x, double b0, double b1, double b2, double a1, double a2) noexcept
    {
        const double y = tiny (b0 * (double) x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2);
        x2 = x1; x1 = (double) x; y2 = y1; y1 = y;
        return (float) y;
    }
};

struct Command
{
    double frame = 0;
    int32_t type = 0, a = 0, b = 0, c = 0;
    double x = 0, y = 0, z = 0;
};

// One producer, one consumer. The producer owns `tail`, the consumer owns `head`.
struct Queue
{
    Command items[kQueue];
    std::atomic<uint32_t> head { 0 }, tail { 0 };
    std::atomic<uint32_t> refused { 0 };

    bool push (const Command& c) noexcept
    {
        const uint32_t t = tail.load (std::memory_order_relaxed);
        if (t - head.load (std::memory_order_acquire) >= (uint32_t) kQueue)
        {
            refused.fetch_add (1, std::memory_order_relaxed);
            return false;
        }
        items[t % kQueue] = c;
        tail.store (t + 1, std::memory_order_release);
        return true;
    }
    const Command* peek() const noexcept
    {
        const uint32_t h = head.load (std::memory_order_relaxed);
        return h == tail.load (std::memory_order_acquire) ? nullptr : &items[h % kQueue];
    }
    void pop() noexcept { head.store (head.load (std::memory_order_relaxed) + 1, std::memory_order_release); }
};

struct TempoMap
{
    int count = 1;
    double beat[SAT_ENGINE_MAX_TEMPO_POINTS] = { 0.0 };
    double bpm[SAT_ENGINE_MAX_TEMPO_POINTS] = { 120.0 };
    double sample[SAT_ENGINE_MAX_TEMPO_POINTS] = { 0.0 };
    double sr = 48000.0;

    double samplesPerBeat (int i) const noexcept { return sr * 60.0 / bpm[i]; }
    void finish() noexcept
    {
        if (count < 1) { count = 1; beat[0] = 0; bpm[0] = 120.0; }
        beat[0] = 0.0;
        sample[0] = 0.0;
        for (int i = 1; i < count; ++i)
            sample[i] = sample[i - 1] + (beat[i] - beat[i - 1]) * samplesPerBeat (i - 1);
    }
    int segmentOfBeat (double b) const noexcept
    {
        int i = 0;
        while (i + 1 < count && beat[i + 1] <= b) ++i;
        return i;
    }
    int segmentOfSample (double s) const noexcept
    {
        int i = 0;
        while (i + 1 < count && sample[i + 1] <= s) ++i;
        return i;
    }
    double toSample (double b) const noexcept
    {
        const int i = segmentOfBeat (b);
        return sample[i] + (b - beat[i]) * samplesPerBeat (i);
    }
    double toBeat (double s) const noexcept
    {
        const int i = segmentOfSample (s);
        return beat[i] + (s - sample[i]) / samplesPerBeat (i);
    }
};

// The time signature, which may change along the song. A change in the middle of a bar starts
// a new bar there.
struct SigMap
{
    static constexpr int kPoints = SAT_ENGINE_MAX_TEMPO_POINTS;
    int count = 1;
    double beat[kPoints] = { 0.0 };
    int num[kPoints] = { 4 }, den[kPoints] = { 4 };

    void set (int beats, int note, bool append, double at) noexcept
    {
        if (! append) { count = 1; beat[0] = 0; }
        else
        {
            if (! std::isfinite (at) || at <= beat[count - 1] || count >= kPoints) return;
            beat[count++] = at;
        }
        num[count - 1] = std::clamp (beats, 1, 64);
        den[count - 1] = std::clamp (note, 1, 64);
    }
    int segment (double b) const noexcept
    {
        int i = 0;
        while (i + 1 < count && beat[i + 1] <= b + 1e-9) ++i;
        return i;
    }
    double unit (int i) const noexcept { return 4.0 / den[i]; }        // one click, in quarter notes
    double length (int i) const noexcept { return num[i] * unit (i); }
    // The bar (from 1) that holds `b`, and the quarter note it began on.
    void barAt (double b, double& bar, double& start) const noexcept
    {
        const int to = segment (b);
        bar = 1.0;
        for (int i = 0; i < to; ++i) bar += std::ceil ((beat[i + 1] - beat[i]) / length (i) - 1e-9);
        const double k = std::max (0.0, std::floor ((b - beat[to]) / length (to) + 1e-9));
        bar += k;
        start = beat[to] + k * length (to);
    }
    double clickAtOrAfter (double b, bool& first) const noexcept
    {
        const int i = segment (b);
        const double k = std::max (0.0, std::ceil ((b - beat[i]) / unit (i) - 1e-9));
        const double at = beat[i] + k * unit (i);
        if (i + 1 < count && at >= beat[i + 1] - 1e-9) { first = true; return beat[i + 1]; }
        first = std::fmod (k, (double) num[i]) == 0.0;
        return at;
    }
};

constexpr int kChunk = SAT_ENGINE_CHUNK;
constexpr int kEnvelopes = SAT_ENGINE_MAX_ENVELOPES;
constexpr int kGhosts = SAT_ENGINE_GHOSTS;

struct Chunk
{
    float* data = nullptr;      // 2 x kChunk (a mono source uses the first half)
    bool ready = false;
};

struct Source
{
    float* data = nullptr;      // a whole source: planar, filled from the front
    Chunk** table = nullptr;    // a chunked source: one entry per kChunk frames
    int chunks = 0;
    int channels = 0;
    int64_t frames = 0, valid = 0;
};

struct Envelope
{
    double* points = nullptr;   // x0 y0 x1 y1 ...
    int count = 0;
};

// Reads an envelope at rising positions.
struct Reader
{
    const double* p = nullptr;
    int count = 0, i = 0;       // i: the last point at or before the position
    void start (const Envelope& e, double x) noexcept
    {
        p = e.points;
        count = p != nullptr ? e.count : 0;
        int lo = 0, hi = count - 1;
        while (lo < hi)
        {
            const int mid = (lo + hi + 1) / 2;
            if (p[2 * mid] <= x) lo = mid; else hi = mid - 1;
        }
        i = lo;
    }
    bool on() const noexcept { return count > 0; }
    double at (double x) noexcept
    {
        while (i + 1 < count && p[2 * (i + 1)] <= x) ++i;
        const double x0 = p[2 * i], y0 = p[2 * i + 1];
        if (x <= x0 || i + 1 >= count) return y0;
        return y0 + (p[2 * i + 3] - y0) * (x - x0) / (p[2 * i + 2] - x0);
    }
};

struct Clip
{
    bool on = false;
    int track = 0, source = 0;
    double startBeat = 0;
    int64_t start = 0, length = 0;
    double offset = 0;          // first source frame
    double rate = 1.0;          // source frames per output frame
    float gain = 1.0f, gainNow = 1.0f;
    bool panned = false;
    float pan = 0.0f, panNow = 0.0f;
    int env[SAT_CLIP_LANES] = { -1, -1, -1, -1, -1 };
    int fadeLeft = 0;           // edit crossfade still to run, frames
    Biquad low[2];              // the low-pass
    int64_t next = -1;          // where the low-pass expects to carry on
};

struct Ghost
{
    Clip clip;
    int left = 0;
};

// A curve attached to a track. `old` is faded out when it is replaced while playing.
struct Lane
{
    int env = -1, old = -1, fade = 0;
};

struct InsertLane
{
    int chain = -1, slot = 0, param = 0, env = -1;
};
constexpr int kInsertLanes = 128;

// The stereo panner of the Web Audio specification, which the studio's old engine used.
inline void webPan (float pan, bool stereo, float& l, float& r) noexcept
{
    if (stereo)
    {
        const double x = (double) (pan <= 0.0f ? pan + 1.0f : pan) * (kPi / 2.0);
        const float gl = (float) std::cos (x), gr = (float) std::sin (x);
        if (pan <= 0.0f) { l = l + r * gl; r = r * gr; }
        else { r = r + l * gr; l = l * gl; }
    }
    else
    {
        const double x = ((double) pan + 1.0) * (kPi / 4.0);
        const float in = l;
        l = in * (float) std::cos (x);
        r = in * (float) std::sin (x);
    }
}

struct Slot
{
    int type = SAT_FX_NONE;
    float gain = 1.0f;                                   // gain
    int eqKind = 0;                                      // EQ band
    double eqFreq = 1000.0, eqGainDb = 0.0, eqQ = 0.707;
    double b0 = 1, b1 = 0, b2 = 0, a1 = 0, a2 = 0;
    Biquad state[2];
    int loopExtra = 0;                                   // echo: added to the feedback path only
    int line = -1, linePos = 0, lineDelay = 0;           // echo and test latency: a pool buffer
    float feedback = 0.3f, mix = 0.3f, dry = 1.0f;
    int tuner = -1;                                      // tuner: a pool index
    int rack = -1;                                       // an effect of the rack: its handle
    float shapeTo[3] = { 1.0f, 1.0f, 1.0f };             // shaper: drive, output, mix ...
    float shape[3] = { -1.0f, -1.0f, -1.0f };            // ... and where they are now (-1: not yet)
};

// A slot just changed: what it was, still sounding while it fades out.
struct SlotFade
{
    int chain = -1, slot = 0, left = 0;
    int length = 1;                                      // of the crossfade; `left` may start above it
    Slot old;
};

struct Chain
{
    Slot slots[kSlots];
    float* comp[2] = {};
    int compPos = 0, compDelay = 0, latency = 0;
    int compWas = 0, compFade = 0;                       // a change of delay being crossfaded
    float balance = 0.0f;
    float sendNow[2] = {};                               // the send levels as they are, smoothed
    float gain = 1.0f, pan = 0.0f, send[2] = {};
    bool mute = false, solo = false;
    float gl = 1.0f, gr = 1.0f;                          // smoothed
    float peak = 0.0f, ms = 0.0f;
    Lane lanes[SAT_TRACK_LANES];
};

struct Limiter
{
    float dl[kLook] = {}, dr[kLook] = {};
    float need[kLook + 1], low[kLook];
    int pos = 0, npos = 0, quiet = kLook + 2;
    double sum = (double) kLook;
    float env = 1.0f;
    Limiter() { std::fill (std::begin (need), std::end (need), 1.0f); std::fill (std::begin (low), std::end (low), 1.0f); }
};
} // namespace

constexpr int kClicks = 8, kMarks = 512;

// The metronome and the take. All positions here are engine frames.
struct Recording
{
    int track = -1, channels = 1, monitor = 0;
    float through = 0.0f, direct = 0.0f;     // monitoring levels as they are, smoothed
    bool click = false;
    float clickGain = 0.5f;
    struct Click { int64_t due = -1; bool first = false; } pending[kClicks];
    int voiceLeft = 0, voiceLength = 1;
    double voicePhase = 0.0, voiceStep = 0.0;

    int state = 0;                           // SAT_M_REC_STATE
    int64_t startSample = 0, endSample = -1; // transport
    int64_t offset = 0, open = -1, close = -1;
    int64_t countLeft = 0, countTotal = 0;
    double countBeats = 0.0;

    float* ring[2] = {};
    int capacity = 0;
    int64_t written = 0, read = 0;           // frames of the present take
    double lost = 0.0, takes = 0.0;
    double marks[kMarks] = {};
    int markCount = 0;
    float inputPeak = 0.0f;
};

struct sat_engine
{
    double sr = 48000.0;
    int maxBlock = 128, tracks = 1, tunerPool = 0, echoPool = 0;
    double bytes = 0;

    Queue queue;
    TempoMap map, staged;
    bool staging = false;
    SigMap sigs;
    int64_t priming = 0;        // samples of pre-roll still to run, unheard, before playing
    int primeBlocks = 4;
    int rackTypes[SAT_ENGINE_MAX_RACKS] = {};

    int64_t frame = 0;          // engine frames rendered
    int64_t pos = 0;            // transport position, samples
    bool playing = false, loopOn = false;
    double loopStartBeat = 0, loopEndBeat = 0;
    int64_t loopStart = 0, loopEnd = 0;

    Source sources[SAT_ENGINE_MAX_SOURCES];
    Clip clips[SAT_ENGINE_MAX_CLIPS];
    int clipTop = 0;            // one past the highest clip in use

    Envelope envelopes[kEnvelopes];
    Ghost ghosts[kGhosts];
    InsertLane insertLanes[kInsertLanes];
    Chunk** freeChunks = nullptr;
    int freeCount = 0, chunkCount = 0, chunkRoom = 0;
    double budget = 160.0 * 1024 * 1024;
    int editFade = 384;
    bool snap = false;          // the next block takes mix settings without a glide

    Chain chains[kChains];
    float* trackBuf = nullptr;  // tracks x 2 x maxBlock
    float* work = nullptr;      // dryL dryR ret0L ret0R ret1L ret1R mono outL outR, each maxBlock
    float* dryComp[2] = {};
    int dryPos = 0, dryDelay = 0, dryWas = 0, dryFade = 0;
    Chain master;               // inserts on the sum, before the master gain
    sat_rack* racks[SAT_ENGINE_MAX_RACKS] = {};
#ifdef SAT_RACK_WITH_MODEL
    sat_model* rackModels[SAT_ENGINE_MAX_RACKS] = {};    // the model each effect 22 holds now
#endif
    SlotFade slotFades[kSlotFades];
    float* fadeBuf = nullptr;   // left, right, each maxBlock
    double blockBeat = 0.0;
    Recording rec;
    const float* inL = nullptr;              // this block's input, or null
    const float* inR = nullptr;

    sat_tuner** tuners = nullptr;
    bool* tunerUsed = nullptr;
    float** lines = nullptr;    // echoPool x (2 x kEcho)
    bool* lineUsed = nullptr;
    sat_drums* drums = nullptr;
    int drumTrack = -1;
    sat_inst* insts[SAT_ENGINE_INSTRUMENTS] = {};
    int instTrack[SAT_ENGINE_INSTRUMENTS] = { -1, -1, -1, -1 };
    float* instBuf = nullptr;   // left, right, each maxBlock
    float drumSwing = 0;

    float masterGain = 1.0f, masterSmooth = 1.0f, ceiling = 0.8912509f;
    bool limiterOn = true;
    Limiter limiter;
    float peakL = 0, peakR = 0, masterMs = 0, limiterLow = 1.0f;
    float smooth = 0.004f, meterFall = 0.9999f, meterMean = 0.0001f, release = 0.0002f;

    int latency = kLook;
    double droppedBlocks = 0, droppedFrames = 0, late = 0, applied = 0, wraps = 0, refusedFx = 0, clamped = 0;
    double mirror[SAT_M_SIZE] = {};

    template <typename T> T* make (size_t n) noexcept
    {
        T* p = new (std::nothrow) T[n]();
        if (p != nullptr) bytes += (double) (n * sizeof (T));
        return p;
    }

    float* track (int t, int ch) noexcept { return trackBuf + ((size_t) t * 2 + (size_t) ch) * (size_t) maxBlock; }
    float* buf (int i) noexcept { return work + (size_t) i * (size_t) maxBlock; }

    // ------------------------------------------------------------------ pools and latency

    Chain* chainAt (int a) noexcept
    {
        if ((a >= 0 && a < tracks) || (a >= kTracks && a < kChains)) return &chains[a];
        return a == SAT_ENGINE_MASTER_CHAIN ? &master : nullptr;
    }

    void endSlotFade (SlotFade& f) noexcept
    {
        releaseSlot (f.old);
        f = SlotFade();
    }

    void endPoolFades() noexcept
    {
        for (SlotFade& f : slotFades)
            if (f.chain >= 0 && (f.old.line >= 0 || f.old.tuner >= 0)) endSlotFade (f);
    }

    void releaseSlot (Slot& s) noexcept
    {
        if (s.line >= 0) lineUsed[s.line] = false;
        if (s.tuner >= 0) tunerUsed[s.tuner] = false;
        s = Slot();
    }

    int takeLine() noexcept
    {
        for (int i = 0; i < echoPool; ++i)
            if (! lineUsed[i])
            {
                lineUsed[i] = true;
                std::memset (lines[i], 0, sizeof (float) * 2 * (size_t) kEcho);
                return i;
            }
        return -1;
    }

    void setInsert (int index, Chain& ch, int slot, int type, int handle) noexcept
    {
        Slot& s = ch.slots[slot];
        const bool hasRack = type == SAT_FX_RACK && handle >= 0 && handle < SAT_ENGINE_MAX_RACKS && racks[handle] != nullptr;
        if (hasRack && s.type == SAT_FX_RACK && s.rack == handle) return;
        // Once the engine has run, the old effect fades out as the new one fades in, whether or
        // not the transport moves: an input listened to, or a tail, is sounding then too.
        SlotFade* fade = nullptr;
        bool fading = false;
        for (SlotFade& f : slotFades)
        {
            if (f.chain == index && f.slot == slot) { fading = true; break; }
            if (fade == nullptr && f.chain < 0) fade = &f;
        }
        if (frame > 0 && ! fading && fade != nullptr && (s.type != SAT_FX_NONE || type != SAT_FX_NONE))
        {
            // An effect of the rack starts with nothing in it (a gate shut, a compressor not yet
            // holding, empty filters), so it runs unheard for a moment and then crosses over.
            const bool rackSwap = s.type == SAT_FX_RACK || type == SAT_FX_RACK;
            const int length = rackSwap ? std::max (1, (int) std::lround (kSwapSeconds * sr)) : editFade;
            const int warm = type == SAT_FX_RACK ? (int) std::lround (kWarmSeconds * sr) : 0;
            *fade = { index, slot, length + warm, length, s };
            s = Slot();
        }
        else releaseSlot (s);
        if (type == SAT_FX_RACK)
        {
            if (! hasRack) { ++refusedFx; return; }
            s.rack = handle;
        }
        else if (type == SAT_FX_ECHO || type == SAT_FX_LATENCY)
        {
            s.line = takeLine();
            if (s.line < 0) { endPoolFades(); s.line = takeLine(); }
            if (s.line < 0) { ++refusedFx; return; }
            s.lineDelay = type == SAT_FX_ECHO ? (int) std::lround (0.25 * sr) : 0;
        }
        else if (type == SAT_FX_TUNER)
        {
            for (int attempt = 0; attempt < 2 && s.tuner < 0; ++attempt)
            {
                for (int i = 0; i < tunerPool && s.tuner < 0; ++i)
                    if (! tunerUsed[i]) { tunerUsed[i] = true; s.tuner = i; }
                if (s.tuner < 0) endPoolFades();
            }
            if (s.tuner < 0) { ++refusedFx; return; }
            sat_tuner* t = tuners[s.tuner];
            sat_tuner_set_param (t, SAT_TUNER_KEY, 0);
            sat_tuner_set_param (t, SAT_TUNER_SCALE, 0);
            sat_tuner_set_param (t, SAT_TUNER_DELAY, 0);
            sat_tuner_set_param (t, SAT_TUNER_FEEL, 0);
            sat_tuner_set_param (t, SAT_TUNER_BYPASS, 0);
            sat_tuner_reset (t);
        }
        else if (type != SAT_FX_GAIN && type != SAT_FX_EQ && type != SAT_FX_SHAPE)
            return;
        s.type = type;
        if (type == SAT_FX_EQ) setBiquad (s);
    }

    void setBiquad (Slot& s) const noexcept
    {
        const double f = std::clamp (s.eqFreq, 10.0, 0.45 * sr), q = std::clamp (s.eqQ, 0.1, 20.0);
        const double w = 2.0 * kPi * f / sr, cs = std::cos (w), sn = std::sin (w), alpha = sn / (2.0 * q);
        const double A = std::pow (10.0, std::clamp (s.eqGainDb, -36.0, 36.0) / 40.0), rA = std::sqrt (A);
        double b0 = 1, b1 = 0, b2 = 0, a0 = 1, a1 = 0, a2 = 0;
        switch (s.eqKind)
        {
            case 1:
                b0 = A * ((A + 1) - (A - 1) * cs + 2 * rA * alpha); b1 = 2 * A * ((A - 1) - (A + 1) * cs);
                b2 = A * ((A + 1) - (A - 1) * cs - 2 * rA * alpha);
                a0 = (A + 1) + (A - 1) * cs + 2 * rA * alpha; a1 = -2 * ((A - 1) + (A + 1) * cs);
                a2 = (A + 1) + (A - 1) * cs - 2 * rA * alpha;
                break;
            case 2:
                b0 = A * ((A + 1) + (A - 1) * cs + 2 * rA * alpha); b1 = -2 * A * ((A - 1) + (A + 1) * cs);
                b2 = A * ((A + 1) + (A - 1) * cs - 2 * rA * alpha);
                a0 = (A + 1) - (A - 1) * cs + 2 * rA * alpha; a1 = 2 * ((A - 1) - (A + 1) * cs);
                a2 = (A + 1) - (A - 1) * cs - 2 * rA * alpha;
                break;
            case 3:
                b0 = (1 + cs) / 2; b1 = -(1 + cs); b2 = (1 + cs) / 2; a0 = 1 + alpha; a1 = -2 * cs; a2 = 1 - alpha;
                break;
            case 4:
                b0 = (1 - cs) / 2; b1 = 1 - cs; b2 = (1 - cs) / 2; a0 = 1 + alpha; a1 = -2 * cs; a2 = 1 - alpha;
                break;
            default:
                b0 = 1 + alpha * A; b1 = -2 * cs; b2 = 1 - alpha * A; a0 = 1 + alpha / A; a1 = -2 * cs; a2 = 1 - alpha / A;
                break;
        }
        s.b0 = b0 / a0; s.b1 = b1 / a0; s.b2 = b2 / a0;
        s.a1 = a1 / a0; s.a2 = a2 / a0;
    }

    void setInsertParam (Slot& s, int id, double v) noexcept
    {
        switch (s.type)
        {
            case SAT_FX_GAIN: if (id == 0) s.gain = dbToGain (std::clamp (v, -120.0, 36.0)); break;
            case SAT_FX_EQ:
                if (id == 0) s.eqKind = std::clamp ((int) std::lround (v), 0, 4);
                else if (id == 1) s.eqFreq = v;
                else if (id == 2) s.eqGainDb = v;
                else if (id == 3) s.eqQ = v;
                setBiquad (s);
                break;
            case SAT_FX_ECHO:
                if (id == 0) s.lineDelay = std::clamp ((int) std::lround (v), 1, kEcho - 1);
                else if (id == 1) s.feedback = (float) std::clamp (v, 0.0, 0.95);
                else if (id == 2) s.mix = (float) std::clamp (v, 0.0, 1.0);
                else if (id == 3) s.dry = (float) std::clamp (v, 0.0, 1.0);
                else if (id == 4) s.loopExtra = std::clamp ((int) std::lround (v), 0, 1024);
                break;
            case SAT_FX_LATENCY: if (id == 0) s.lineDelay = std::clamp ((int) std::lround (v), 0, kEcho - 1); break;
            case SAT_FX_TUNER: sat_tuner_set_param (tuners[s.tuner], id, v); break;
            case SAT_FX_SHAPE:
                if (id >= 0 && id < 3) s.shapeTo[id] = (float) std::clamp (v, 0.0, id == 2 ? 1.0 : 16.0);
                break;
            case SAT_FX_RACK:
                if (id == SAT_FX_PARAM_BYPASS) sat_rack_set_bypass (racks[s.rack], v >= 0.5);
                else sat_rack_set_param (racks[s.rack], id, v);
                break;
            default: break;
        }
    }

    int slotLatency (const Slot& s) const noexcept
    {
        if (s.type == SAT_FX_LATENCY) return s.lineDelay;
        if (s.type == SAT_FX_TUNER) return sat_tuner_latency (tuners[s.tuner]);
        if (s.type == SAT_FX_RACK) return sat_rack_latency (racks[s.rack]);
        return 0;
    }

    // While playing, a change of delay crossfades from the old read point to the new one; the
    // line holds the chain's past either way.
    void changeDelay (float* const* lines2, int& delay, int& was, int& fadeLeft, int to) noexcept
    {
        if (to == delay) return;
        if (frame > 0)              // something may be sounding, moving transport or not
        {
            // Changed again before a block was heard (one effect of several swapped): what
            // is being faded from stays what was last heard.
            if (fadeLeft != editFade) was = delay;
            fadeLeft = editFade;
        }
        else
        {
            fadeLeft = 0;
            std::memset (lines2[0], 0, sizeof (float) * (size_t) kComp);
            std::memset (lines2[1], 0, sizeof (float) * (size_t) kComp);
        }
        delay = to;
    }

    void setComp (Chain& ch, int delay) noexcept
    {
        if (delay > kComp - 1) { delay = kComp - 1; ++clamped; }
        changeDelay (ch.comp, ch.compDelay, ch.compWas, ch.compFade, delay);
    }

    // Every path through the mixer is made as long as the longest one.
    void alignPaths() noexcept
    {
        clamped = 0;
        int longest = 0, longestReturn = 0;
        master.latency = 0;
        for (const Slot& s : master.slots) master.latency += slotLatency (s);
        for (int c = 0; c < kChains; ++c)
        {
            Chain& ch = chains[c];
            ch.latency = 0;
            if (c >= tracks && c < kTracks) continue;
            for (const Slot& s : ch.slots) ch.latency += slotLatency (s);
            for (int i = 0; i < SAT_ENGINE_INSTRUMENTS; ++i)
                if (instTrack[i] == c) ch.latency += sat_inst_latency (insts[i]);
            if (c < kTracks) longest = std::max (longest, ch.latency);
            else longestReturn = std::max (longestReturn, ch.latency);
        }
        for (int t = 0; t < tracks; ++t) setComp (chains[t], longest - chains[t].latency);
        for (int r = 0; r < kReturns; ++r) setComp (chains[kTracks + r], longestReturn - chains[kTracks + r].latency);
        changeDelay (dryComp, dryDelay, dryWas, dryFade, std::min (longestReturn, kComp - 1));
        latency = longest + longestReturn + master.latency + kLook;
    }

    // ------------------------------------------------------------------ commands

    void placeClip (Clip& c) const noexcept { c.start = (int64_t) roundSample (map.toSample (c.startBeat)); }

    void placeLoop() noexcept
    {
        loopStart = (int64_t) roundSample (map.toSample (loopStartBeat));
        loopEnd = (int64_t) roundSample (map.toSample (loopEndBeat));
        if (loopEnd <= loopStart || loopStart < 0) loopOn = false;
    }

    // ------------------------------------------------------------------ pre-roll

    // Starting in the middle of a song: the effects first run over what came before, unheard
    // and faster than it plays, so that their tails are there from the first sample.
    void startPreroll (double samples, int blocks) noexcept
    {
        const int64_t want = (int64_t) std::min (samples, (double) pos);
        if (want <= 0) return;
        priming = want;
        primeBlocks = blocks <= 0 ? 4 : std::min (blocks, 32);
        pos -= want;
    }

    void endPreroll() noexcept
    {
        pos += priming;
        priming = 0;
    }

    // Whether chain c (kChains: the master) carries the input being listened to through its
    // effects: that track, the returns it sends to, and the master.
    bool listenedThrough (int c) const noexcept
    {
        const int t = rec.monitor == 1 ? rec.track : -1;
        if (t < 0) return false;
        if (c == t || c == kChains) return true;
        return c >= kTracks && (chains[t].send[c - kTracks] > 0.0f || chains[t].sendNow[c - kTracks] > 0.0f);
    }

    // Forgets what is left from the playing before. What an input being listened to is
    // ringing through is left alone: Play does not cut it.
    void clearTails() noexcept
    {
        endFades();
        for (int h = 0; h < SAT_ENGINE_MAX_RACKS; ++h)
        {
            if (racks[h] == nullptr) continue;
            bool heard = false;
            for (int c = 0; c <= kChains && ! heard; ++c)
            {
                if (! listenedThrough (c)) continue;
                for (const Slot& s : (c < kChains ? chains[c] : master).slots)
                    heard = heard || (s.type == SAT_FX_RACK && s.rack == h && rackTypes[h] != SAT_RACK_LOUDNESS);
            }
            if (! heard) sat_rack_reset (racks[h]);
        }
        for (int c = 0; c <= kChains; ++c)
        {
            if (listenedThrough (c)) continue;
            Chain& ch = c < kChains ? chains[c] : master;
            for (Slot& s : ch.slots)
            {
                s.state[0] = Biquad();
                s.state[1] = Biquad();
                if (s.line >= 0) std::memset (lines[s.line], 0, sizeof (float) * 2 * (size_t) kEcho);
            }
        }
    }

    void prime() noexcept
    {
        const int n = (int) std::min<int64_t> (priming, maxBlock);
        inL = inR = nullptr;
        render (buf (7), buf (8), n);
        pos += n;
        priming -= n;
        if (priming > 0) return;
        // The loudness meter is for what is heard.
        for (const Slot& s : master.slots)
            if (s.type == SAT_FX_RACK && s.rack >= 0 && rackTypes[s.rack] == SAT_RACK_LOUDNESS) sat_rack_reset (racks[s.rack]);
    }

    void apply (const Command& c) noexcept
    {
        ++applied;
        switch (c.type)
        {
            case SAT_CMD_PLAY:
                if (rec.state == 1) break;
                if (! playing)
                {
                    playing = true;
                    snap = true;
                    // Every playing starts with effects as new ones are, as an export does: a
                    // reverb's tail and slow movement would otherwise carry on from before.
                    clearTails();
                    if (std::isfinite (c.x) && c.x >= 1) startPreroll (c.x, c.a);
                    sat_drums_locate (drums);
                }
                break;
            case SAT_CMD_STOP: endPreroll(); playing = false; endFades(); endTake(); break;
            case SAT_CMD_SEEK:
                if (std::isfinite (c.x))
                {
                    priming = 0;
                    pos = std::max<int64_t> (0, (int64_t) roundSample (map.toSample (c.x)));
                    endFades();
                    sat_drums_locate (drums);
                    endTake();
                }
                break;
            case SAT_CMD_ARM:
                rec.track = c.a >= 0 && c.a < tracks ? c.a : -1;
                rec.channels = c.b == 2 ? 2 : 1;
                rec.monitor = std::clamp (c.c, 0, 2);
                break;
            case SAT_CMD_CLICK:
                rec.click = c.a != 0;
                if (std::isfinite (c.x)) rec.clickGain = (float) std::clamp (c.x, 0.0, 1.0);
                break;
            case SAT_CMD_RECORD:
                if (std::isfinite (c.x) && std::isfinite (c.y) && std::isfinite (c.z) && rec.capacity > 0) { endPreroll(); startTake (c.x, c.y, c.z); }
                break;
            case SAT_CMD_RECORD_STOP:
                if (! std::isfinite (c.x)) break;
                if (c.x < 0 || rec.state != 3) endTake();
                else rec.endSample = (int64_t) roundSample (map.toSample (c.x));
                break;
            case SAT_CMD_LOOP:
                loopOn = c.a != 0 && std::isfinite (c.x) && std::isfinite (c.y);
                if (loopOn) { loopStartBeat = c.x; loopEndBeat = c.y; placeLoop(); }
                break;
            case SAT_CMD_TEMPO_BEGIN: staged.count = 0; staging = true; break;
            case SAT_CMD_TEMPO_POINT:
                if (staging && staged.count < SAT_ENGINE_MAX_TEMPO_POINTS && std::isfinite (c.x) && std::isfinite (c.y)
                    && (staged.count == 0 || c.x > staged.beat[staged.count - 1]))
                {
                    staged.beat[staged.count] = staged.count == 0 ? 0.0 : c.x;
                    staged.bpm[staged.count] = std::clamp (c.y, 20.0, 400.0);
                    ++staged.count;
                }
                break;
            case SAT_CMD_TEMPO_END:
                if (staging)
                {
                    staging = false;
                    const double at = map.toBeat ((double) pos);
                    staged.sr = sr;
                    staged.finish();
                    map = staged;
                    pos = std::max<int64_t> (0, (int64_t) roundSample (map.toSample (at)));
                    for (int i = 0; i < clipTop; ++i) if (clips[i].on) placeClip (clips[i]);
                    if (loopOn) placeLoop();
                    sat_drums_locate (drums);
                    for (sat_inst* inst : insts)
                    {
                        sat_inst_command (inst, SAT_I_TEMPO_BEGIN, 0, 0, 0, 0, 0);
                        for (int i = 0; i < map.count; ++i)
                            sat_inst_command (inst, SAT_I_TEMPO_POINT, 0, 0, map.beat[i], map.bpm[i], 0);
                        sat_inst_command (inst, SAT_I_TEMPO_END, 0, 0, 0, 0, 0);
                    }
                }
                break;
            case SAT_CMD_SIGNATURE:
                sigs.set (c.a, c.b, c.c == 1, c.x);
                break;
            case SAT_CMD_TRACK_PARAM:
            {
                const bool isTrack = c.a >= 0 && c.a < tracks;
                if (! isTrack && (c.a < kTracks || c.a >= kChains)) break;
                if (! std::isfinite (c.x)) break;
                Chain& ch = chains[c.a];
                if (c.b == SAT_TRACK_GAIN_DB) ch.gain = dbToGain (std::clamp (c.x, -120.0, 24.0));
                else if (c.b == SAT_TRACK_GAIN) ch.gain = (float) std::clamp (c.x, 0.0, 16.0);
                else if (c.b == SAT_TRACK_MUTE) ch.mute = c.x >= 0.5;
                else if (! isTrack) break;
                else if (c.b == SAT_TRACK_PAN) ch.pan = (float) std::clamp (c.x, -1.0, 1.0);
                else if (c.b == SAT_TRACK_BALANCE) ch.balance = (float) std::clamp (c.x, -1.0, 1.0);
                else if (c.b == SAT_TRACK_SOLO) ch.solo = c.x >= 0.5;
                else if (c.b == SAT_TRACK_SEND_1) ch.send[0] = (float) std::clamp (c.x, 0.0, 1.0);
                else if (c.b == SAT_TRACK_SEND_2) ch.send[1] = (float) std::clamp (c.x, 0.0, 1.0);
                else if (c.b == SAT_TRACK_SOURCE)
                {
                    const int what = (int) std::lround (std::clamp (c.x, 0.0, 1.0 + SAT_ENGINE_INSTRUMENTS));
                    if (drumTrack == c.a) drumTrack = -1;
                    for (int& t : instTrack) if (t == c.a) t = -1;
                    if (what == 1) { drumTrack = c.a; sat_drums_locate (drums); }
                    else if (what >= 2) instTrack[what - 2] = c.a;
                    alignPaths();
                }
                break;
            }
            case SAT_CMD_INSERT_SET:
            case SAT_CMD_INSERT_PARAM:
            {
                Chain* ch = chainAt (c.a);
                if (ch == nullptr || c.b < 0 || c.b >= kSlots) break;
                if (c.type == SAT_CMD_INSERT_SET)
                {
                    setInsert (c.a, *ch, c.b, c.c, std::isfinite (c.x) ? (int) std::lround (std::clamp (c.x, -1.0, 4096.0)) : -1);
                    for (InsertLane& l : insertLanes) if (l.chain == c.a && l.slot == c.b) l = InsertLane();
                }
                else if (std::isfinite (c.x)) setInsertParam (ch->slots[c.b], c.c, c.x);
                alignPaths();
                break;
            }
            case SAT_CMD_CLIP_SET:
                if (c.a >= 0 && c.a < SAT_ENGINE_MAX_CLIPS && c.b >= 0 && c.b < tracks && c.c >= 0
                    && c.c < SAT_ENGINE_MAX_SOURCES && std::isfinite (c.x) && c.y >= 0 && c.z >= 0)
                {
                    Clip& clip = clips[c.a];
                    if (! clip.on)
                    {
                        const int fade = clip.fadeLeft;     // a CLIP_EDIT may have come first
                        clip = Clip();
                        clip.fadeLeft = fade;
                    }
                    clip.on = true;
                    clip.track = c.b;
                    clip.source = c.c;
                    clip.startBeat = c.x;
                    clip.offset = c.y;
                    clip.length = (int64_t) c.z;
                    clip.next = -1;
                    placeClip (clip);
                    clipTop = std::max (clipTop, c.a + 1);
                }
                break;
            case SAT_CMD_CLIP_GAIN:
                if (c.a >= 0 && c.a < SAT_ENGINE_MAX_CLIPS && std::isfinite (c.x))
                {
                    Clip& clip = clips[c.a];
                    clip.gain = (float) c.x;
                    if (! playing || ! clip.on || clip.next < 0) clip.gainNow = clip.gain;   // never heard: no glide
                }
                break;
            case SAT_CMD_CLIP_CLEAR:
                if (c.a >= 0 && c.a < SAT_ENGINE_MAX_CLIPS) clips[c.a] = Clip();
                break;
            case SAT_CMD_CLIP_EDIT:
                if (c.a >= 0 && c.a < SAT_ENGINE_MAX_CLIPS && playing)
                {
                    Clip& clip = clips[c.a];
                    if (clip.on)
                        for (Ghost& g : ghosts)
                            if (g.left <= 0) { g.clip = clip; g.left = editFade; break; }
                    clip.fadeLeft = editFade;
                }
                break;
            case SAT_CMD_CLIP_RATE:
                if (c.a >= 0 && c.a < SAT_ENGINE_MAX_CLIPS && std::isfinite (c.x))
                    clips[c.a].rate = std::clamp (c.x, 0.01, 64.0);
                break;
            case SAT_CMD_CLIP_PAN:
                if (c.a >= 0 && c.a < SAT_ENGINE_MAX_CLIPS && std::isfinite (c.x))
                {
                    Clip& clip = clips[c.a];
                    const float pan = (float) std::clamp (c.x, -1.0, 1.0);
                    if (! playing || ! clip.panned || clip.next < 0) clip.panNow = pan;
                    clip.pan = pan;
                    clip.panned = true;
                }
                break;
            case SAT_CMD_CLIP_ENV:
                if (c.a >= 0 && c.a < SAT_ENGINE_MAX_CLIPS && c.b >= 0 && c.b < SAT_CLIP_LANES)
                    clips[c.a].env[c.b] = c.c >= 0 && c.c < kEnvelopes ? c.c : -1;
                break;
            case SAT_CMD_TRACK_ENV:
                if (c.a >= 0 && c.a < tracks && c.b >= 0 && c.b < SAT_TRACK_LANES)
                {
                    Lane& lane = chains[c.a].lanes[c.b];
                    lane.old = lane.env;
                    lane.env = c.c >= 0 && c.c < kEnvelopes ? c.c : -1;
                    lane.fade = playing ? editFade : 0;
                }
                break;
            case SAT_CMD_INSERT_ENV:
            {
                if (chainAt (c.a) == nullptr || c.b < 0 || c.b >= kSlots || ! std::isfinite (c.x)) break;
                const int param = (int) c.x, env = c.c >= 0 && c.c < kEnvelopes ? c.c : -1;
                InsertLane* place = nullptr;
                for (InsertLane& l : insertLanes)
                    if (l.chain == c.a && l.slot == c.b && l.param == param) { place = &l; break; }
                    else if (place == nullptr && l.chain < 0) place = &l;
                if (place == nullptr) break;
                if (env < 0) *place = InsertLane();
                else *place = { c.a, c.b, param, env };
                break;
            }
            case SAT_CMD_SOURCE_VALID:
                if (c.a >= 0 && c.a < SAT_ENGINE_MAX_SOURCES && std::isfinite (c.x))
                    sources[c.a].valid = std::clamp ((int64_t) c.x, (int64_t) 0, sources[c.a].frames);
                break;
            case SAT_CMD_DRUM_PARAM:
                if (c.a != SAT_DRUMS_BPM && c.a != SAT_DRUMS_PLAYING) sat_drums_set_param (drums, c.a, c.x);
                break;
            case SAT_CMD_INST:
                if (c.a >= 0 && c.a < SAT_ENGINE_INSTRUMENTS && c.c >= 0 && c.b != SAT_I_TEMPO_BEGIN
                    && c.b != SAT_I_TEMPO_POINT && c.b != SAT_I_TEMPO_END)
                    sat_inst_command (insts[c.a], c.b, c.c / 4096 - 1, c.c % 4096, c.x, c.y, c.z);
                break;
            case SAT_CMD_MASTER_PARAM:
                if (! std::isfinite (c.x)) break;
                if (c.a == SAT_MASTER_GAIN_DB) masterGain = dbToGain (std::clamp (c.x, -120.0, 24.0));
                else if (c.a == SAT_MASTER_CEILING_DB) ceiling = dbToGain (std::clamp (c.x, -24.0, 0.0));
                else if (c.a == SAT_MASTER_LIMITER) limiterOn = c.x >= 0.5;
                break;
            default: break;
        }
    }

    // ------------------------------------------------------------------ recording

    void startTake (double beat, double offsetFrames, double countIn) noexcept
    {
        rec.startSample = std::max<int64_t> (0, (int64_t) roundSample (map.toSample (beat)));
        rec.endSample = -1;
        rec.offset = (int64_t) std::clamp (offsetFrames, 0.0, sr * 2.0);
        rec.open = rec.close = -1;
        rec.written = rec.read = 0;
        rec.markCount = 0;
        rec.countLeft = 0;
        rec.state = 2;
        if (playing) return;
        pos = rec.startSample;
        endFades();
        sat_drums_locate (drums);
        if (countIn > 0.0)
        {
            const double bpm = map.bpm[map.segmentOfSample ((double) pos)];
            rec.countBeats = std::min (countIn, 64.0);
            rec.countTotal = rec.countLeft = (int64_t) std::llround (rec.countBeats * 60.0 / bpm * sr);
            rec.state = 1;
        }
        else { playing = true; snap = true; }
    }

    // The transport is on the take's beat.
    void openTake() noexcept
    {
        rec.state = 3;
        rec.open = frame + rec.offset;
        rec.takes += 1.0;
    }

    // Ends the take with what has been sung up to now, which is still `offset` on its way.
    void endTake() noexcept
    {
        if (rec.state == 1) rec.countLeft = 0;
        if (rec.state == 1 || rec.state == 2) rec.state = 0;
        else if (rec.state == 3 && rec.close < 0) rec.close = frame + rec.offset;
    }

    void queueClick (int64_t due, bool first) noexcept
    {
        for (Recording::Click& c : rec.pending)
            if (c.due < 0) { c = { due, first }; return; }
    }

    // The clicks that fall in the next n frames, each as late as the music will be heard.
    void findClicks (int n) noexcept
    {
        if (rec.state == 1 && rec.countLeft > 0)
        {
            const int64_t done = rec.countTotal - rec.countLeft;
            const int sig = sigs.segment (map.toBeat ((double) rec.startSample));
            const double length = (double) rec.countTotal / rec.countBeats * sigs.unit (sig);
            for (int64_t k = (int64_t) std::floor ((double) done / length);; ++k)
            {
                const int64_t at = (int64_t) std::llround ((double) k * length);
                if (at >= done + n || at >= rec.countTotal) break;
                if (at >= done) queueClick (frame + (at - done) + latency, k % sigs.num[sig] == 0);
            }
        }
        else if (playing && rec.click)
        {
            double from = map.toBeat ((double) pos) - 1.0;    // one that is past is skipped
            for (;;)
            {
                bool first = false;
                const double beat = sigs.clickAtOrAfter (std::max (0.0, from), first);
                const int64_t at = (int64_t) roundSample (map.toSample (beat));
                if (at >= pos + n) break;
                if (at >= pos) queueClick (frame + (at - pos) + latency, first);
                from = beat + 1e-6;
            }
        }
    }

    // After the master limiter: the click and direct monitoring, neither of them in an export.
    void addClickAndDirect (float* outL, float* outR, int n) noexcept
    {
        const Chain* armed = rec.track >= 0 ? &chains[rec.track] : nullptr;
        const float to = rec.monitor == 2 && armed != nullptr && ! armed->mute ? armed->gain : 0.0f;
        for (int k = 0; k < n; ++k)
        {
            for (Recording::Click& c : rec.pending)
                if (c.due >= 0 && c.due <= frame + k)
                {
                    rec.voiceLength = rec.voiceLeft = (int) (0.03 * sr);
                    rec.voicePhase = 0.0;
                    rec.voiceStep = 2.0 * kPi * (c.first ? 1500.0 : 1000.0) / sr;
                    c.due = -1;
                }
            float add = 0.0f;
            if (rec.voiceLeft > 0)
            {
                const int age = rec.voiceLength - rec.voiceLeft--;
                add = rec.clickGain * (float) (std::cos (rec.voicePhase) * std::exp (-(double) age / (0.006 * sr)));
                rec.voicePhase += rec.voiceStep;
            }
            if (rec.direct != to)
            {
                rec.direct += smooth * (to - rec.direct);
                if (arrived (rec.direct, to)) rec.direct = to;
            }
            float l = add, r = add;
            if (inL != nullptr && rec.direct > 0.0f)
            {
                l += inL[k] * rec.direct;
                r += (rec.channels == 2 && inR != nullptr ? inR[k] : inL[k]) * rec.direct;
            }
            if (outL != nullptr) outL[k] += l;
            if (outR != nullptr) outR[k] += r;
        }
    }

    // Monitoring through the track: the input joins the track ahead of its inserts.
    void monitorThrough (int n) noexcept
    {
        const float to = rec.monitor == 1 && rec.track >= 0 ? 1.0f : 0.0f;
        if (rec.track < 0 || inL == nullptr || (to == 0.0f && rec.through == 0.0f)) return;
        float* left = track (rec.track, 0);
        float* right = track (rec.track, 1);
        const float* other = rec.channels == 2 && inR != nullptr ? inR : inL;
        for (int k = 0; k < n; ++k)
        {
            if (rec.through != to)
            {
                rec.through += smooth * (to - rec.through);
                if (arrived (rec.through, to)) rec.through = to;
            }
            left[k] += inL[k] * rec.through;
            right[k] += other[k] * rec.through;
        }
    }

    // The input of this block that belongs to the take, into the ring.
    void capture (int n) noexcept
    {
        const float* other = rec.channels == 2 && inR != nullptr ? inR : inL;
        float peak = rec.inputPeak;
        for (int k = 0; k < n; ++k)
        {
            const float top = inL != nullptr ? std::max (std::fabs (inL[k]), std::fabs (other[k])) : 0.0f;
            peak = top > peak ? top : peak * meterFall;
        }
        rec.inputPeak = tiny (peak);
        if (rec.state != 3) return;
        const int64_t from = std::max (frame, rec.open);
        const int64_t to = rec.close < 0 ? frame + n : std::min (frame + n, rec.close);
        for (int64_t at = from; at < to; ++at)
        {
            if (rec.written - rec.read >= rec.capacity) { rec.lost += 1.0; continue; }
            const size_t place = (size_t) (rec.written % rec.capacity);
            const int k = (int) (at - frame);
            rec.ring[0][place] = inL != nullptr ? inL[k] : 0.0f;
            rec.ring[1][place] = inL != nullptr ? other[k] : 0.0f;
            ++rec.written;
        }
        if (rec.close >= 0 && frame + n >= rec.close) rec.state = 0;
    }

    // ------------------------------------------------------------------ rendering

    void endFades() noexcept
    {
        for (Ghost& g : ghosts) g.left = 0;
        for (int i = 0; i < clipTop; ++i) clips[i].fadeLeft = 0;
        for (int c = 0; c < kChains; ++c) { for (Lane& l : chains[c].lanes) l.fade = 0; chains[c].compFade = 0; }
        for (SlotFade& f : slotFades) if (f.chain >= 0) endSlotFade (f);
        dryFade = 0;
    }

    // Source frame `i`: false when it exists but has not arrived.
    bool frameAt (const Source& s, int64_t i, float& l, float& r) const noexcept
    {
        if (s.table != nullptr)
        {
            const Chunk* c = s.table[i / kChunk];
            if (c == nullptr || ! c->ready) return false;
            const int k = (int) (i % kChunk);
            l = c->data[k];
            r = s.channels > 1 ? c->data[kChunk + k] : l;
            return true;
        }
        if (i >= s.valid) return false;
        l = s.data[i];
        r = s.channels > 1 ? s.data[s.frames + i] : l;
        return true;
    }

    // One clip, or the ghost of one (ghostLeft >= 0), added into its track.
    void renderClip (Clip& c, int n, int ghostLeft) noexcept
    {
        const int64_t from = std::max (pos, c.start), to = std::min (pos + n, c.start + c.length);
        if (c.track >= tracks || to <= from) return;
        const Source& s = sources[c.source];
        const bool exists = s.data != nullptr || s.table != nullptr;
        const int at = (int) (from - pos);
        int count = (int) (to - from);
        float* left = track (c.track, 0) + at;
        float* right = track (c.track, 1) + at;
        const double local = (double) (from - c.start);

        Reader env[SAT_CLIP_LANES];
        for (int i = 0; i < SAT_CLIP_LANES; ++i)
            if (c.env[i] >= 0) env[i].start (envelopes[c.env[i]], local);

        const bool filtered = env[SAT_LANE_CUTOFF].on();
        if (filtered && c.next != from) { c.low[0] = Biquad(); c.low[1] = Biquad(); }
        c.next = to;
        double cutoff = -1.0, b0 = 1, b1 = 0, b2 = 0, a1 = 0, a2 = 0;

        const bool whole = c.rate == 1.0 && c.offset == std::floor (c.offset);
        const bool stereo = s.channels > 1;
        const bool panning = c.panned || env[SAT_LANE_PAN].on();
        const float edit = (float) editFade;
        int missing = 0;

        // Most clips most of the time: a whole source at its own rate, nothing moving.
        bool plain = whole && ghostLeft < 0 && c.fadeLeft <= 0 && ! panning && ! filtered && s.data != nullptr
                     && c.gainNow == c.gain;
        for (int i = 0; i < SAT_CLIP_LANES && plain; ++i) plain = ! env[i].on();
        if (plain)
        {
            const int64_t first = (int64_t) c.offset + (from - c.start);
            const int64_t exist = std::clamp (s.frames - first, (int64_t) 0, (int64_t) count);
            const int64_t ready = std::clamp (s.valid - first, (int64_t) 0, exist);
            if (ready < exist) { ++droppedBlocks; droppedFrames += (double) (exist - ready); }
            if (ready <= 0) return;
            const float* sa = s.data + first;
            const float* sb = stereo ? s.data + s.frames + first : sa;
            const float g = c.gain;
            for (int64_t k = 0; k < ready; ++k) { left[k] += sa[k] * g; right[k] += sb[k] * g; }
            return;
        }

        for (int k = 0; k < count; ++k)
        {
            const double t = local + k;
            const double read = c.offset + t * c.rate;
            const int64_t i = (int64_t) read;
            float l = 0.0f, r = 0.0f;
            if (! exists) ++missing;
            else if (i < s.frames)          // past the end of the audio is plain silence
            {
                if (! frameAt (s, i, l, r)) { ++missing; l = r = 0.0f; }
                else if (! whole)
                {
                    const float f = (float) (read - (double) i);
                    float l1 = l, r1 = r;
                    if (f > 0.0f && i + 1 < s.frames) frameAt (s, i + 1, l1, r1);
                    l += (l1 - l) * f;
                    r += (r1 - r) * f;
                }
            }

            if (c.gainNow != c.gain)
            {
                c.gainNow += smooth * (c.gain - c.gainNow);
                if (arrived (c.gainNow, c.gain)) c.gainNow = c.gain;
            }
            float g = c.gainNow;
            if (env[SAT_LANE_VOLUME].on()) g *= (float) env[SAT_LANE_VOLUME].at (t);
            if (env[SAT_LANE_FADE_IN].on()) g *= (float) env[SAT_LANE_FADE_IN].at (t);
            if (env[SAT_LANE_FADE_OUT].on()) g *= (float) env[SAT_LANE_FADE_OUT].at (t);
            l *= g;
            r *= g;

            if (filtered)
            {
                const double hz = env[SAT_LANE_CUTOFF].at (t);
                if (hz != cutoff)
                {
                    cutoff = hz;
                    lowPass (hz, b0, b1, b2, a1, a2);
                }
                l = c.low[0].run (l, b0, b1, b2, a1, a2);
                r = stereo ? c.low[1].run (r, b0, b1, b2, a1, a2) : l;
            }

            if (panning)
            {
                float p = c.panNow;
                if (env[SAT_LANE_PAN].on()) p = (float) env[SAT_LANE_PAN].at (t);
                else if (c.panNow != c.pan)
                {
                    c.panNow += smooth * (c.pan - c.panNow);
                    if (std::fabs (c.pan - c.panNow) < 1e-5f) c.panNow = c.pan;
                }
                webPan (p, stereo, l, r);
            }

            if (ghostLeft >= 0)
            {
                const int rest = ghostLeft - (at + k);
                if (rest <= 0) break;
                const float g2 = (float) rest / edit;
                l *= g2;
                r *= g2;
            }
            else if (c.fadeLeft > 0)
            {
                const int rest = c.fadeLeft - (at + k);
                if (rest > 0) { const float g2 = 1.0f - (float) rest / edit; l *= g2; r *= g2; }
            }
            left[k] += l;
            right[k] += r;
        }
        if (missing > 0 && ghostLeft < 0) { ++droppedBlocks; droppedFrames += (double) missing; }
    }

    // Web Audio's "lowpass" at Q = 0 dB.
    void lowPass (double hz, double& b0, double& b1, double& b2, double& a1, double& a2) const noexcept
    {
        const double cut = std::clamp (hz / (0.5 * sr), 0.0, 1.0);
        if (cut >= 1.0) { b0 = 1; b1 = b2 = a1 = a2 = 0; return; }
        if (cut <= 0.0) { b0 = b1 = b2 = a1 = a2 = 0; return; }
        const double w = kPi * cut, cs = std::cos (w), alpha = 0.5 * std::sin (w), inv = 1.0 / (1.0 + alpha);
        b1 = (1.0 - cs) * inv;
        b0 = b2 = 0.5 * b1;
        a1 = -2.0 * cs * inv;
        a2 = (1.0 - alpha) * inv;
    }

    void renderClips (int n) noexcept
    {
        if (! playing) return;
        for (int i = 0; i < clipTop; ++i)
        {
            Clip& c = clips[i];
            if (c.on) renderClip (c, n, -1);
            if (c.fadeLeft > 0) c.fadeLeft = std::max (0, c.fadeLeft - n);
        }
        for (Ghost& g : ghosts)
        {
            if (g.left <= 0) continue;
            renderClip (g.clip, n, g.left);
            g.left = std::max (0, g.left - n);
        }
    }

    // Curves on insert settings: read at the start of each rendered piece. The setting itself
    // does not glide, so a steep curve steps once per piece (at most one block).
    void runInsertLanes() noexcept
    {
        for (InsertLane& l : insertLanes)
        {
            if (l.chain < 0 || l.env < 0) continue;
            Reader r;
            r.start (envelopes[l.env], (double) pos);
            if (r.on()) setInsertParam (chainAt (l.chain)->slots[l.slot], l.param, r.at ((double) pos));
        }
    }

    // Track curves (volume and pan) after the inserts, before the fader.
    void runLanes (Chain& ch, float* left, float* right, int n) noexcept
    {
        for (int which = 0; which < SAT_TRACK_LANES; ++which)
        {
            Lane& lane = ch.lanes[which];
            if (lane.env < 0 && lane.fade <= 0) continue;
            Reader now, old;
            if (lane.env >= 0) now.start (envelopes[lane.env], (double) pos);
            if (lane.fade > 0 && lane.old >= 0) old.start (envelopes[lane.old], (double) pos);
            const float rest = which == SAT_TRACK_LANE_GAIN ? 1.0f : 0.0f;   // value of "no curve"
            for (int k = 0; k < n; ++k)
            {
                const double x = (double) (pos + (playing ? k : 0));
                float v = now.on() ? (float) now.at (x) : rest;
                if (lane.fade > k)
                {
                    const float was = old.on() ? (float) old.at (x) : rest;
                    v += (was - v) * (float) (lane.fade - k) / (float) editFade;
                }
                if (which == SAT_TRACK_LANE_GAIN) { left[k] *= v; right[k] *= v; }
                else webPan (v, true, left[k], right[k]);
            }
            lane.fade = std::max (0, lane.fade - n);
        }
    }

    void renderDrums (int t, int n) noexcept
    {
        float* mono = buf (6);
        if (! playing)
            sat_drums_process_timeline (drums, mono, n, (double) pos, 0.0, 0.0, 120.0, 0);
        else
        {
            int done = 0;
            while (done < n)
            {
                const double at = (double) (pos + done);
                const int i = map.segmentOfSample (at);
                int len = n - done;
                if (i + 1 < map.count) len = (int) std::min ((double) len, std::max (1.0, std::ceil (map.sample[i + 1]) - at));
                sat_drums_process_timeline (drums, mono + done, len, at, map.beat[i], map.sample[i], map.bpm[i], 1);
                done += len;
            }
        }
        float* left = track (t, 0);
        float* right = track (t, 1);
        for (int k = 0; k < n; ++k) { left[k] += mono[k]; right[k] += mono[k]; }
    }

    void runSlot (Slot& s, float* left, float* right, int n) noexcept
    {
        switch (s.type)
        {
            case SAT_FX_GAIN:
                for (int k = 0; k < n; ++k) { left[k] *= s.gain; right[k] *= s.gain; }
                break;
            case SAT_FX_EQ:
            {
                float* io[2] = { left, right };
                for (int c = 0; c < 2; ++c)
                {
                    Biquad state = s.state[c];
                    for (int k = 0; k < n; ++k)
                        io[c][k] = state.run (io[c][k], s.b0, s.b1, s.b2, s.a1, s.a2);
                    s.state[c] = state;
                }
                break;
            }
            case SAT_FX_ECHO:
            case SAT_FX_LATENCY:
            {
                float* a = lines[s.line];
                float* b = a + kEcho;
                const bool echo = s.type == SAT_FX_ECHO;
                int p = s.linePos;
                for (int k = 0; k < n; ++k)
                {
                    const int from = (p - s.lineDelay) & (kEcho - 1);
                    const float dl = a[from], dr = b[from];
                    if (echo)
                    {
                        const int round = (p - std::min (s.lineDelay + s.loopExtra, kEcho - 1)) & (kEcho - 1);
                        a[p] = tiny (left[k] + s.feedback * a[round]);
                        b[p] = tiny (right[k] + s.feedback * b[round]);
                        left[k] = s.dry * left[k] + s.mix * dl;
                        right[k] = s.dry * right[k] + s.mix * dr;
                    }
                    else
                    {
                        a[p] = left[k];
                        b[p] = right[k];
                        if (s.lineDelay > 0) { left[k] = dl; right[k] = dr; }
                    }
                    p = (p + 1) & (kEcho - 1);
                }
                s.linePos = p;
                break;
            }
            case SAT_FX_TUNER:
                for (int k = 0; k < n; ++k) left[k] = 0.5f * (left[k] + right[k]);
                sat_tuner_process (tuners[s.tuner], left, left, n);
                std::memcpy (right, left, sizeof (float) * (size_t) n);
                break;
            case SAT_FX_RACK:
            {
                sat_rack* rack = racks[s.rack];
                sat_rack_set_transport (rack, map.bpm[map.segmentOfSample ((double) pos)], blockBeat, playing ? 1 : 0);
                sat_rack_process (rack, left, right, left, right, n);
                break;
            }
            case SAT_FX_SHAPE:
            {
                for (int i = 0; i < 3; ++i) if (s.shape[i] < 0.0f || ! playing) s.shape[i] = s.shapeTo[i];
                const float norm = 1.3130353f;   // 1 / tanh (1)
                for (int k = 0; k < n; ++k)
                {
                    for (int i = 0; i < 3; ++i) s.shape[i] += smooth * (s.shapeTo[i] - s.shape[i]);
                    const float drive = s.shape[0], out = s.shape[1], mix = s.shape[2];
                    left[k] += mix * (std::tanh (std::clamp (left[k] * drive, -1.0f, 1.0f)) * norm * out - left[k]);
                    right[k] += mix * (std::tanh (std::clamp (right[k] * drive, -1.0f, 1.0f)) * norm * out - right[k]);
                }
                break;
            }
            default: break;
        }
    }

    // Each slot in turn. A slot that has just been changed plays both what it was and what it
    // is now, crossfaded.
    void runInserts (int index, Chain& ch, float* left, float* right, int n) noexcept
    {
        for (int slot = 0; slot < kSlots; ++slot)
        {
            SlotFade* f = nullptr;
            for (SlotFade& each : slotFades)
                if (each.chain == index && each.slot == slot) { f = &each; break; }
            if (f == nullptr) { runSlot (ch.slots[slot], left, right, n); continue; }
            const size_t size = sizeof (float) * (size_t) n;
            float* wasL = fadeBuf;
            float* wasR = fadeBuf + maxBlock;
            std::memcpy (wasL, left, size);
            std::memcpy (wasR, right, size);
            runSlot (ch.slots[slot], left, right, n);
            runSlot (f->old, wasL, wasR, n);
            for (int k = 0; k < n && k < f->left; ++k)
            {
                const float w = std::min (1.0f, (float) (f->left - k) / (float) f->length);
                left[k] += (wasL[k] - left[k]) * w;
                right[k] += (wasR[k] - right[k]) * w;
            }
            f->left -= n;
            if (f->left <= 0) endSlotFade (*f);
        }
    }

    static void delayBy (float* line, int& position, int delay, float* x, int n) noexcept
    {
        int p = position;
        for (int k = 0; k < n; ++k)
        {
            const float in = x[k];
            x[k] = line[(p - delay) & (kComp - 1)];
            line[p] = in;
            p = (p + 1) & (kComp - 1);
        }
        position = p;
    }

    // Writes the line always, so that it holds the past whenever a delay is first needed.
    void delayPair (float* const* lines2, int& position, int delay, int was, int& fadeLeft, float* left,
                    float* right, int n) noexcept
    {
        int p = position;
        for (int k = 0; k < n; ++k)
        {
            const float inL = left[k], inR = right[k];
            lines2[0][p] = inL;
            lines2[1][p] = inR;
            float l = lines2[0][(p - delay) & (kComp - 1)], r = lines2[1][(p - delay) & (kComp - 1)];
            if (fadeLeft > 0)
            {
                const float w = (float) fadeLeft-- / (float) editFade;
                l += (lines2[0][(p - was) & (kComp - 1)] - l) * w;
                r += (lines2[1][(p - was) & (kComp - 1)] - r) * w;
            }
            left[k] = l;
            right[k] = r;
            p = (p + 1) & (kComp - 1);
        }
        position = p;
    }

    void delayChain (Chain& ch, float* left, float* right, int n) noexcept
    {
        delayPair (ch.comp, ch.compPos, ch.compDelay, ch.compWas, ch.compFade, left, right, n);
    }

    // Fader with 5 ms smoothing, added into outL/outR and (for tracks) the two returns; meters.
    void fade (Chain& ch, float targetL, float targetR, const float* left, const float* right, float* outL,
               float* outR, int n, bool sends) noexcept
    {
        float gl = ch.gl, gr = ch.gr, peak = ch.peak, ms = ch.ms;
        const bool moving = gl != targetL || gr != targetR;
        float* r0l = buf (2); float* r0r = buf (3); float* r1l = buf (4); float* r1r = buf (5);
        const float to0 = sends ? ch.send[0] : 0.0f, to1 = sends ? ch.send[1] : 0.0f;
        float s0 = sends ? ch.sendNow[0] : 0.0f, s1 = sends ? ch.sendNow[1] : 0.0f;
        const bool turning = s0 != to0 || s1 != to1;
        for (int k = 0; k < n; ++k)
        {
            if (moving)
            {
                gl += smooth * (targetL - gl);
                gr += smooth * (targetR - gr);
                if (arrived (gl, targetL)) gl = targetL;
                if (arrived (gr, targetR)) gr = targetR;
            }
            const float l = left[k] * gl, r = right[k] * gr;
            outL[k] += l;
            outR[k] += r;
            if (turning)
            {
                s0 += smooth * (to0 - s0);
                s1 += smooth * (to1 - s1);
                if (arrived (s0, to0)) s0 = to0;
                if (arrived (s1, to1)) s1 = to1;
            }
            if (s0 > 0.0f) { r0l[k] += l * s0; r0r[k] += r * s0; }
            if (s1 > 0.0f) { r1l[k] += l * s1; r1r[k] += r * s1; }
            const float top = std::max (std::fabs (l), std::fabs (r));
            peak = top > peak ? top : peak * meterFall;
            ms += meterMean * (0.5f * (l * l + r * r) - ms);
        }
        ch.sendNow[0] = s0; ch.sendNow[1] = s1;
        ch.gl = gl; ch.gr = gr; ch.peak = tiny (peak); ch.ms = tiny (ms);
    }

    void limit (float* left, float* right, int n) noexcept
    {
        Limiter& m = limiter;
        for (int k = 0; k < n; ++k)
        {
            if (masterSmooth != masterGain)
            {
                masterSmooth += smooth * (masterGain - masterSmooth);
                if (arrived (masterSmooth, masterGain)) masterSmooth = masterGain;
            }
            const float l = left[k] * masterSmooth, r = right[k] * masterSmooth;
            const float top = std::max (std::fabs (l), std::fabs (r));
            const float need = limiterOn && top > ceiling ? std::max (ceiling / top, 0.001f) : 1.0f;
            m.need[m.npos] = need;
            m.npos = m.npos + 1 > kLook ? 0 : m.npos + 1;
            m.quiet = need < 1.0f ? 0 : std::min (m.quiet + 1, kLook + 2);
            float lowest = 1.0f;                            // lowest need over the last 65 samples
            if (m.quiet <= kLook)
                for (float v : m.need) lowest = std::min (lowest, v);
            m.sum += (double) lowest - (double) m.low[m.pos];   // average of the last 64 of those
            m.low[m.pos] = lowest;
            const float target = (float) (m.sum / (double) kLook);
            m.env = std::min (target, m.env + release * (1.0f - m.env));
            if (m.env > 0.9999999f) m.env = std::min (target, 1.0f);
            float outL = m.dl[m.pos] * m.env, outR = m.dr[m.pos] * m.env;
            m.dl[m.pos] = l;
            m.dr[m.pos] = r;
            m.pos = (m.pos + 1) & (kLook - 1);
            if (limiterOn)
            {
                outL = std::clamp (outL, -ceiling, ceiling);
                outR = std::clamp (outR, -ceiling, ceiling);
            }
            left[k] = outL;
            right[k] = outR;
            limiterLow = std::min (limiterLow, m.env);
            peakL = std::fabs (outL) > peakL ? std::fabs (outL) : peakL * meterFall;
            peakR = std::fabs (outR) > peakR ? std::fabs (outR) : peakR * meterFall;
            masterMs += meterMean * (0.5f * (outL * outL + outR * outR) - masterMs);
        }
        peakL = tiny (peakL); peakR = tiny (peakR); masterMs = tiny (masterMs);
    }

    void render (float* outL, float* outR, int n) noexcept
    {
        const size_t size = sizeof (float) * (size_t) n;
        for (int t = 0; t < tracks; ++t) { std::memset (track (t, 0), 0, size); std::memset (track (t, 1), 0, size); }
        for (int i = 0; i < 6; ++i) std::memset (buf (i), 0, size);
        blockBeat = map.toBeat ((double) pos);
        renderClips (n);
        runInsertLanes();
        if (drumTrack >= 0 && drumTrack < tracks) renderDrums (drumTrack, n);
        for (int i = 0; i < SAT_ENGINE_INSTRUMENTS; ++i)
        {
            const int t = instTrack[i];
            if (t < 0 || t >= tracks) continue;
            sat_inst_process (insts[i], instBuf, instBuf + maxBlock, n, (double) pos, playing ? 1 : 0);
            float* left = track (t, 0);
            float* right = track (t, 1);
            for (int k = 0; k < n; ++k) { left[k] += instBuf[k]; right[k] += instBuf[maxBlock + k]; }
        }

        monitorThrough (n);

        bool anySolo = false;
        for (int t = 0; t < tracks; ++t) anySolo = anySolo || chains[t].solo;
        float* dryL = buf (0);
        float* dryR = buf (1);
        for (int t = 0; t < tracks; ++t)
        {
            Chain& ch = chains[t];
            float* left = track (t, 0);
            float* right = track (t, 1);
            runInserts (t, ch, left, right, n);
            delayChain (ch, left, right, n);
            runLanes (ch, left, right, n);
            const float level = ch.mute || (anySolo && ! ch.solo) ? 0.0f : ch.gain;
            // Equal power, with the centre at 0 dB on both sides.
            const float angle = (ch.pan + 1.0f) * (float) (kPi / 4.0);
            float gl = ch.pan == 0.0f ? level : level * std::clamp (1.41421356f * std::cos (angle), 0.0f, 1.0f);
            float gr = ch.pan == 0.0f ? level : level * std::clamp (1.41421356f * std::sin (angle), 0.0f, 1.0f);
            // Balance turns the far side down and leaves the near one as it is.
            if (ch.balance > 0.0f) gl *= (float) std::cos (ch.balance * kPi / 2.0);
            else if (ch.balance < 0.0f) gr *= (float) std::cos (ch.balance * kPi / 2.0);
            if (snap || ! playing) { ch.gl = gl; ch.gr = gr; ch.sendNow[0] = ch.send[0]; ch.sendNow[1] = ch.send[1]; }
            fade (ch, gl, gr, left, right, dryL, dryR, n, true);
        }
        delayPair (dryComp, dryPos, dryDelay, dryWas, dryFade, dryL, dryR, n);
        for (int r = 0; r < kReturns; ++r)
        {
            Chain& ch = chains[kTracks + r];
            float* left = buf (2 + 2 * r);
            float* right = buf (3 + 2 * r);
            runInserts (kTracks + r, ch, left, right, n);
            delayChain (ch, left, right, n);
            const float level = ch.mute ? 0.0f : ch.gain;
            if (snap || ! playing) ch.gl = ch.gr = level;
            fade (ch, level, level, left, right, dryL, dryR, n, false);
        }
        if (snap || ! playing) masterSmooth = masterGain;
        snap = false;
        runInserts (SAT_ENGINE_MASTER_CHAIN, master, dryL, dryR, n);
        limit (dryL, dryR, n);
        if (outL != nullptr) std::memcpy (outL, dryL, size);
        if (outR != nullptr) std::memcpy (outR, dryR, size);
        addClickAndDirect (outL, outR, n);
    }

    void process (const float* left, const float* right, float* outL, float* outR, int frames) noexcept
    {
        limiterLow = 1.0f;
        int done = 0;
        bool primed = false;                // the pre-roll gets its share once a call
        while (done < frames)
        {
            const Command* next = queue.peek();
            while (next != nullptr && next->frame <= (double) frame)
            {
                if (next->frame > 0 && next->frame < (double) frame) ++late;
                const Command c = *next;
                queue.pop();
                apply (c);
                next = queue.peek();
            }
            int n = std::min (frames - done, maxBlock);
            if (next != nullptr) n = (int) std::min ((double) n, std::ceil (next->frame) - (double) frame);
            if (priming > 0)
            {
                if (! primed)
                    for (int b = 0; b < primeBlocks && priming > 0; ++b) prime();
                primed = true;
                if (priming > 0)            // silence until it is done; the clock still runs
                {
                    n = std::max (n, 1);
                    if (outL != nullptr) std::memset (outL + done, 0, sizeof (float) * (size_t) n);
                    if (outR != nullptr) std::memset (outR + done, 0, sizeof (float) * (size_t) n);
                    frame += n;
                    done += n;
                    continue;
                }
            }
            // A take opens and closes on its own sample: blocks end where those fall.
            if (rec.state == 1)
            {
                if (rec.countLeft <= 0) { playing = true; snap = true; sat_drums_locate (drums); openTake(); }
                else n = (int) std::min ((int64_t) n, rec.countLeft);
            }
            if (rec.state == 2 && playing)
            {
                if (pos >= rec.startSample) openTake();
                else n = (int) std::min ((int64_t) n, rec.startSample - pos);
            }
            if (rec.state == 3 && playing && rec.endSample >= 0 && rec.close < 0)
            {
                if (pos >= rec.endSample) endTake();
                else n = (int) std::min ((int64_t) n, rec.endSample - pos);
            }
            const bool looping = playing && loopOn && pos < loopEnd;
            if (looping) n = (int) std::min ((int64_t) n, loopEnd - pos);
            n = std::max (n, 1);
            inL = left != nullptr ? left + done : nullptr;
            inR = right != nullptr ? right + done : nullptr;
            findClicks (n);
            capture (n);
            render (outL != nullptr ? outL + done : nullptr, outR != nullptr ? outR + done : nullptr, n);
            frame += n;
            done += n;
            if (rec.state == 1) rec.countLeft -= n;
            if (playing)
            {
                pos += n;
                if (looping && pos == loopEnd)
                {
                    pos = loopStart;
                    ++wraps;
                    sat_drums_locate (drums);
                    if (rec.state == 3 && rec.close < 0 && rec.markCount < kMarks)
                        rec.marks[rec.markCount++] = (double) (frame + rec.offset - rec.open);
                }
            }
        }
        writeMirror();
    }

    void writeMirror() noexcept
    {
        double* m = mirror;
        m[SAT_M_FRAME] = (double) frame;
        const int64_t at = pos + priming;                  // during a pre-roll, where it will start
        const double here = map.toBeat ((double) at);
        m[SAT_M_POS_SAMPLES] = (double) at;
        m[SAT_M_POS_BEATS] = here;
        m[SAT_M_PLAYING] = priming > 0 ? 2.0 : playing ? 1.0 : 0.0;
        m[SAT_M_BPM] = map.bpm[map.segmentOfSample ((double) at)];
        m[SAT_M_LATENCY] = (double) latency;
        m[SAT_M_DROPPED_BLOCKS] = droppedBlocks;
        m[SAT_M_DROPPED_FRAMES] = droppedFrames;
        m[SAT_M_QUEUE_FULL] = (double) queue.refused.load (std::memory_order_relaxed);
        m[SAT_M_LATE_COMMANDS] = late;
        m[SAT_M_COMMANDS] = applied;
        m[SAT_M_MASTER_PEAK_L] = peakL;
        m[SAT_M_MASTER_PEAK_R] = peakR;
        m[SAT_M_MASTER_RMS] = std::sqrt ((double) masterMs);
        m[SAT_M_LIMITER_GAIN] = limiterLow;
        const int sig = sigs.segment (here);
        m[SAT_M_SIG_NUM] = sigs.num[sig];
        m[SAT_M_SIG_DEN] = sigs.den[sig];
        sigs.barAt (here, m[SAT_M_BAR], m[SAT_M_BAR_BEAT]);
        m[SAT_M_LOOP_ON] = loopOn ? 1.0 : 0.0;
        m[SAT_M_DRUM_STEP] = sat_drums_get (drums, SAT_DRUMS_STEP);
        m[SAT_M_DRUM_HITS] = sat_drums_get (drums, SAT_DRUMS_HITS);
        m[SAT_M_COMP_CLAMPED] = clamped;
        m[SAT_M_LOOP_WRAPS] = wraps;
        m[SAT_M_FX_REFUSED] = refusedFx;
        m[SAT_M_INPUT_PEAK] = rec.inputPeak;
        m[SAT_M_REC_STATE] = rec.state;
        m[SAT_M_REC_FRAMES] = (double) rec.written;
        m[SAT_M_REC_LOST] = rec.lost;
        m[SAT_M_COUNT_IN] = (double) rec.countLeft;
        m[SAT_M_TAKE] = rec.takes;
        for (int c = 0; c < kChains; ++c)
        {
            m[SAT_M_CHAINS + 2 * c] = chains[c].peak;
            m[SAT_M_CHAINS + 2 * c + 1] = std::sqrt ((double) chains[c].ms);
        }
        m[SAT_M_SEQ] += 1.0;
    }
};

extern "C" {

int sat_engine_abi_version (void) { return SAT_ENGINE_ABI_VERSION; }

sat_engine* sat_engine_create (double sampleRate, int maxBlock, int tracks, int tunerPool, int echoPool)
{
    if (! (sampleRate >= 8000.0 && sampleRate <= 192000.0) || maxBlock < 16 || maxBlock > 8192 || tracks < 1
        || tracks > kTracks || tunerPool < 0 || tunerPool > 64 || echoPool < 0 || echoPool > 512)
        return nullptr;
    sat_engine* e = new (std::nothrow) sat_engine();
    if (e == nullptr) return nullptr;
    e->bytes = (double) sizeof (sat_engine);
    e->sr = sampleRate;
    e->maxBlock = maxBlock;
    e->tracks = tracks;
    e->map.sr = e->staged.sr = sampleRate;
    e->map.finish();
    e->smooth = (float) (1.0 - std::exp (-1.0 / (0.005 * sampleRate)));
    e->meterFall = (float) std::exp (-1.0 / (0.3 * sampleRate));
    e->meterMean = (float) (1.0 - std::exp (-1.0 / (0.3 * sampleRate)));
    e->release = (float) (1.0 - std::exp (-1.0 / (0.1 * sampleRate)));

    bool ok = true;
    e->trackBuf = e->make<float> ((size_t) tracks * 2 * (size_t) maxBlock);
    e->work = e->make<float> ((size_t) 8 * (size_t) maxBlock);
    e->dryComp[0] = e->make<float> (kComp);
    e->dryComp[1] = e->make<float> (kComp);
    ok = e->trackBuf && e->work && e->dryComp[0] && e->dryComp[1];
    for (int c = 0; c < kChains && ok; ++c)
    {
        if (c >= tracks && c < kTracks) continue;
        e->chains[c].comp[0] = e->make<float> (kComp);
        e->chains[c].comp[1] = e->make<float> (kComp);
        ok = e->chains[c].comp[0] && e->chains[c].comp[1];
    }
    if (ok && echoPool > 0)
    {
        e->lines = e->make<float*> ((size_t) echoPool);
        e->lineUsed = e->make<bool> ((size_t) echoPool);
        ok = e->lines && e->lineUsed;
        for (int i = 0; i < echoPool && ok; ++i)
        {
            e->lines[i] = e->make<float> ((size_t) 2 * kEcho);
            ok = e->lines[i] != nullptr;
            if (ok) e->echoPool = i + 1;
        }
    }
    if (ok && tunerPool > 0)
    {
        e->tuners = e->make<sat_tuner*> ((size_t) tunerPool);
        e->tunerUsed = e->make<bool> ((size_t) tunerPool);
        ok = e->tuners && e->tunerUsed;
        for (int i = 0; i < tunerPool && ok; ++i)
        {
            e->tuners[i] = sat_tuner_create();
            // Only the 2 ms setting is sized: phase 0 found it the cleaner one, and the other
            // would add 1.5 MB to every tuner.
            ok = e->tuners[i] != nullptr && sat_tuner_prepare_modes (e->tuners[i], sampleRate, maxBlock, 1) == 1;
            if (e->tuners[i] != nullptr) e->tunerPool = i + 1;
        }
    }
    if (ok)
    {
        e->drums = sat_drums_create();
        ok = e->drums != nullptr && sat_drums_prepare (e->drums, sampleRate, maxBlock) == 1;
    }
    if (ok)
    {
        e->instBuf = e->make<float> ((size_t) 2 * (size_t) maxBlock);
        e->fadeBuf = e->make<float> ((size_t) 2 * (size_t) maxBlock);
        ok = e->instBuf != nullptr && e->fadeBuf != nullptr;
        for (int i = 0; i < SAT_ENGINE_INSTRUMENTS && ok; ++i)
        {
            e->insts[i] = sat_inst_create (i == 0 ? SAT_INST_PADBANK : SAT_INST_SYNTH);
            ok = e->insts[i] != nullptr && sat_inst_prepare (e->insts[i], sampleRate, maxBlock) == 1;
        }
    }
    if (! ok) { sat_engine_destroy (e); return nullptr; }
    e->editFade = std::max (1, (int) std::lround (SAT_ENGINE_EDIT_FADE * sampleRate));
    e->alignPaths();
    e->writeMirror();
    return e;
}

void sat_engine_destroy (sat_engine* e)
{
    if (e == nullptr) return;
    for (int i = 0; i < SAT_ENGINE_MAX_SOURCES; ++i) sat_engine_source_free (e, i);
    for (int i = 0; i < kEnvelopes; ++i) sat_engine_env_free (e, i);
    for (int i = 0; i < e->freeCount; ++i) { delete[] e->freeChunks[i]->data; delete e->freeChunks[i]; }
    delete[] e->freeChunks;
    for (Chain& ch : e->chains) { delete[] ch.comp[0]; delete[] ch.comp[1]; }
    if (e->lines != nullptr) for (int i = 0; i < e->echoPool; ++i) delete[] e->lines[i];
    if (e->tuners != nullptr) for (int i = 0; i < e->tunerPool; ++i) sat_tuner_destroy (e->tuners[i]);
    sat_drums_destroy (e->drums);
    for (sat_inst* inst : e->insts) sat_inst_destroy (inst);
    delete[] e->instBuf;
    delete[] e->fadeBuf;
    delete[] e->rec.ring[0];
    delete[] e->rec.ring[1];
    for (sat_rack* rack : e->racks) sat_rack_destroy (rack);
    delete[] e->lines; delete[] e->lineUsed; delete[] e->tuners; delete[] e->tunerUsed;
    delete[] e->trackBuf; delete[] e->work; delete[] e->dryComp[0]; delete[] e->dryComp[1];
    delete e;
}

int sat_engine_push (sat_engine* e, double frame, int type, int a, int b, int c, double x, double y, double z)
{
    if (e == nullptr) return 0;
    Command cmd;
    cmd.frame = std::isfinite (frame) && frame > 0 ? frame : 0.0;
    cmd.type = type; cmd.a = a; cmd.b = b; cmd.c = c; cmd.x = x; cmd.y = y; cmd.z = z;
    return e->queue.push (cmd) ? 1 : 0;
}

void sat_engine_process (sat_engine* e, float* left, float* right, int frames)
{
    if (e == nullptr || frames <= 0) return;
    e->process (nullptr, nullptr, left, right, frames);
}

void sat_engine_process_in (sat_engine* e, const float* in_left, const float* in_right, float* left, float* right, int frames)
{
    if (e == nullptr || frames <= 0) return;
    e->process (in_left, in_right, left, right, frames);
}

int sat_engine_record_prepare (sat_engine* e, double seconds)
{
    if (e == nullptr || ! (seconds > 0.0 && seconds <= 60.0)) return 0;
    const int frames = (int) std::ceil (seconds * e->sr);
    if (e->rec.capacity >= frames) return 1;
    float* left = e->make<float> ((size_t) frames);
    float* right = e->make<float> ((size_t) frames);
    if (left == nullptr || right == nullptr) { delete[] left; delete[] right; return 0; }
    delete[] e->rec.ring[0];
    delete[] e->rec.ring[1];
    e->rec.ring[0] = left;
    e->rec.ring[1] = right;
    e->rec.capacity = frames;
    return 1;
}

int sat_engine_record_read (sat_engine* e, float* out, int max)
{
    if (e == nullptr || out == nullptr || max <= 0 || e->rec.capacity <= 0) return 0;
    Recording& r = e->rec;
    const int n = (int) std::min<int64_t> (max, r.written - r.read);
    for (int k = 0; k < n; ++k)
    {
        const size_t place = (size_t) ((r.read + k) % r.capacity);
        out[k] = r.ring[0][place];
        out[max + k] = r.ring[1][place];
    }
    r.read += n;
    return n;
}

int sat_engine_record_marks (const sat_engine* e, double* out, int max)
{
    if (e == nullptr || out == nullptr) return 0;
    const int n = std::min (e->rec.markCount, std::max (0, max));
    std::copy (e->rec.marks, e->rec.marks + n, out);
    return n;
}

const double* sat_engine_mirror (const sat_engine* e) { return e != nullptr ? e->mirror : nullptr; }
int sat_engine_mirror_size (void) { return SAT_M_SIZE; }
int sat_engine_latency (const sat_engine* e) { return e != nullptr ? e->latency : 0; }
double sat_engine_memory_bytes (const sat_engine* e) { return e != nullptr ? e->bytes : 0.0; }

float* sat_engine_source_alloc (sat_engine* e, int slot, int channels, int frames)
{
    if (e == nullptr || slot < 0 || slot >= SAT_ENGINE_MAX_SOURCES || channels < 1 || channels > 2 || frames < 1)
        return nullptr;
    sat_engine_source_free (e, slot);
    Source& s = e->sources[slot];
    s.data = new (std::nothrow) float[(size_t) channels * (size_t) frames]();
    if (s.data == nullptr) return nullptr;
    s.channels = channels;
    s.frames = frames;
    s.valid = 0;
    e->bytes += (double) channels * (double) frames * sizeof (float);
    return s.data;
}

float* sat_engine_source_data (sat_engine* e, int slot)
{
    return e != nullptr && slot >= 0 && slot < SAT_ENGINE_MAX_SOURCES ? e->sources[slot].data : nullptr;
}

int sat_engine_rack_create (sat_engine* e, int handle, int type)
{
    if (e == nullptr || handle < 0 || handle >= SAT_ENGINE_MAX_RACKS) return 0;
    sat_engine_rack_free (e, handle);
    // An effect allocates in ways that cannot say no: when its memory runs out the module stops,
    // and the sound with it. So there is room for the largest one (Auto Pitch, 4 MB) and as much
    // again before one is made. The volatile keeps the question from being optimised away.
    void* volatile room = std::malloc ((size_t) 8 * 1024 * 1024);
    if (room == nullptr) return 0;
    std::free (room);
    e->racks[handle] = sat_rack_create (type);
    e->rackTypes[handle] = type;
    return e->racks[handle] != nullptr ? 1 : 0;
}

void sat_engine_rack_param (sat_engine* e, int handle, int id, double value)
{
    if (e != nullptr && handle >= 0 && handle < SAT_ENGINE_MAX_RACKS && e->racks[handle] != nullptr && std::isfinite (value))
    {
        if (id == SAT_FX_PARAM_BYPASS) sat_rack_set_bypass (e->racks[handle], value >= 0.5);
        else sat_rack_set_param (e->racks[handle], id, value);
    }
}

int sat_engine_rack_prepare (sat_engine* e, int handle)
{
    if (e == nullptr || handle < 0 || handle >= SAT_ENGINE_MAX_RACKS || e->racks[handle] == nullptr) return 0;
    return sat_rack_prepare (e->racks[handle], e->sr, e->maxBlock);
}

double sat_engine_rack_get (const sat_engine* e, int handle, int index)
{
    if (e == nullptr || handle < 0 || handle >= SAT_ENGINE_MAX_RACKS || e->racks[handle] == nullptr) return 0.0;
    return sat_rack_get (e->racks[handle], index);
}

#ifdef SAT_RACK_WITH_MODEL
int sat_engine_rack_model (sat_engine* e, int handle, const char* head, int headLength,
                           const float* weights, int count, char* message, int room)
{
    if (e == nullptr || handle < 0 || handle >= SAT_ENGINE_MAX_RACKS || e->racks[handle] == nullptr) return 0;
    sat_model_free (sat_rack_take_model (e->racks[handle]));   // the one replaced last time
    sat_model* model = nullptr;
    if (head != nullptr)
    {
        // Warmed, with a spare: this takes many blocks, so it is for when nothing plays.
        model = sat_model_build (head, headLength, weights, count, e->sr, 1, message, room);
        if (model == nullptr) return 0;
    }
    if (! sat_rack_set_model (e->racks[handle], model)) { sat_model_free (model); return -1; }
    e->rackModels[handle] = model;
    return 1;
}

void sat_engine_rack_model_spare (sat_engine* e, int handle)
{
    if (e == nullptr || handle < 0 || handle >= SAT_ENGINE_MAX_RACKS || e->rackModels[handle] == nullptr) return;
    if (sat_rack_get (e->racks[handle], 5) >= 0.5) sat_model_refresh (e->rackModels[handle], nullptr, 0);
}
#endif

void sat_engine_rack_free (sat_engine* e, int handle)
{
    if (e == nullptr || handle < 0 || handle >= SAT_ENGINE_MAX_RACKS || e->racks[handle] == nullptr) return;
    for (SlotFade& f : e->slotFades)
        if (f.chain >= 0 && f.old.type == SAT_FX_RACK && f.old.rack == handle) e->endSlotFade (f);
    bool used = false;
    const auto drop = [&] (Chain& ch)
    {
        for (Slot& s : ch.slots)
            if (s.type == SAT_FX_RACK && s.rack == handle) { s = Slot(); used = true; }
    };
    for (Chain& ch : e->chains) drop (ch);
    drop (e->master);
    sat_rack_destroy (e->racks[handle]); // frees the models it holds
    e->racks[handle] = nullptr;
#ifdef SAT_RACK_WITH_MODEL
    e->rackModels[handle] = nullptr;
#endif
    if (used) e->alignPaths();
}

float* sat_engine_inst_source_alloc (sat_engine* e, int instrument, int slot, int channels, int frames, double sourceRate)
{
    return e != nullptr && instrument >= 0 && instrument < SAT_ENGINE_INSTRUMENTS
        ? sat_inst_source_alloc (e->insts[instrument], slot, channels, frames, sourceRate) : nullptr;
}

void sat_engine_inst_source_free (sat_engine* e, int instrument, int slot)
{
    if (e != nullptr && instrument >= 0 && instrument < SAT_ENGINE_INSTRUMENTS) sat_inst_source_free (e->insts[instrument], slot);
}

void sat_engine_source_free (sat_engine* e, int slot)
{
    if (e == nullptr || slot < 0 || slot >= SAT_ENGINE_MAX_SOURCES) return;
    Source& s = e->sources[slot];
    if (s.table != nullptr)
    {
        for (int i = 0; i < s.chunks; ++i) sat_engine_source_chunk_drop (e, slot, i);
        e->bytes -= (double) s.chunks * sizeof (Chunk*);
        delete[] s.table;
    }
    if (s.data != nullptr) e->bytes -= (double) s.channels * (double) s.frames * sizeof (float);
    delete[] s.data;
    s = Source();
}

int sat_engine_source_open (sat_engine* e, int slot, int channels, double frames)
{
    if (e == nullptr || slot < 0 || slot >= SAT_ENGINE_MAX_SOURCES || channels < 1 || channels > 2
        || ! (frames >= 1 && frames <= 2.0e9))
        return 0;
    sat_engine_source_free (e, slot);
    Source& s = e->sources[slot];
    const int chunks = (int) ((frames + kChunk - 1) / kChunk);
    s.table = e->make<Chunk*> ((size_t) chunks);
    if (s.table == nullptr) return 0;
    s.chunks = chunks;
    s.channels = channels;
    s.frames = (int64_t) frames;
    return 1;
}

void sat_engine_audio_budget (sat_engine* e, double bytes)
{
    if (e != nullptr && std::isfinite (bytes) && bytes >= 0) e->budget = bytes;
}

float* sat_engine_source_chunk (sat_engine* e, int slot, int index)
{
    if (e == nullptr || slot < 0 || slot >= SAT_ENGINE_MAX_SOURCES) return nullptr;
    Source& s = e->sources[slot];
    if (s.table == nullptr || index < 0 || index >= s.chunks) return nullptr;
    if (s.table[index] != nullptr) { s.table[index]->ready = false; return s.table[index]->data; }
    constexpr double size = 2.0 * kChunk * sizeof (float);
    if ((double) (e->chunkCount - e->freeCount + 1) * size > e->budget) return nullptr;
    Chunk* c = nullptr;
    if (e->freeCount > 0) c = e->freeChunks[--e->freeCount];
    else
    {
        if (e->chunkCount == e->chunkRoom)
        {
            const int room = std::max (64, e->chunkRoom * 2);
            Chunk** bigger = new (std::nothrow) Chunk*[(size_t) room];
            if (bigger == nullptr) return nullptr;
            std::copy (e->freeChunks, e->freeChunks + e->freeCount, bigger);
            delete[] e->freeChunks;
            e->freeChunks = bigger;
            e->chunkRoom = room;
        }
        c = new (std::nothrow) Chunk();
        if (c == nullptr) return nullptr;
        c->data = new (std::nothrow) float[2 * (size_t) kChunk]();
        if (c->data == nullptr) { delete c; return nullptr; }
        ++e->chunkCount;
        e->bytes += size;
    }
    c->ready = false;
    s.table[index] = c;
    return c->data;
}

void sat_engine_source_chunk_ready (sat_engine* e, int slot, int index)
{
    if (e == nullptr || slot < 0 || slot >= SAT_ENGINE_MAX_SOURCES) return;
    Source& s = e->sources[slot];
    if (s.table != nullptr && index >= 0 && index < s.chunks && s.table[index] != nullptr) s.table[index]->ready = true;
}

void sat_engine_source_chunk_drop (sat_engine* e, int slot, int index)
{
    if (e == nullptr || slot < 0 || slot >= SAT_ENGINE_MAX_SOURCES) return;
    Source& s = e->sources[slot];
    if (s.table == nullptr || index < 0 || index >= s.chunks || s.table[index] == nullptr) return;
    e->freeChunks[e->freeCount++] = s.table[index];
    s.table[index] = nullptr;
}

double sat_engine_audio_bytes (const sat_engine* e)
{
    return e != nullptr ? (double) (e->chunkCount - e->freeCount) * 2.0 * kChunk * sizeof (float) : 0.0;
}

double* sat_engine_env_alloc (sat_engine* e, int slot, int count)
{
    if (e == nullptr || slot < 0 || slot >= SAT_ENGINE_MAX_ENVELOPES || count < 1 || count > 1 << 20) return nullptr;
    sat_engine_env_free (e, slot);
    Envelope& v = e->envelopes[slot];
    v.points = new (std::nothrow) double[2 * (size_t) count]();
    if (v.points == nullptr) return nullptr;
    v.count = count;
    e->bytes += (double) count * 2 * sizeof (double);
    return v.points;
}

void sat_engine_env_free (sat_engine* e, int slot)
{
    if (e == nullptr || slot < 0 || slot >= SAT_ENGINE_MAX_ENVELOPES) return;
    Envelope& v = e->envelopes[slot];
    if (v.points != nullptr) e->bytes -= (double) v.count * 2 * sizeof (double);
    delete[] v.points;
    v = Envelope();
}

}
