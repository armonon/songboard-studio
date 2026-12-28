// True peak, the look-ahead limiter and the loudness meter. Ported from the desktop
// application's TruePeak.h, MasterLimiter.h and LoudnessMeter.h
// (StemDeck-iPhone/plugins/stemdeck/src, commit ef8cd3e3), with the JUCE types taken out.
// The sums are unchanged.
//
// Added to the limiter: an input gain, a release control, and a ceiling that can move while
// running (each sample keeps the ceiling that was set when it came in).
#pragma once

#include "fx_common.h"

namespace satfx
{

// ------------------------------------------------------------------------- true peak

// ITU-R BS.1770-4 Annex 2: 4x oversampling with a 64-taps-per-phase Kaiser sinc.
class TruePeakOversampler
{
public:
    static constexpr int kTaps = 64, kLatency = kTaps / 2, kPhases = 4;

    TruePeakOversampler() noexcept { reset(); }
    void reset() noexcept { history.fill (0.0f); write = 0; }

    // Returns the largest magnitude among the four points at n - kLatency + k/4.
    float push (float x) noexcept
    {
        write = (write + 1) & (kTaps - 1);
        history[(size_t) write] = history[(size_t) (write + kTaps)] = x;
        const float* h = history.data() + write + 1;
        const auto& c = coefficients();
        float peak = std::abs (h[kTaps - 1 - kLatency]);
        for (int k = 1; k < kPhases; ++k)
        {
            const float* ck = c[(size_t) k].data();
            float a = 0.0f;
            for (int m = 0; m < kTaps; ++m) a += h[m] * ck[m];
            peak = std::max (peak, std::abs (a));
        }
        return peak;
    }

    using Table = std::array<std::array<float, kTaps>, kPhases>;
    static const Table& coefficients() noexcept    // built on first use; prepare() touches it
    {
        static const Table table = []
        {
            Table t {};
            const double beta = 8.0;
            auto bessel = [] (double x) { double s = 1.0, term = 1.0; for (int i = 1; i < 50; ++i) { term *= (x / 2.0) / i; s += term * term; } return s; };
            const double norm = bessel (beta);
            for (int k = 0; k < kPhases; ++k)
            {
                const double f = (double) k / kPhases;
                double sum = 0.0;
                std::array<double, kTaps> c {};
                for (int m = 0; m < kTaps; ++m)
                {
                    const int j = kTaps - 1 - m;
                    const double tau = (double) j - kLatency + f;
                    const double r = tau / (double) kLatency;
                    const double w = std::abs (r) < 1.0 ? bessel (beta * std::sqrt (1.0 - r * r)) / norm : 0.0;
                    const double s = tau == 0.0 ? 1.0 : std::sin (kPi * tau) / (kPi * tau);
                    c[(size_t) m] = s * w;
                    sum += c[(size_t) m];
                }
                for (int m = 0; m < kTaps; ++m) t[(size_t) k][(size_t) m] = (float) (c[(size_t) m] / sum);
            }
            return t;
        }();
        return table;
    }

private:
    std::array<float, 2 * kTaps> history {};
    int write = 0;
};

// ------------------------------------------------------------------------- limiter

namespace limdef
{
enum { kCeiling, kGain, kRelease, kStrict, kCount };

inline const Param params[] = {
    { "ceiling", "Ceiling (true peak)", "dB", -24, 0, -1 },
    { "gain", "Input gain", "dB", 0, 24, 0 },
    { "release", "Release", "ms", 20, 1000, 180, kFloat, nullptr, true },
    // Off: the desktop application's limiter. On: aims 0.7 dB under the ceiling, so that a finer
    // meter than the standard 4x one also reads at or under it.
    { "strict", "Stricter true peak", "", 0, 1, 0, kToggle },
};
static_assert (sizeof (params) / sizeof (params[0]) == kCount);

inline const Preset presets[] = {
    { "Safety", "ceiling=-1" },
    { "Streaming", "ceiling=-1,gain=4" },
    { "Loud", "ceiling=-1,gain=9,release=120" },
    { "Very loud", "ceiling=-0.8,gain=14,release=90" },
};
}

class Limiter : public FxBase<Limiter>
{
public:
    static constexpr float kTruePeakMargin = 0.99655f;     // aim 0.03 dB under
    // -0.7 dB. The worst case measured (white noise far over) reads 0.64 dB high at 16x; looking
    // at 8x instead of 4x did not change that, the 64-tap filter near half the rate sets it.
    static constexpr float kStrictMargin = 0.92257f;

