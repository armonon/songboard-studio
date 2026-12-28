#pragma once
// Pitch trackers for the premier engine. No neural models, no JUCE.
//   LiveTracker       causal: one PitchFrame per millisecond.
//   LookaheadTracker  the same analysis, then a best path over the next ~150 ms (or a whole phrase).
// Both give the same frames for any block size. prepare() allocates; nothing else does.
#include "../Contract.h"
#include <algorithm>
#include <array>
#include <cmath>
#include <vector>

namespace sattari::premier::notes
{
/// One millisecond of analysis: the possible periods, best first is not implied.
struct Analysis
{
    static constexpr int kMax = 4;
    struct Candidate { double midi = kNone; double period = 0; float clarity = 0; int64_t sample = 0; };
    std::array<Candidate, kMax> cand {};
    int count = 0;
    int preferred = -1;          // the causal choice, -1 = unvoiced
    int64_t sample = 0;          // timestamp if unvoiced
    float level = 0;
    bool audible = false;
};

/// Is candidate i about two or three periods of a shorter candidate that is nearly as clear?
inline bool isMultiple (const Analysis& a, int i) noexcept
{
    for (int j = 0; j < a.count; ++j)
    {
        const double r = a.cand[(size_t) i].period / a.cand[(size_t) j].period;
        if (a.cand[(size_t) j].clarity > 0.85f && (std::abs (r / 2.0 - 1.0) < 0.06 || std::abs (r / 3.0 - 1.0) < 0.06))
            return true;
    }
    return false;
}

class Analyser
{
public:
    void prepare (double sampleRate, double minHz = 70.0, double maxHz = 1100.0, double referenceHz = 440.0)
    {
        sr = sampleRate > 0 ? sampleRate : 48000.0;
        lowHz = std::max (40.0, minHz);
        highHz = std::max (lowHz * 2.0, maxHz);
        ref = referenceHz > 0 ? referenceHz : 440.0;
        hop = std::max (1, (int) std::lround (sr * 0.001));
        dec = std::max (1, (int) std::lround (sr / 12000.0));
        dsr = sr / dec;
        maxLag = (int) std::ceil (sr / lowHz * 1.03);
        maxLagD = (int) std::ceil (dsr / lowHz * 1.03) + 1;
        minLagD = std::max (3, (int) std::floor (dsr / highHz * 0.97));
        size_t n = 1024;
        while (n < (size_t) (maxLag * 5)) n <<= 1;
        full.assign (n, 0.0f); raw.assign (n, 0.0f); low.assign (n, 0.0f);
        nsdf.assign ((size_t) maxLagD + 2, 0.0f);
        lin.assign (n, 0.0f);
        linD.assign ((size_t) (2 * maxLagD + 64), 0.0f);
        // two Butterworth sections (4th order), 2.8 kHz
        const double cut = std::min (2800.0, sr * 0.2);
        const double w = 2.0 * 3.14159265358979323846 * cut / sr;
        const double qs[2] = { 0.54119610, 1.30656296 };
        for (int s = 0; s < 2; ++s)
        {
            const double alpha = std::sin (w) / (2.0 * qs[s]), c = std::cos (w), a0 = 1.0 + alpha;
            bq[s] = { (1 - c) / 2 / a0, (1 - c) / a0, (1 - c) / 2 / a0, -2 * c / a0, (1 - alpha) / a0, 0, 0 };
        }
        filterDelay = (int) std::lround (2.613 / w);   // low-frequency group delay
        reset();
    }

    void reset() noexcept
    {
        std::fill (full.begin(), full.end(), 0.0f);
        std::fill (raw.begin(), raw.end(), 0.0f);
        std::fill (low.begin(), low.end(), 0.0f);
        for (auto& b : bq) b.z1 = b.z2 = 0;
        count = 0; countD = 0; phase = 0; toHop = hop;
        peak = 0; onset = -1; quiet = 0; lastPeriod = 0; lastStamp = 0; held = 0; heldAge = 0; heldFor = 0; wait = 0; waiting = 0;
    }

