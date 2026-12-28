// Native checks of the guitar amp and cabinet (chat C2). Every signal here is generated: none
// is a recording of a guitar, and nothing was listened to. Prints every number it judges.
//
//   amp_check            all checks
//   amp_check cost       only the block times (run it on a quiet machine)
#include "amp_api.h"
#include "amp_oversample.h"
#include "amp_signals.h"
#include "amp_tonestack.h"

#include <algorithm>
#include <chrono>
#include <complex>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <new>
#include <vector>

static long gAllocations = 0;
static bool gCounting = false;
void* operator new (std::size_t n) { if (gCounting) ++gAllocations; if (void* p = std::malloc (n ? n : 1)) return p; std::abort(); }
void* operator new[] (std::size_t n) { return operator new (n); }
void* operator new (std::size_t n, const std::nothrow_t&) noexcept { if (gCounting) ++gAllocations; return std::malloc (n ? n : 1); }
void operator delete (void* p) noexcept { std::free (p); }
void operator delete[] (void* p) noexcept { std::free (p); }
void operator delete (void* p, std::size_t) noexcept { std::free (p); }
void operator delete[] (void* p, std::size_t) noexcept { std::free (p); }

namespace
{
using cd = std::complex<double>;
const double kPi = 3.14159265358979323846;
int fails = 0, passes = 0;

template <typename... A>
void check (bool ok, const char* format, A... args)
{
    char b[500];
    std::snprintf (b, sizeof b, format, args...);
    std::printf ("  %s  %s\n", ok ? "OK  " : "FAIL", b);
    ok ? ++passes : ++fails;
}
double db (double g) { return g > 1e-15 ? 20.0 * std::log10 (g) : -300.0; }

enum { kVoice, kGain, kBass, kMiddle, kTreble, kBright, kAmpOut };
enum { kCabType, kMic, kLowCut, kHighCut, kCabOut };
const char* const kVoices[] = { "Clean", "Crunch", "Lead", "Bass" };
const char* const kCabs[] = { "Small open", "Two speakers", "Big closed", "Bass" };
const double kPresetGain[] = { 4, 5, 6, 4 };

struct Unit
{
    sat_amp* h;
    Unit (int type, double sr) : h (sat_amp_create (type)) { sat_amp_prepare (h, sr, 4096); }
    ~Unit() { sat_amp_destroy (h); }
    Unit (const Unit&) = delete;
    void set (int id, double v) { sat_amp_set_param (h, id, v); }
    // Mono in, the left side out, in blocks of `block`.
    std::vector<float> run (const std::vector<float>& in, int block = 128)
    {
        std::vector<float> l (in.size()), r (in.size());
        for (size_t at = 0; at < in.size(); at += (size_t) block)
        {
            const int n = (int) std::min ((size_t) block, in.size() - at);
            sat_amp_process (h, in.data() + at, in.data() + at, l.data() + at, r.data() + at, n);
        }
        same = l == r;
        return l;
    }
    bool same = true;
};

void fft (std::vector<cd>& a)
{
    const size_t n = a.size();
    for (size_t i = 1, j = 0; i < n; ++i)
    {
        size_t bit = n >> 1;
        for (; j & bit; bit >>= 1) j ^= bit;
        j ^= bit;
        if (i < j) std::swap (a[i], a[j]);
    }
    for (size_t len = 2; len <= n; len <<= 1)
    {
        const cd w = std::polar (1.0, -2.0 * kPi / (double) len);
        for (size_t i = 0; i < n; i += len)
        {
            cd x = 1.0;
            for (size_t k = 0; k < len / 2; ++k, x *= w)
            {
                const cd u = a[i + k], t = a[i + k + len / 2] * x;
                a[i + k] = u + t;
                a[i + k + len / 2] = u - t;
            }
        }
    }
}

double bessel0 (double x)
{
    double sum = 1.0, term = 1.0;
    for (int i = 1; i < 200; ++i) { term *= (x / 2.0) / i; sum += term * term; if (term * term < 1e-20 * sum) break; }
    return sum;
}

// Magnitude of a response at one frequency from its impulse response.
double gainAt (const std::vector<double>& h, double hz, double sr)
{
    cd sum = 0.0;
    for (size_t n = 0; n < h.size(); ++n) sum += h[n] * std::polar (1.0, -2.0 * kPi * hz * (double) n / sr);
    return std::abs (sum);
}

// ------------------------------------------------------------- the module rules
void rules (int type, const char* name, double sr)
{
    std::printf ("%s at %.0f Hz: the rules every module keeps\n", name, sr);
    const std::vector<float> in = ampsig::guitar (sr, 3.0);
    const auto setUp = [type] (Unit& u)
    {
        if (type == SAT_AMP_AMP) { u.set (kVoice, 2); u.set (kGain, 7); u.set (kTreble, 7); }
        else { u.set (kCabType, 2); u.set (kMic, 0.6); u.set (kLowCut, 80); }
    };
    std::vector<float> reference;
    {
        Unit u (type, sr);
        setUp (u);
        reference = u.run (in);
    }
    {
        // Counting only the audio calls: a fresh unit, buffers made first.
        Unit u (type, sr);
        setUp (u);
        std::vector<float> l (in.size()), r (in.size());
        gAllocations = 0;
        gCounting = true;
        for (int pass = 0; pass < 3; ++pass)
            for (size_t at = 0; at + 128 <= in.size(); at += 128)
            {
                if ((at / 128) % 50 == 0) { sat_amp_set_param (u.h, 0, (double) ((at / 6400) % 4)); sat_amp_set_param (u.h, 1, (double) ((at / 640) % 10) / (type == SAT_AMP_AMP ? 1.0 : 10.0)); }
                sat_amp_process (u.h, in.data() + at, in.data() + at, l.data() + at, r.data() + at, 128);
            }
        sat_amp_reset (u.h);
        gCounting = false;
        check (gAllocations == 0, "no allocation in %d blocks with controls moving and reset (counted %ld)", (int) (3 * in.size() / 128), gAllocations);
    }
    double energy = 0.0;
    for (float x : reference) energy += (double) x * x;
    check (energy > 1.0, "the output is not silent (energy %.1f)", energy);
    for (int block : { 1, 64, 333, 512, 4096 })
    {
        Unit u (type, sr);
        setUp (u);
        const std::vector<float> out = u.run (in, block);
        size_t wrong = 0;
        for (size_t i = 0; i < out.size(); ++i) wrong += out[i] != reference[i];
        check (wrong == 0 && u.same, "blocks of %d give the same samples as blocks of 128, both sides equal (different samples: %zu)", block, wrong);
    }
    {
        Unit u (type, sr);
        setUp (u);
        u.run (in);
        sat_amp_reset (u.h);
        const std::vector<float> again = u.run (in);
        check (again == reference, "%s", "after reset the output equals a fresh instance");
    }
    {
        Unit u (type, sr);
        setUp (u);
        sat_amp_set_bypass (u.h, 1);
        const std::vector<float> out = u.run (in);
        const int late = sat_amp_latency (u.h);
        size_t wrong = 0;
        for (size_t i = (size_t) late; i < out.size(); ++i) wrong += out[i] != in[i - (size_t) late];
        check (wrong == 0, "bypassed, the output is the input %d samples later, bit for bit", late);
    }
    {
        Unit u (type, sr);
        setUp (u);
        std::vector<float> bad = in;
        bad[1000] = std::nanf ("");
        bad[1001] = INFINITY;
        bad[1002] = -INFINITY;
        const std::vector<float> out = u.run (bad);
        bool finite = true;
        for (float x : out) finite = finite && std::isfinite (x);
        double tail = 0.0, want = 0.0;
        for (size_t i = out.size() - 48000 / 2; i < out.size(); ++i) { tail += std::abs (out[i] - reference[i]); want += std::abs (reference[i]); }
        check (finite && tail < 1e-3 * want, "NaN and infinity in the input do not stick (late difference %.2e of %.2e)", tail, want);
    }
}

// ------------------------------------------------------------- latency
void latency (double sr)
{
    std::printf ("Latency at %.0f Hz\n", sr);
    satamp::Oversampler os;
    os.prepare();
    std::vector<double> h (256);
    for (size_t n = 0; n < h.size(); ++n) h[n] = os.run (n == 0 ? 1.0f : 0.0f, [] (float u) { return u; });
    size_t peak = 0;
    double asymmetry = 0.0;
    for (size_t n = 0; n < h.size(); ++n) if (std::abs (h[n]) > std::abs (h[peak])) peak = n;
    for (size_t k = 1; k <= 30; ++k) asymmetry = std::max (asymmetry, std::abs (h[peak + k] - h[peak - k]));
    check (peak == 32 && asymmetry < 1e-6, "the oversampler alone: impulse peaks at sample %zu and is symmetric about it (%.1e)", peak, asymmetry);
    check (std::abs (db (gainAt (h, 1000, sr))) < 0.01 && std::abs (db (gainAt (h, 0.3 * sr, sr))) < 0.1,
           "the oversampler alone: %.4f dB at 1 kHz, %.3f dB at 0.3 of the rate (%.0f Hz), %.1f dB at 0.45",
           db (gainAt (h, 1000, sr)), db (gainAt (h, 0.3 * sr, sr)), 0.3 * sr, db (gainAt (h, 0.45 * sr, sr)));
    Unit amp (SAT_AMP_AMP, sr), cab (SAT_AMP_CABINET, sr);
    check (sat_amp_latency (amp.h) == 32, "the amp reports %d samples (%.3f ms)", sat_amp_latency (amp.h), 1000.0 * sat_amp_latency (amp.h) / sr);
    // The amp at a low level is nearly linear: where does a click come out?
    amp.set (kVoice, 0);
    amp.set (kGain, 0);
    std::vector<float> click ((size_t) sr / 10, 0.0f);
    click[100] = 0.001f;
    const std::vector<float> out = amp.run (click);
    size_t first = 0;
    float most = 0.0f;
    for (float x : out) most = std::max (most, std::abs (x));
    for (size_t n = 0; n < out.size(); ++n) if (std::abs (out[n]) > 0.25f * most) { first = n; break; }
    check (first >= 100 + 30 && first <= 100 + 34, "a click into the amp (Clean, Gain 0) first comes out %zu samples later", first - 100);
    std::vector<float> one ((size_t) sr / 10, 0.0f);
    one[100] = 1.0f;
    const std::vector<float> ir = cab.run (one);
    check (sat_amp_latency (cab.h) == 0 && ir[99] == 0.0f && ir[100] != 0.0f, "the cabinet reports 0 and answers on the same sample (%.4f)", ir[100]);
}

// ------------------------------------------------------------- tone stack
cd nodal (const satamp::StackParts& p, double t, double m, double l, double hz)
{
    const cd s (0.0, 2.0 * kPi * hz);
    enum { A, O, B, N, M, W, K };
    cd g[K][K + 1] = {};
    const auto y2 = [&g] (int a, int b, cd y)
    {
        if (a >= 0) g[a][a] += y;
        if (b >= 0) g[b][b] += y;
        if (a >= 0 && b >= 0) { g[a][b] -= y; g[b][a] -= y; }
    };
    y2 (A, O, 1.0 / ((1 - t) * p.R1)); y2 (O, B, 1.0 / (t * p.R1)); y2 (B, M, 1.0 / (l * p.R2));
    y2 (M, W, 1.0 / ((1 - m) * p.R3)); y2 (W, -1, 1.0 / (m * p.R3)); y2 (O, -1, 1.0 / satamp::ToneStack::kLoad);
    g[N][N] += 1.0 / p.R4; g[N][K] += 1.0 / p.R4;
    g[A][A] += s * p.C1; g[A][K] += s * p.C1;
    y2 (N, B, s * p.C2); y2 (N, W, s * p.C3);
    for (int c = 0; c < K; ++c)
    {
        int best = c;
        for (int r = c + 1; r < K; ++r) if (std::abs (g[r][c]) > std::abs (g[best][c])) best = r;
        for (int j = 0; j <= K; ++j) std::swap (g[c][j], g[best][j]);
        const cd inv = 1.0 / g[c][c];
        for (int j = 0; j <= K; ++j) g[c][j] *= inv;
        for (int r = 0; r < K; ++r)
            if (r != c) { const cd q = g[r][c]; for (int j = 0; j <= K; ++j) g[r][j] -= q * g[c][j]; }
    }
    return g[O][K];
}

void toneStack()
{
    std::printf ("Tone stack: the filter against the circuit solved with complex numbers\n");
    const satamp::StackParts sets[] = {
        { 250e3, 250e3, 10e3, 100e3, 250e-12, 100e-9, 47e-9 },
        { 220e3, 1e6, 22e3, 33e3, 470e-12, 22e-9, 22e-9 },
        { 250e3, 1e6, 25e3, 56e3, 250e-12, 20e-9, 20e-9 },
    };
    for (double sr : { 48000.0, 44100.0 })
    {
        double worst = 0.0;
        for (const auto& p : sets)
            for (double t : { 0.0, 0.3, 0.5, 1.0 }) for (double m : { 0.0, 0.5, 1.0 }) for (double b : { 0.0, 0.5, 1.0 })
            {
                satamp::ToneStack ts;
                ts.design (8.0 * sr, p, t, m, b);
                ts.reset();
                std::vector<double> h (1 << 17);
                for (size_t i = 0; i < h.size(); ++i) h[i] = ts.run (i == 0 ? 1.0 : 0.0);
                const auto pos = [] (double x) { return std::max (0.002, std::min (0.998, x)); };
                for (double hz : { 40.0, 100.0, 250.0, 600.0, 1500.0, 4000.0, 10000.0 })
                    worst = std::max (worst, std::abs (db (gainAt (h, hz, 8.0 * sr)) - db (std::abs (nodal (p, pos (t), pos (m), pos (b * b), hz)))));
            }
        check (worst < 0.05, "at 8 x %.0f Hz: 3 part sets, 36 knob settings each, 40 Hz to 10 kHz: worst difference %.4f dB", sr, worst);
    }
    // The shape at the middle of every knob, for the record.
    satamp::ToneStack ts;
    ts.design (384000.0, sets[1], 0.5, 0.5, 0.5);
    std::vector<double> h (1 << 17);
    for (size_t i = 0; i < h.size(); ++i) h[i] = ts.run (i == 0 ? 1.0 : 0.0);
    std::printf ("     second part set, knobs at 5: %.1f dB at 80 Hz, %.1f at 500 Hz, %.1f at 3 kHz\n",
                 db (gainAt (h, 80, 384000)), db (gainAt (h, 500, 384000)), db (gainAt (h, 3000, 384000)));
}

// ------------------------------------------------------------- aliasing
struct Alias { double under20k, whole, tone, thd; };

// A steady tone through the amp; the loudest thing in the output that is not the tone or one of
// its harmonics under half the rate, in dB against the loudest harmonic.
Alias aliasOf (double sr, int voice, double gain, double hz, bool antialias)
{
    const size_t n = 1 << 16, settle = (size_t) sr / 2;
    const size_t bin = (size_t) std::lround (hz * (double) n / sr) | 1;       // odd: no fold lands on a harmonic
    const double f = (double) bin * sr / (double) n;
    Unit u (SAT_AMP_AMP, sr);
    sat_amp_test_antialias (u.h, antialias ? 1 : 0);
    u.set (kVoice, voice);
    u.set (kGain, gain);
    const std::vector<float> out = u.run (ampsig::sine (sr, (double) (n + settle) / sr, f, 0.25f));
    std::vector<cd> a (n);
    const double beta = 24.0, norm = bessel0 (beta);
    for (size_t i = 0; i < n; ++i)
    {
        const double r = 2.0 * (double) i / (double) (n - 1) - 1.0;
        a[i] = (double) out[settle + i] * bessel0 (beta * std::sqrt (std::max (0.0, 1.0 - r * r))) / norm;
    }
    fft (a);
    std::vector<bool> harmonic (n / 2 + 1, false);
    const size_t guard = 20;
    double loudest = 0.0, others = 0.0, fundamental = 0.0;
    for (size_t k = 1; k * bin <= n / 2; ++k)
    {
        double peak = 0.0;
        for (size_t j = k * bin - std::min (guard, k * bin); j <= std::min (n / 2, k * bin + guard); ++j) { harmonic[j] = true; peak = std::max (peak, std::abs (a[j])); }
        loudest = std::max (loudest, peak);
        if (k == 1) fundamental = peak; else others += peak * peak;
    }
    const size_t lowest = (size_t) (40.0 * (double) n / sr);      // under 40 Hz is the DC filter's business
    Alias result { -300.0, -300.0, f, db (std::sqrt (others) / fundamental) };
    for (size_t j = lowest; j <= n / 2; ++j)
    {
        if (harmonic[j]) continue;
        const double level = db (std::abs (a[j]) / loudest);
        result.whole = std::max (result.whole, level);
        if ((double) j * sr / (double) n < 20000.0) result.under20k = std::max (result.under20k, level);
    }
    return result;
}

void aliasing (double sr)
{
    std::printf ("Aliasing at %.0f Hz: a sine at -12 dBFS stepped from 110 Hz to 10 kHz in 27 steps (a stepped sweep), 1.37 s each.\n", sr);
    std::printf ("  The figure is the loudest component that is neither the tone nor a harmonic of it, against the loudest harmonic.\n");
    std::printf ("  The measurement itself cannot see below about -150 dB.\n");
    for (int voice = 0; voice < 4; ++voice)
        for (double gain : { kPresetGain[voice], 10.0 })
        {
            Alias worst { -300, -300, 0, 0 }, worstWhole { -300, -300, 0, 0 }, plain { -300, -300, 0, 0 };
            double guitarRange = -300.0;
            for (int step = 0; step < 27; ++step)
            {
                const double hz = 110.0 * std::pow (10000.0 / 110.0, step / 26.0);
                const Alias a = aliasOf (sr, voice, gain, hz, true), b = aliasOf (sr, voice, gain, hz, false);
                if (a.under20k > worst.under20k) worst = a;
                if (hz <= 1400.0) guitarRange = std::max (guitarRange, a.whole);
                if (a.whole > worstWhole.whole) worstWhole = a;
                if (b.under20k > plain.under20k) plain = b;
            }
            // The stated level: -80 dB under the loudest harmonic, below 20 kHz, at the Sound's own Gain.
            const bool judged = gain != 10.0;
            const bool ok = ! judged || worst.under20k < -80.0;
            check (ok, "%s, Gain %g: loudest alias under 20 kHz %.1f dB (tone %.0f Hz); up to half the rate %.1f dB (tone %.0f Hz); tones up to 1.4 kHz only %.1f dB; with oversampling alone %.1f dB%s",
                   kVoices[voice], gain, worst.under20k, worst.tone, worstWhole.whole, worstWhole.tone, guitarRange, plain.under20k,
                   judged ? "" : "  [reported, not judged]");
        }
}

// ------------------------------------------------------------- cabinet
void cabinet (double sr)
{
    std::printf ("Cabinet at %.0f Hz\n", sr);
    Unit u (SAT_AMP_CABINET, sr);
    const int taps = sat_amp_cabinet_taps (u.h);
    std::printf ("     generated impulse: %d samples (%.2f ms)\n", taps, 1000.0 * taps / sr);
    for (int c = 0; c < 4; ++c)
    {
        Unit cab (SAT_AMP_CABINET, sr);
        cab.set (kCabType, c);
        std::vector<float> one ((size_t) sr, 0.0f);
        one[0] = 1.0f;
        const std::vector<float> out = cab.run (one);
        std::vector<double> h (out.begin(), out.end());
        // Against direct convolution in double, to see the convolution itself is right.
        const float* table = sat_amp_cabinet_impulse (cab.h, c);
        double tail = 0.0, peak = 0.0;
        for (int n = 0; n < taps; ++n) peak = std::max (peak, (double) std::abs (table[n]));
        for (int n = taps * 7 / 8; n < taps; ++n) tail = std::max (tail, (double) std::abs (table[n]));
        const double g100 = db (gainAt (h, 100, sr)), g1k = db (gainAt (h, 1000, sr)), g2k5 = db (gainAt (h, 2500, sr));
        const double g5k = db (gainAt (h, 5000, sr)), g8k = db (gainAt (h, 8000, sr)), g12k = db (gainAt (h, 12000, sr)), g30 = db (gainAt (h, 30, sr));
        check (tail < 1e-3 * peak && g12k < g1k - 30.0 && g30 < g100 - (c == 3 ? 1.0 : 6.0),
               "%s: against 1 kHz: %.1f dB at 30 Hz, %.1f at 100 Hz, %.1f at 2.5 kHz, %.1f at 5 kHz, %.1f at 8 kHz, %.1f at 12 kHz; end of the impulse %.1f dB under its peak",
               kCabs[c], g30 - g1k, g100 - g1k, g2k5 - g1k, g5k - g1k, g8k - g1k, g12k - g1k, db (tail / peak));
    }
    // The convolution against the same sum done plainly in double.
    {
        Unit cab (SAT_AMP_CABINET, sr);
        cab.set (kCabType, 2);
        cab.set (kMic, 0.35);
        const std::vector<float> in = ampsig::guitar (sr, 1.0);
        // Take the low filters, tilt and cuts out of the comparison by measuring the impulse through the unit.
        std::vector<float> one ((size_t) sr / 2, 0.0f);
        one[0] = 1.0f;
        Unit probe (SAT_AMP_CABINET, sr);
        probe.set (kCabType, 2);
        const std::vector<float> whole = probe.run (one);
        const std::vector<float> out = cab.run (in);
        double worst = 0.0, most = 0.0;
        for (size_t n = 0; n < in.size(); n += 7)
        {
            double sum = 0.0;
            for (size_t k = 0; k <= n && k < whole.size(); ++k) sum += (double) whole[k] * (double) in[n - k];
            worst = std::max (worst, std::abs (sum - (double) out[n]));
            most = std::max (most, std::abs (sum));
        }
        check (worst < 1e-4 * most, "generated material through the cabinet equals its measured impulse convolved in double (worst %.1f dB under the peak)", db (worst / most));
    }
    // Changing cabinet while a tone plays: no step larger than the tone itself makes.
    {
        Unit cab (SAT_AMP_CABINET, sr);
        const std::vector<float> in = ampsig::sine (sr, 2.0, 220.0, 0.25f);
        std::vector<float> out (in.size()), r (in.size());
        double steady = 0.0, during = 0.0;
        for (size_t at = 0; at + 64 <= in.size(); at += 64)
        {
            if (at == (size_t) sr) sat_amp_set_param (cab.h, kCabType, 2);
            sat_amp_process (cab.h, in.data() + at, in.data() + at, out.data() + at, r.data() + at, 64);
        }
        for (size_t n = (size_t) sr / 2; n < (size_t) sr; ++n) steady = std::max (steady, (double) std::abs (out[n] - out[n - 1]));
        for (size_t n = (size_t) sr; n < (size_t) (sr * 1.2); ++n) during = std::max (during, (double) std::abs (out[n] - out[n - 1]));
        check (during < 3.0 * steady + 1e-4, "changing cabinet on a 220 Hz tone: largest sample step %.5f (steady tone %.5f)", during, steady);
    }
}

// ------------------------------------------------------------- levels and switching
void levels (double sr)
{
    std::printf ("Levels at %.0f Hz on generated plucked-string material (peak -12 dBFS), amp into its cabinet\n", sr);
    const std::vector<float> in = ampsig::guitar (sr, 6.0);
    double inRms = 0.0;
    for (float x : in) inRms += (double) x * x;
    inRms = std::sqrt (inRms / (double) in.size());
    const int cabFor[] = { 0, 1, 2, 3 };
    for (int voice = 0; voice < 4; ++voice)
        for (double gain : { 0.0, kPresetGain[voice], 10.0 })
        {
            Unit amp (SAT_AMP_AMP, sr), cab (SAT_AMP_CABINET, sr);
            amp.set (kVoice, voice);
            amp.set (kGain, gain);
            cab.set (kCabType, cabFor[voice]);
            const std::vector<float> mid = amp.run (in);
            const std::vector<float> out = cab.run (mid);
            double rms = 0.0, peak = 0.0, ampPeak = 0.0;
            for (float x : out) { rms += (double) x * x; peak = std::max (peak, (double) std::abs (x)); }
            for (float x : mid) ampPeak = std::max (ampPeak, (double) std::abs (x));
            rms = std::sqrt (rms / (double) out.size());
            const bool preset = gain == kPresetGain[voice];
            check (std::isfinite (rms) && ampPeak < 1.5 && peak < 1.5 && (! preset || (db (rms) > -20.0 && db (rms) < -16.0)),
                   "%s, Gain %g: in %.1f dBFS RMS, out %.1f dBFS RMS, amp peak %.2f, after the cabinet %.2f%s", kVoices[voice], gain, db (inRms), db (rms), ampPeak, peak,
                   preset ? "" : "  [finite and bounded only]");
        }
    // Choosing another amp while a tone plays.
    {
        Unit amp (SAT_AMP_AMP, sr);
        const std::vector<float> in2 = ampsig::sine (sr, 2.0, 220.0, 0.25f);
        std::vector<float> out (in2.size()), r (in2.size());
        for (size_t at = 0; at + 64 <= in2.size(); at += 64)
        {
            if (at == (size_t) sr) sat_amp_set_param (amp.h, kVoice, 2);
            sat_amp_process (amp.h, in2.data() + at, in2.data() + at, out.data() + at, r.data() + at, 64);
        }
        double before = 0.0, during = 0.0, after = 0.0;
        for (size_t n = (size_t) sr / 2; n < (size_t) sr; ++n) before = std::max (before, (double) std::abs (out[n] - out[n - 1]));
        for (size_t n = (size_t) sr; n < (size_t) (sr * 1.1); ++n) during = std::max (during, (double) std::abs (out[n] - out[n - 1]));
        for (size_t n = (size_t) (sr * 1.5); n < out.size(); ++n) after = std::max (after, (double) std::abs (out[n] - out[n - 1]));
        check (during <= 1.5 * std::max (before, after) + 1e-4, "Clean to Lead on a 220 Hz tone: largest sample step while changing %.4f (Clean alone %.4f, Lead alone %.4f)", during, before, after);
    }
}

// ------------------------------------------------------------- cost
void cost (double sr)
{
    std::printf ("Block times at %.0f Hz, 128 frames (a block lasts %.0f us), generated plucked-string material, fastest of 3 passes per block\n", sr, 128.0e6 / sr);
    const std::vector<float> in = ampsig::guitar (sr, 8.0);
    const size_t blocks = in.size() / 128;
    const auto measure = [&] (const char* name, int type, int choice, double gain)
    {
        std::vector<double> best (blocks, 1e9);
        std::vector<float> l (128), r (128);
        for (int pass = 0; pass < 3; ++pass)
        {
            Unit u (type, sr);
            u.set (0, choice);
            if (type == SAT_AMP_AMP) u.set (kGain, gain);
            for (size_t b = 0; b < blocks; ++b)
            {
                const auto t0 = std::chrono::steady_clock::now();
                sat_amp_process (u.h, in.data() + b * 128, in.data() + b * 128, l.data(), r.data(), 128);
                const double us = std::chrono::duration<double, std::micro> (std::chrono::steady_clock::now() - t0).count();
                best[b] = std::min (best[b], us);
            }
        }
        std::sort (best.begin(), best.end());
        const double budget = 128.0e6 / sr;
        std::printf ("     %-22s p50 %7.2f us (%.1f%%)  p99 %7.2f us (%.1f%%)  max %7.2f us\n", name, best[blocks / 2], 100.0 * best[blocks / 2] / budget,
                     best[blocks * 99 / 100], 100.0 * best[blocks * 99 / 100] / budget, best.back());
    };
    measure ("Amp, Clean", SAT_AMP_AMP, 0, 4);
    measure ("Amp, Crunch", SAT_AMP_AMP, 1, 5);
    measure ("Amp, Lead", SAT_AMP_AMP, 2, 6);
    measure ("Amp, Bass", SAT_AMP_AMP, 3, 4);
    measure ("Cabinet, Big closed", SAT_AMP_CABINET, 2, 0);
}
} // namespace

int main (int argc, char** argv)
{
    if (argc > 1 && std::strcmp (argv[1], "cost") == 0)
    {
        cost (48000.0);
        cost (44100.0);
        return 0;
    }
    if (argc > 1 && std::strcmp (argv[1], "levels") == 0) { levels (48000.0); cabinet (48000.0); return 0; }
    if (argc > 1 && std::strcmp (argv[1], "alias") == 0) { aliasing (48000.0); return 0; }
    for (double sr : { 48000.0, 44100.0 })
    {
        rules (SAT_AMP_AMP, "Amp", sr);
        rules (SAT_AMP_CABINET, "Cabinet", sr);
        latency (sr);
        cabinet (sr);
        levels (sr);
    }
    toneStack();
    aliasing (48000.0);
    aliasing (44100.0);
    cost (48000.0);
    std::printf ("%s: %d passed, %d failed\n", fails == 0 ? "PASS" : "FAIL", passes, fails);
    return fails == 0 ? 0 : 1;
}