    explicit Limiter (const TypeInfo& i) : FxBase (i) {}

    static int attackFor (double rate) noexcept { return std::max (8, (int) std::lround (rate * 0.002)); }
    int latency() const noexcept override { return TruePeakOversampler::kLatency + attackFor (sr) - 1; }

    void onPrepare() override
    {
        TruePeakOversampler::coefficients();
        attack = attackFor (sr);
        window = attack + (int) std::lround (sr * 0.030);
        const size_t n = (size_t) latency() + 1;
        for (auto& d : delay) d.assign (n, 0.0f);
        ceilings.assign (n, 1.0f);
        box.assign ((size_t) attack, 1.0);
        dequeValue.assign ((size_t) window + 1, 1.0f);
        dequeIndex.assign ((size_t) window + 1, 0);
    }

    void onReset() noexcept override
    {
        for (auto& t : tp) t.reset();
        for (auto& d : delay) std::fill (d.begin(), d.end(), 0.0f);
        std::fill (ceilings.begin(), ceilings.end(), (float) dbToGain (goal (limdef::kCeiling)));
        std::fill (box.begin(), box.end(), 1.0);
        delayWrite = boxWrite = dqHead = dqTail = 0;
        boxSum = attack;
        index = 0;
        previousInterval = 0.0f;
        freeGain = 1.0;
        lowest = 1.0f;
        clipped = 0;
    }

    void update() noexcept
    {
        using namespace limdef;
        ceiling = (float) dbToGain (goal (kCeiling));
        drive = (float) dbToGain (v (kGain));
        releaseStep = 1.0 - std::exp (-1.0 / (sr * v (kRelease) * 0.001));
        margin = goal (kStrict) > 0.5f ? kStrictMargin : kTruePeakMargin;
    }

    void tick (float& l, float& r) noexcept
    {
        const float in[2] { l * drive, r * drive };
        float interval = 0.0f;
        for (int c = 0; c < 2; ++c) interval = std::max (interval, tp[(size_t) c].push (in[c]));
        const float around = std::max (interval, previousInterval);
        previousInterval = interval;
        const float aim = ceiling * margin;
        const float need = around > aim ? aim / around : 1.0f;

        // Lowest need over the attack and hold window (a queue that stays rising).
        while (dqTail != dqHead && dequeValue[(size_t) prev (dqTail)] >= need) dqTail = prev (dqTail);
        dequeValue[(size_t) dqTail] = need;
        dequeIndex[(size_t) dqTail] = index;
        dqTail = next (dqTail);
        while (dequeIndex[(size_t) dqHead] <= index - window) dqHead = next (dqHead);
        const double held = dequeValue[(size_t) dqHead];
        ++index;

        // Release, then the attack ramp (moving mean).
        freeGain = std::min (held, freeGain + releaseStep * (1.0 - freeGain));
        if (freeGain > 0.999999) freeGain = std::min (held, 1.0);
        boxSum += freeGain - box[(size_t) boxWrite];
        box[(size_t) boxWrite] = freeGain;
        boxWrite = boxWrite + 1 == attack ? 0 : boxWrite + 1;
        float gain = (float) (boxSum / attack);
        if (gain > 1.0f || (boxSum >= (double) attack - 1.0e-9 && held >= 1.0)) gain = 1.0f;
        lowest = std::min (gain, lowest + 0.00005f);

        const int read = delayWrite + 1 == (int) delay[0].size() ? 0 : delayWrite + 1;
        ceilings[(size_t) delayWrite] = ceiling;
        // The attack ramp can end up to `latency` samples after a sample came in, so the
        // guard uses that sample's own ceiling.
        const float limit = ceilings[(size_t) read];
        float out[2];
        for (int c = 0; c < 2; ++c)
        {
            auto& d = delay[(size_t) c];
            d[(size_t) delayWrite] = in[c];
            float y = d[(size_t) read] * gain;
            if (y > limit || y < -limit)
            {
                if (std::abs (y) > limit * 1.000115f) ++clipped;
                y = std::max (-limit, std::min (limit, y));
            }
            out[c] = y;
        }
        delayWrite = read;
        l = out[0];
        r = out[1];
    }