    /// Feed one sample. Returns true when `out` holds a new analysis.
    bool push (float x, Analysis& out) noexcept
    {
        if (! std::isfinite (x)) x = 0;
        double y = x;
        for (auto& b : bq)
        {
            const double v = b.b0 * y + b.z1;
            b.z1 = b.b1 * y - b.a1 * v + b.z2;
            b.z2 = b.b2 * y - b.a2 * v;
            y = v;
        }
        if (std::abs (y) < 1.0e-18) y = 0;
        const size_t mask = full.size() - 1;
        raw[(size_t) count & mask] = x;
        full[(size_t) count & mask] = (float) y;
        ++count;
        if (++phase == dec)
        {
            phase = 0;
            low[(size_t) countD & (low.size() - 1)] = (float) y;
            ++countD;
        }
        if (--toHop > 0) return false;
        toHop = hop;
        analyse (out);
        return true;
    }

    int hopSamples() const noexcept { return hop; }
    double sampleRate() const noexcept { return sr; }

private:
    static constexpr double kFar = 0.5;      // in octaves: further than this needs confirming
    static constexpr int kConfirmHops = 8;   // ...by this many readings in a row
    static constexpr int kHeldHops = 80;     // how long the last pitch is remembered
    struct Biquad { double b0, b1, b2, a1, a2, z1, z2; };

    void analyse (Analysis& out) noexcept
    {
        out = {};
        const size_t mask = full.size() - 1;
        // level over the last 4 ms decides onset and silence
        const int lw = std::min<int64_t> (count, (int64_t) (sr * 0.004));
        double e = 0;
        for (int i = 0; i < lw; ++i) { const double v = raw[(size_t) (count - 1 - i) & mask]; e += v * v; }
        const float level = (float) std::sqrt (e / std::max (1, lw));
        out.level = level;
        out.sample = stamp (count - hop / 2 - 1);
        peak = std::max ((double) level, peak * std::exp (-(double) hop / (3.0 * sr)));
        const double gate = std::max (3.0e-4, peak * 0.012);
        if (level < gate)
        {
            if (++quiet >= 8) { onset = -1; lastPeriod = 0; }
            if (++heldAge > kHeldHops) { held = 0; wait = 0; }
            return;
        }
        quiet = 0;
        if (onset < 0)
        {
            // walk back to the first sample above the gate
            int64_t i = count - 1;
            const int64_t stop = std::max<int64_t> (0, count - (int64_t) (sr * 0.006));
            int run = 0;
            while (i > stop && run < (int) (sr * 0.0005))
            {
                if (std::abs (raw[(size_t) i & mask]) < gate) ++run; else run = 0;
                --i;
            }
            onset = i + run;
        }
        out.audible = true;

        // ---- coarse search on the decimated signal ----
        const int64_t availD = std::min<int64_t> (countD, (count - onset) / dec + 1);
        const int minW = (int) (dsr * 0.0025);
        const int need = (int) std::min<int64_t> (availD, 2 * maxLagD + 32);
        const size_t maskD = low.size() - 1;
        for (int i = 0; i < need; ++i) linD[(size_t) i] = low[(size_t) (countD - need + i) & maskD];
        int top = 0;
        for (int tau = 1; tau <= maxLagD; ++tau)
        {
            const int w = std::min (std::max (tau, minW), need - tau);
            if (w < std::max (8, tau * 9 / 10)) break;
            float ac = 0, en = 0;
            const float* a = linD.data() + need - w;
            const float* b = a - tau;
            for (int i = 0; i < w; ++i) { ac += a[i] * b[i]; en += a[i] * a[i] + b[i] * b[i]; }
            nsdf[(size_t) tau] = en > 1.0e-12f ? 2.0f * ac / en : 0.0f;
            top = tau;
        }
        struct Peak { double lag; float value; };
        std::array<Peak, 24> peaks {};
        int np = 0;
        float best = 0;
        bool dipped = false;
        for (int tau = 2; tau < top; ++tau)
        {
            if (! dipped) { dipped = nsdf[(size_t) tau] < 0.35f; continue; }
            const float a = nsdf[(size_t) tau - 1], b = nsdf[(size_t) tau], c = nsdf[(size_t) tau + 1];
            if (tau >= minLagD && b > a && b >= c && b > 0.4f && np < (int) peaks.size())
            {
                const double d = a - 2.0 * b + c;
                const double off = std::abs (d) > 1.0e-9 ? 0.5 * (a - c) / d : 0.0;
                const float v = (float) (b - 0.25 * (a - c) * off);
                peaks[(size_t) np++] = { tau + off, v };
                best = std::max (best, v);
            }
        }
        if (np == 0) return;

        // shortest good lags first
        for (int i = 0; i < np && out.count < Analysis::kMax; ++i)
        {
            if (peaks[(size_t) i].value < 0.72f * best) continue;
            Analysis::Candidate c;
            if (refine (peaks[(size_t) i].lag * dec, c)) out.cand[(size_t) out.count++] = c;
        }
        if (out.count == 0) return;
        // Clearest wins, but a longer period must be clearly better than a shorter one
        // (two periods always look about as alike as one), and carrying on counts a little.
        int pick = -1;
        double top2 = -1.0;
        for (int i = 0; i < out.count; ++i)
        {
            const auto& c = out.cand[(size_t) i];
            double score = c.clarity - (isMultiple (out, i) ? 0.08 : 0.0);
            if (lastPeriod > 0 && std::abs (std::log2 (c.period / lastPeriod)) < 0.12) score += 0.04;
            if (score > top2) { top2 = score; pick = i; }
        }
        if (++heldAge > kHeldHops) { held = 0; wait = 0; }
        if (pick < 0) { lastPeriod = 0; return; }
        const auto& c = out.cand[(size_t) pick];
        const bool enough = (double) (count - onset - filterDelay) >= 2.05 * c.period;
        // a formant can look periodic in the first milliseconds: ask more of it until
        // even the longest period has had time to show itself
        const bool allSeen = (double) (count - onset) >= 2.0 * sr / lowHz;
        const bool good = enough && c.clarity >= (lastPeriod > 0 ? 0.55f : allSeen ? 0.72f : 0.86f);

        // A reading far from the pitch just sung (consonant, fry, period doubling, echo) has
        // to persist before it is believed. A real leap does, and destroys the old period.
        if (held > 0 && heldFor >= 2 && (double) (count - onset) > sr * 0.04
            && std::abs (std::log2 (c.period / held)) > kFar)
        {
            int old = -1;
            for (int i = 0; i < out.count; ++i)
                if (std::abs (std::log2 (out.cand[(size_t) i].period / held)) < 0.17
                    && out.cand[(size_t) i].clarity >= std::max (0.5f, c.clarity - 0.3f)
                    && (old < 0 || out.cand[(size_t) i].clarity > out.cand[(size_t) old].clarity))
                    old = i;
            if (wait > 0 && std::abs (std::log2 (c.period / waiting)) < 0.12) ++wait; else wait = 1;
            waiting = c.period;
            const double r = c.period / held, k = std::round (r);
            const bool doubled = old >= 0 && k >= 2 && std::abs (r / k - 1.0) < 0.1
                                 && out.cand[(size_t) old].clarity >= c.clarity - 0.2f;
            if (doubled || ! (good && c.clarity >= 0.7f && wait >= kConfirmHops))
            {
                if (old >= 0) { out.preferred = old; lastPeriod = out.cand[(size_t) old].period; held = lastPeriod; heldAge = 0; }
                else lastPeriod = 0;
                return;
            }
        }
        wait = 0;
        if (good)
        {
            out.preferred = pick;
            lastPeriod = c.period;
            heldFor = held > 0 && std::abs (std::log2 (c.period / held)) < 0.25 ? std::min (heldFor + 1, 1000) : 1;
            held = c.period; heldAge = 0;
            return;
        }
        lastPeriod = 0;
    }