    double reading (int i) const noexcept override
    {
        if (i == 0) return -gainToDb (lowest);      // dB of reduction, falling back slowly
        if (i == 1) return (double) clipped;        // samples the last-resort clip touched
        return 0.0;
    }

private:
    int next (int i) const noexcept { return i + 1 == (int) dequeValue.size() ? 0 : i + 1; }
    int prev (int i) const noexcept { return i == 0 ? (int) dequeValue.size() - 1 : i - 1; }

    std::array<TruePeakOversampler, 2> tp {};
    std::array<std::vector<float>, 2> delay;
    std::vector<float> ceilings, dequeValue;
    std::vector<double> box;
    std::vector<std::int64_t> dequeIndex;
    int attack = 96, window = 1536, delayWrite = 0, boxWrite = 0, dqHead = 0, dqTail = 0;
    std::int64_t index = 0, clipped = 0;
    double releaseStep = 0.0001, boxSum = 96.0, freeGain = 1.0;
    float ceiling = 0.891f, drive = 1.0f, previousInterval = 0.0f, lowest = 1.0f;
    float margin = kTruePeakMargin;
};

// ------------------------------------------------------------------------- loudness

struct KWeighting
{
    double pb[3] {}, pa[3] { 1.0, 0.0, 0.0 }, rb[3] { 1.0, -2.0, 1.0 }, ra[3] { 1.0, 0.0, 0.0 };

    static KWeighting forRate (double sr) noexcept
    {
        KWeighting k;
        double f0 = 1681.974450955533, G = 3.999843853973347, Q = 0.7071752369554196;
        double K = std::tan (kPi * f0 / sr);
        const double Vh = std::pow (10.0, G / 20.0), Vb = std::pow (Vh, 0.4996667741545416);
        double a0 = 1.0 + K / Q + K * K;
        k.pb[0] = (Vh + Vb * K / Q + K * K) / a0;
        k.pb[1] = 2.0 * (K * K - Vh) / a0;
        k.pb[2] = (Vh - Vb * K / Q + K * K) / a0;
        k.pa[1] = 2.0 * (K * K - 1.0) / a0;
        k.pa[2] = (1.0 - K / Q + K * K) / a0;
        f0 = 38.13547087602444;
        Q = 0.5003270373238773;
        K = std::tan (kPi * f0 / sr);
        a0 = 1.0 + K / Q + K * K;
        k.ra[1] = 2.0 * (K * K - 1.0) / a0;
        k.ra[2] = (1.0 - K / Q + K * K) / a0;
        return k;
    }
};

// ITU-R BS.1770-4 and EBU R128 (Tech 3341 / 3342). Momentary 400 ms, short-term 3 s, both
// every 100 ms; integrated and loudness range from 0.01 LU histograms, so memory is fixed.
class LoudnessAnalyzer
{
public:
    static constexpr double kSilent = -300.0;

    void prepare (double sampleRate)
    {
        sr = sampleRate;
        k = KWeighting::forRate (sr);
        hop = std::max (1, (int) std::lround (0.1 * sr));
        gating.assign ((size_t) kBins, {});
        shortTermBins.assign ((size_t) kBins, {});
        TruePeakOversampler::coefficients();
        reset();
    }