    // normalised difference around a lag on the full-rate filtered signal
    bool refine (double lag, Analysis::Candidate& c) noexcept
    {
        const size_t mask = full.size() - 1;
        const int centre = (int) std::lround (lag);
        const int span = dec + 1;
        const int64_t avail = std::min<int64_t> (count - onset, (int64_t) full.size());
        int w = std::max (centre * 3 / 4, (int) (sr * 0.006));
        w = (int) std::min<int64_t> (w, avail - centre - span - 1);
        if (w < std::max (16, centre * 6 / 10)) return false;
        const int len = w + centre + span + 1;
        if (len > (int) full.size()) return false;
        for (int i = 0; i < len; ++i) lin[(size_t) i] = full[(size_t) (count - len + i) & mask];
        const float* a = lin.data() + len - w;
        std::array<float, 64> v {};
        const int lo = std::max (2, centre - span), hi = std::min (centre + span, lo + 62);
        int bi = -1;
        for (int tau = lo; tau <= hi; ++tau)
        {
            const float* b = a - tau;
            float ac = 0, en = 0;
            for (int i = 0; i < w; ++i) { ac += a[i] * b[i]; en += a[i] * a[i] + b[i] * b[i]; }
            v[(size_t) (tau - lo)] = en > 1.0e-12f ? 2.0f * ac / en : 0.0f;
            if (bi < 0 || v[(size_t) (tau - lo)] > v[(size_t) bi]) bi = tau - lo;
        }
        double l = lo + bi;
        float value = v[(size_t) bi];
        if (bi > 0 && bi < hi - lo)
        {
            const double p = v[(size_t) bi - 1], q = v[(size_t) bi], r = v[(size_t) bi + 1];
            const double d = p - 2 * q + r;
            if (std::abs (d) > 1.0e-12)
            {
                const double off = std::clamp (0.5 * (p - r) / d, -0.5, 0.5);
                l += off;
                value = (float) (q - 0.25 * (p - r) * off);
            }
        }
        const double hz = sr / l;
        if (hz < lowHz * 0.97 || hz > highHz * 1.03) return false;
        c.period = l;
        c.clarity = std::clamp (value, 0.0f, 1.0f);
        c.midi = 69.0 + 12.0 * std::log2 (hz / ref);
        c.sample = stamp (count - 1 - (int64_t) ((w + l) * 0.5));
        return true;
    }

    int64_t stamp (int64_t s) const noexcept { return std::max<int64_t> (0, s - filterDelay); }

    double sr = 48000, dsr = 12000, lowHz = 70, highHz = 1100, ref = 440, peak = 0, lastPeriod = 0;
    int hop = 48, dec = 4, maxLag = 700, maxLagD = 180, minLagD = 10, filterDelay = 7;
    double held = 0, waiting = 0;
    int heldAge = 0, heldFor = 0, wait = 0;
    int phase = 0, toHop = 48, quiet = 0;
    int64_t count = 0, countD = 0, onset = -1, lastStamp = 0;
    Biquad bq[2] {};
    std::vector<float> full, raw, low, nsdf, lin, linD;
};

inline PitchFrame toFrame (const Analysis& a, int chosen) noexcept
{
    PitchFrame f;
    f.level = a.level;
    f.sample = a.sample;
    if (chosen >= 0 && chosen < a.count)
    {
        const auto& c = a.cand[(size_t) chosen];
        f.sample = c.sample;
        f.midi = c.midi;
        f.confidence = c.clarity;
        f.voicing = std::clamp ((c.clarity - 0.5f) / 0.4f, 0.0f, 1.0f);
    }
    return f;
}

/// Causal tracker.
class LiveTracker
{
public:
    void prepare (double sampleRate, double minHz = 70.0, double maxHz = 1100.0, double referenceHz = 440.0)
    { analyser.prepare (sampleRate, minHz, maxHz, referenceHz); reset(); }
    void reset() noexcept { analyser.reset(); last = 0; }

    /// Calls sink(const PitchFrame&) for every hop completed inside this block.
    template <class Sink> void process (const float* in, int numSamples, Sink&& sink) noexcept
    {
        Analysis a;
        for (int i = 0; i < numSamples; ++i)
            if (analyser.push (in[i], a))
            {
                auto f = toFrame (a, a.preferred);
                f.sample = last = std::max (last, f.sample);
                sink (f);
            }
    }

private:
    Analyser analyser;
    int64_t last = 0;
};

/// Look-ahead tracker: a fixed-lag best path through the candidates.
/// Its lag ADDS to the decider's: 30 ms here plus kLookaheadMs there is the ~150 ms form.
class LookaheadTracker
{
public:
    /// lookaheadMs <= 0 keeps the whole take (give maxSeconds) and emits on flush().
    void prepare (double sampleRate, double lookaheadMs = 30.0, double minHz = 70.0, double maxHz = 1100.0,
                  double referenceHz = 440.0, double maxSeconds = 30.0)
    {
        analyser.prepare (sampleRate, minHz, maxHz, referenceHz);
        whole = lookaheadMs <= 0;
        lag = whole ? 0 : std::max (1, (int) std::lround (lookaheadMs * 0.001 * analyser.sampleRate() / analyser.hopSamples()));
        const size_t cap = whole ? (size_t) (maxSeconds * analyser.sampleRate() / analyser.hopSamples()) + 16
                                 : (size_t) lag + 2;
        ring.assign (cap, {});
        reset();
    }
    void reset() noexcept { analyser.reset(); head = tail = 0; last = 0; cost.fill (0); }