    void reset() noexcept
    {
        for (auto& f : filt) f = {};
        for (auto& t : tp) t.reset();
        std::fill (gating.begin(), gating.end(), Bin {});
        std::fill (shortTermBins.begin(), shortTermBins.end(), Bin {});
        hops.fill (0.0);
        hopCount = hopWrite = filled = 0;
        acc = 0.0;
        momentaryZ = shortTermZ = -1.0;
        maxMomentary = maxShortTerm = kSilent;
        truePeak = samplePeak = 0.0f;
    }

    void push (float l, float r) noexcept
    {
        const float x[2] { l, r };
        double z = 0.0;
        for (int c = 0; c < 2; ++c)
        {
            const double y = filt[(size_t) c].run (k, (double) x[c]);
            z += y * y;
            truePeak = std::max (truePeak, tp[(size_t) c].push (x[c]));
            samplePeak = std::max (samplePeak, std::abs (x[c]));
        }
        acc += z;
        if (++filled >= hop) endHop();
    }

    // Offline only: push the true-peak interpolator's last samples through.
    void finish() noexcept
    {
        for (int i = 0; i < TruePeakOversampler::kLatency + 1; ++i)
            for (int c = 0; c < 2; ++c)
                truePeak = std::max (truePeak, tp[(size_t) c].push (0.0f));
    }

    double momentary() const noexcept { return momentaryZ < 0.0 ? kSilent : lufs (momentaryZ); }
    double shortTerm() const noexcept { return shortTermZ < 0.0 ? kSilent : lufs (shortTermZ); }
    double maxMomentaryLufs() const noexcept { return maxMomentary; }
    double maxShortTermLufs() const noexcept { return maxShortTerm; }
    double truePeakDb() const noexcept { return peakDb (truePeak); }
    double samplePeakDb() const noexcept { return peakDb (samplePeak); }

    double integrated() const noexcept
    {
        double sum = 0.0, n = 0.0;
        for (const auto& b : gating) { sum += b.energy; n += b.count; }
        if (n <= 0.0) return kSilent;
        const double relative = lufs (sum / n) - 10.0;
        sum = 0.0;
        n = 0.0;
        for (int i = std::max (0, binFor (relative)); i < kBins; ++i)
            if (binCentre (i) >= relative) { sum += gating[(size_t) i].energy; n += gating[(size_t) i].count; }
        return n > 0.0 ? lufs (sum / n) : kSilent;
    }

    double range() const noexcept
    {
        double sum = 0.0, n = 0.0;
        for (const auto& b : shortTermBins) { sum += b.energy; n += b.count; }
        if (n <= 0.0) return 0.0;
        const double relative = lufs (sum / n) - 20.0;
        double total = 0.0;
        for (int i = 0; i < kBins; ++i) if (binCentre (i) >= relative) total += shortTermBins[(size_t) i].count;
        if (total <= 0.0) return 0.0;
        auto percentile = [&] (double p)
        {
            const double want = p * total;
            double seen = 0.0;
            for (int i = 0; i < kBins; ++i)
                if (binCentre (i) >= relative && (seen += shortTermBins[(size_t) i].count) >= want) return binCentre (i);
            return binCentre (kBins - 1);
        };
        return std::max (0.0, percentile (0.95) - percentile (0.10));
    }

private:
    struct Filter
    {
        double p1 = 0, p2 = 0, r1 = 0, r2 = 0;
        double run (const KWeighting& kw, double x) noexcept
        {
            const double y = kw.pb[0] * x + p1;
            p1 = flush (kw.pb[1] * x - kw.pa[1] * y + p2);
            p2 = flush (kw.pb[2] * x - kw.pa[2] * y);
            const double w = kw.rb[0] * y + r1;
            r1 = flush (kw.rb[1] * y - kw.ra[1] * w + r2);
            r2 = flush (kw.rb[2] * y - kw.ra[2] * w);
            return w;
        }
    };
    struct Bin { double energy = 0.0, count = 0.0; };