    template <class Sink> void process (const float* in, int numSamples, Sink&& sink) noexcept
    {
        Analysis a;
        for (int i = 0; i < numSamples; ++i)
            if (analyser.push (in[i], a))
            {
                add (a);
                if (! whole && head - tail > lag) emit (tail, sink);
                else if (whole && head - tail >= (int64_t) ring.size() - 1) flush (sink);
            }
    }

    template <class Sink> void flush (Sink&& sink) noexcept
    {
        if (head == tail) return;
        // one trace back over everything held
        int s = bestState (head - 1);
        for (int64_t k = head - 1; k >= tail; --k)
        {
            at (k).out = (int8_t) s;
            s = at (k).back[(size_t) s];
        }
        while (tail < head) { send (at (tail), at (tail).out, sink); ++tail; }
    }

private:
    static constexpr int kStates = Analysis::kMax + 1;   // last state = unvoiced
    struct Step { Analysis a; std::array<int8_t, kStates> back {}; int8_t out = Analysis::kMax; };

    Step& at (int64_t k) noexcept { return ring[(size_t) (k % (int64_t) ring.size())]; }

    void add (const Analysis& a) noexcept
    {
        Step& s = at (head);
        s.a = a;
        std::array<double, kStates> local;
        local.fill (1.0e9);
        for (int i = 0; i < a.count; ++i)
            local[(size_t) i] = 1.0 - a.cand[(size_t) i].clarity + (isMultiple (a, i) ? 0.08 : 0.0);
        // the causal reading has already refused what did not persist: lean on it
        if (a.preferred >= 0) local[(size_t) a.preferred] -= 0.2;
        local[Analysis::kMax] = a.audible && a.count > 0 ? 0.32 : 0.02;
        std::array<double, kStates> next;
        const Step* prev = head > 0 ? &at (head - 1) : nullptr;
        for (int j = 0; j < kStates; ++j)
        {
            double bestCost = 1.0e9;
            int from = Analysis::kMax;
            for (int i = 0; i < kStates && prev != nullptr; ++i)
            {
                double t = 0;
                if ((i == Analysis::kMax) != (j == Analysis::kMax)) t = 0.12;
                else if (i != Analysis::kMax && i < prev->a.count && j < a.count)
                    t = std::min (1.5, 1.6 * std::abs (std::log2 (a.cand[(size_t) j].period / prev->a.cand[(size_t) i].period)));
                const double v = cost[(size_t) i] + t;
                if (v < bestCost) { bestCost = v; from = i; }
            }
            if (prev == nullptr) bestCost = 0;
            next[(size_t) j] = bestCost + local[(size_t) j];
            s.back[(size_t) j] = (int8_t) from;
        }
        const double m = *std::min_element (next.begin(), next.end());
        for (int j = 0; j < kStates; ++j) cost[(size_t) j] = next[(size_t) j] - m;
        ++head;
    }

    int bestState (int64_t) const noexcept
    {
        return (int) (std::min_element (cost.begin(), cost.end()) - cost.begin());
    }

    template <class Sink> void emit (int64_t k, Sink&& sink) noexcept
    {
        int s = bestState (head - 1);
        for (int64_t i = head - 1; i > k; --i) s = at (i).back[(size_t) s];
        send (at (k), s, sink);
        ++tail;
    }

    template <class Sink> void send (const Step& st, int s, Sink&& sink) noexcept
    {
        auto f = toFrame (st.a, s == Analysis::kMax ? -1 : s);
        f.sample = last = std::max (last, f.sample);
        sink (f);
    }

    Analyser analyser;
    std::vector<Step> ring;
    std::array<double, kStates> cost {};
    int64_t head = 0, tail = 0, last = 0;
    int lag = 150;
    bool whole = false;
};
}