    static constexpr double kFloor = -70.0, kTop = 10.0, kWidth = 0.01;
    static constexpr int kBins = (int) ((kTop - kFloor) / kWidth);
    static constexpr int kMomentaryHops = 4, kShortTermHops = 30;

    static double lufs (double z) noexcept { return z > 0.0 ? -0.691 + 10.0 * std::log10 (z) : kSilent; }
    static double peakDb (float v) noexcept { return v > 0.0f ? 20.0 * std::log10 ((double) v) : kSilent; }
    static int binFor (double l) noexcept { return (int) std::floor ((l - kFloor) / kWidth); }
    static double binCentre (int i) noexcept { return kFloor + ((double) i + 0.5) * kWidth; }

    static void add (std::vector<Bin>& bins, double z) noexcept
    {
        const double l = lufs (z);
        if (l < kFloor) return;
        auto& b = bins[(size_t) std::max (0, std::min (kBins - 1, binFor (l)))];
        b.energy += z;
        b.count += 1.0;
    }

    void endHop() noexcept
    {
        hops[(size_t) hopWrite] = acc;
        hopWrite = (hopWrite + 1) % kShortTermHops;
        hopCount = std::min (kShortTermHops, hopCount + 1);
        acc = 0.0;
        filled = 0;
        auto meanOfLast = [this] (int count)
        {
            double s = 0.0;
            for (int j = 1; j <= count; ++j) s += hops[(size_t) ((hopWrite - j + kShortTermHops) % kShortTermHops)];
            return s / ((double) count * hop);
        };
        if (hopCount >= kMomentaryHops)
        {
            momentaryZ = meanOfLast (kMomentaryHops);
            maxMomentary = std::max (maxMomentary, lufs (momentaryZ));
            add (gating, momentaryZ);
        }
        if (hopCount >= kShortTermHops)
        {
            shortTermZ = meanOfLast (kShortTermHops);
            maxShortTerm = std::max (maxShortTerm, lufs (shortTermZ));
            add (shortTermBins, shortTermZ);
        }
    }

    double sr = 48000.0;
    KWeighting k;
    int hop = 4800, filled = 0, hopCount = 0, hopWrite = 0;
    double acc = 0.0, momentaryZ = -1.0, shortTermZ = -1.0;
    double maxMomentary = kSilent, maxShortTerm = kSilent;
    std::array<Filter, 2> filt {};
    std::array<TruePeakOversampler, 2> tp {};
    std::array<double, kShortTermHops> hops {};
    std::vector<Bin> gating, shortTermBins;
    float truePeak = 0.0f, samplePeak = 0.0f;
};

namespace louddef
{
// A meter has no controls. One entry keeps the table shape; it does nothing.
inline const Param params[] = { { "unused", "Unused", "", 0, 1, 0 } };
inline const Preset presets[] = { { "Meter", "" } };
}

class Loudness : public FxBase<Loudness>
{
public:
    explicit Loudness (const TypeInfo& i) : FxBase (i) {}
    void onPrepare() override { meter.prepare (sr); }
    void onReset() noexcept override { meter.reset(); }
    void update() noexcept {}
    void tick (float& l, float& r) noexcept { meter.push (l, r); }

    double reading (int i) const noexcept override
    {
        switch (i)
        {
            case 0: return meter.momentary();
            case 1: return meter.shortTerm();
            case 2: return meter.integrated();
            case 3: return meter.range();
            case 4: return meter.truePeakDb();
            case 5: return meter.maxMomentaryLufs();
            case 6: return meter.maxShortTermLufs();
            case 7: return meter.samplePeakDb();
            default: return 0.0;
        }
    }

    LoudnessAnalyzer meter;
};

} // namespace satfx
