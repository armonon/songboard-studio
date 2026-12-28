// Shared parts of the effect rack: parameter tables, smoothing, bypass, filters, delay lines.
// Plain C++17; nothing here allocates after prepare().
//
// The rule that makes every effect give the same output at any block length: all state moves
// one sample at a time. Nothing is computed "once per block".
#pragma once

#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <vector>

namespace satfx
{

constexpr double kPi = 3.14159265358979323846;
constexpr int kMaxParams = 24;
constexpr double kSmoothSeconds = 0.020;    // every parameter moves over this long, along an S curve
constexpr double kSwitchSeconds = 0.010;    // bypass and delay-tap crossfades

// ------------------------------------------------------------------------- tables

enum ParamKind { kFloat = 0, kToggle = 1, kChoice = 2 };

struct Param
{
    const char* id;
    const char* name;
    const char* unit;
    float min, max, def;
    ParamKind kind = kFloat;
    const char* choices = nullptr;   // "A|B|C", values 0, 1, 2
    bool log = false;                // a hint for the control: spread the travel logarithmically
};

struct Preset
{
    const char* name;
    const char* values;              // "id=value,id=value"; everything else stays at default
};

struct TypeInfo
{
    int type;
    const char* id;
    const char* name;
    const Param* params;
    int numParams;
    const char* const* readings;
    int numReadings;
    const Preset* presets;
    int numPresets;
};

// ------------------------------------------------------------------------- small maths

inline double dbToGain (double db) noexcept { return std::pow (10.0, db / 20.0); }
inline double gainToDb (double g) noexcept { return g > 1.0e-12 ? 20.0 * std::log10 (g) : -240.0; }

// Values this small are inaudible and cost a great deal on processors that do not flush them.
template <typename T>
inline T flush (T x) noexcept { return std::abs (x) < (T) 1.0e-20 ? (T) 0 : x; }

inline float sanitize (float x) noexcept
{
    return std::isfinite (x) ? std::max (-64.0f, std::min (64.0f, x)) : 0.0f;
}

inline double onePole (double sr, double ms) noexcept
{
    return ms > 0.0 ? std::exp (-1.0 / (sr * ms * 0.001)) : 0.0;
}

// Asymmetric attack / release follower (SattariEnvelopeFollower, GPLv3, in double).
struct Follower
{
    double env = 0.0, a = 0.0, r = 0.0;
    void times (double sr, double attackMs, double releaseMs) noexcept
    {
        a = onePole (sr, attackMs);
        r = onePole (sr, releaseMs);
    }
    void reset() noexcept { env = 0.0; }
    double up (double x) noexcept        // attack when rising
    {
        env = x + (x > env ? a : r) * (env - x);
        env = flush (env);
        return env;
    }
    double down (double x) noexcept      // attack when falling (gain reduction in dB)
    {
        env = x + (x < env ? a : r) * (env - x);
        env = flush (env);
        return env;
    }
};

// ------------------------------------------------------------------------- filters

// Two-pole state variable filter, trapezoidal integration (the published equations of
// A. Simper, "SvfLinearTrapOptimised2"; written here). Stays well behaved while its
// coefficients move every sample, which the cookbook biquad does not. At a fixed setting its
// response equals the RBJ cookbook filter of the same type.
struct SvfCoeffs
{
    double g = 0.1, k = 1.414, a1 = 1.0, a2 = 0.0, a3 = 0.0, m0 = 1.0, m1 = 0.0, m2 = 0.0;

    static double warp (double sr, double f) noexcept
    {
        return std::tan (kPi * std::max (10.0, std::min (sr * 0.45, f)) / sr);
    }
    void solve() noexcept
    {
        a1 = 1.0 / (1.0 + g * (g + k));
        a2 = g * a1;
        a3 = g * a2;
    }
    void lowpass (double sr, double f, double q) noexcept
    {
        g = warp (sr, f); k = 1.0 / q; solve(); m0 = 0.0; m1 = 0.0; m2 = 1.0;
    }
    void highpass (double sr, double f, double q) noexcept
    {
        g = warp (sr, f); k = 1.0 / q; solve(); m0 = 1.0; m1 = -k; m2 = -1.0;
    }
    void bandpass (double sr, double f, double q) noexcept   // 0 dB at the centre
    {
        g = warp (sr, f); k = 1.0 / q; solve(); m0 = 0.0; m1 = k; m2 = 0.0;
    }
    void bell (double sr, double f, double q, double db) noexcept
    {
        const double A = std::pow (10.0, db / 40.0);
        g = warp (sr, f); k = 1.0 / (q * A); solve(); m0 = 1.0; m1 = k * (A * A - 1.0); m2 = 0.0;
    }
    void lowShelf (double sr, double f, double q, double db) noexcept
    {
        const double A = std::pow (10.0, db / 40.0);
        g = warp (sr, f) / std::sqrt (A); k = 1.0 / q; solve();
        m0 = 1.0; m1 = k * (A - 1.0); m2 = A * A - 1.0;
    }
    void highShelf (double sr, double f, double q, double db) noexcept
    {
        const double A = std::pow (10.0, db / 40.0);
        g = warp (sr, f) * std::sqrt (A); k = 1.0 / q; solve();
        m0 = A * A; m1 = k * (1.0 - A) * A; m2 = 1.0 - A * A;
    }
};

struct Svf
{
    double ic1 = 0.0, ic2 = 0.0;
    void reset() noexcept { ic1 = ic2 = 0.0; }
    double run (const SvfCoeffs& c, double v0) noexcept
    {
        const double v3 = v0 - ic2;
        const double v1 = c.a1 * ic1 + c.a2 * v3;
        const double v2 = ic2 + c.a2 * ic1 + c.a3 * v3;
        ic1 = flush (2.0 * v1 - ic1);
        ic2 = flush (2.0 * v2 - ic2);
        return c.m0 * v0 + c.m1 * v1 + c.m2 * v2;
    }
};

// ------------------------------------------------------------------------- delay lines

// A ring buffer. push() then read(d): d = 0 is the sample just pushed.
struct Delay
{
    std::vector<float> buf;
    int write = 0;
    void size (int maxDelay) { buf.assign ((size_t) std::max (4, maxDelay + 4), 0.0f); write = 0; }
    void clear() noexcept { std::fill (buf.begin(), buf.end(), 0.0f); write = 0; }
    void push (float x) noexcept
    {
        if (++write >= (int) buf.size()) write = 0;
        buf[(size_t) write] = flush (x);
    }
    float read (int d) const noexcept
    {
        int i = write - d;
        if (i < 0) i += (int) buf.size();
        return buf[(size_t) i];
    }
    float readLinear (double d) const noexcept
    {
        const int i = (int) d;
        const float f = (float) (d - i);
        const float a = read (i);
        return a + f * (read (i + 1) - a);
    }
    float readCubic (double d) const noexcept    // 4-point Hermite, needs d >= 1
    {
        const int i = (int) d;
        const float f = (float) (d - i);
        const float ym = read (i - 1), y0 = read (i), y1 = read (i + 1), y2 = read (i + 2);
        const float c1 = 0.5f * (y1 - ym);
        const float c2 = ym - 2.5f * y0 + 2.0f * y1 - 0.5f * y2;
        const float c3 = 0.5f * (y2 - ym) + 1.5f * (y0 - y1);
        return ((c3 * f + c2) * f + c1) * f + y0;
    }
};

// A whole-sample delay whose length may change while running: the old and the new read
// points are crossfaded.
struct SwitchableTap
{
    int cur = 0, prev = 0, left = 0, total = 1;
    void prepare (double sr) noexcept { total = std::max (1, (int) (sr * kSwitchSeconds)); }
    void snap (int d) noexcept { cur = prev = d; left = 0; }
    void set (int d) noexcept
    {
        if (d == cur || left > 0) return;      // a change during a fade is picked up after it
        prev = cur; cur = d; left = total;
    }
    float read (const Delay& line) const noexcept
    {
        if (left <= 0) return line.read (cur);
        const float a = (float) left / (float) total;
        return a * line.read (prev) + (1.0f - a) * line.read (cur);
    }
    void advance() noexcept { if (left > 0) --left; }
};

// ------------------------------------------------------------------------- the module base

// Two one-pole steps in a row, for delay times: a jump becomes a short bend in pitch.
struct Glide
{
    double first = 0.0, second = 0.0;
    void snap (double x) noexcept { first = second = x; }
    double step (double to, double a) noexcept
    {
        first += a * (to - first);
        second += a * (first - second);
        return second;
    }
};

struct Transport
{
    double bpm = 120.0, beat = 0.0;
    bool playing = false;
};

class Fx
{
public:
    explicit Fx (const TypeInfo& i) : info (i)
    {
        for (int p = 0; p < info.numParams; ++p)
            target[(size_t) p] = value[(size_t) p] = info.params[p].def;
    }
    virtual ~Fx() = default;

    bool prepare (double sampleRate, int /*maxBlock*/)
    {
        if (! (sampleRate >= 8000.0 && sampleRate <= 384000.0)) return false;
        sr = sampleRate;
        rampSamples = std::max (1, (int) std::lround (sr * kSmoothSeconds));
        bypassStep = 1.0f / (float) std::max (1.0, sr * kSwitchSeconds);
        onPrepare();
        const int most = maxLatency();
        for (auto& d : dry) d.size (most);
        dryTap.prepare (sr);
        ready = true;
        reset();
        return true;
    }

    void set (int id, double v) noexcept
    {
        if (id < 0 || id >= info.numParams || ! std::isfinite (v)) return;
        const Param& p = info.params[id];
        float x = (float) std::max ((double) p.min, std::min ((double) p.max, v));
        if (p.kind != kFloat) x = (float) std::lround (x);
        const size_t i = (size_t) id;
        if (x == target[i]) return;
        target[i] = x;
        if (! started)
        {
            value[i] = x;
            dirty = true;
        }
        else
        {
            // Choices jump (each module crossfades what they select); everything else ramps.
            if (p.kind == kChoice) { value[i] = x; left[i] = 0; dirty = true; }
            else
            {
                if (left[i] == 0) ++ramping;
                left[i] = rampSamples;
                from[i] = value[i];
            }
            if (p.kind == kChoice) recountRamps();
        }
        onTarget();
    }

    void setBypass (bool b) noexcept
    {
        bypassTarget = b ? 1.0f : 0.0f;
        if (! started) bypass = bypassTarget;
    }

    void setTransport (double bpm, double beat, bool playing) noexcept
    {
        if (std::isfinite (bpm)) transport.bpm = std::max (20.0, std::min (400.0, bpm));
        if (std::isfinite (beat)) transport.beat = beat;
        transport.playing = playing;
    }

    void reset() noexcept
    {
        value = target;
        left.fill (0);
        ramping = 0;
        dirty = true;
        started = false;
        bypass = bypassTarget;
        if (! ready) return;
        for (auto& d : dry) d.clear();
        dryTap.snap (latency());
        onReset();
    }

    virtual void process (const float* inL, const float* inR, float* outL, float* outR, int n) noexcept = 0;
    virtual int latency() const noexcept { return 0; }
    virtual double reading (int) const noexcept { return 0.0; }

    const TypeInfo& info;

protected:
    virtual void onPrepare() {}
    virtual void onReset() noexcept {}
    virtual void onTarget() noexcept {}
    virtual int maxLatency() const noexcept { return latency(); }

    float v (int id) const noexcept { return value[(size_t) id]; }          // smoothed
    float goal (int id) const noexcept { return target[(size_t) id]; }      // as last set
    int choice (int id) const noexcept { return (int) target[(size_t) id]; }

    // Moves the ramps on by one sample. True when any value changed.
    bool advanceParams() noexcept
    {
        started = true;
        bool changed = dirty;
        dirty = false;
        if (ramping > 0)
        {
            changed = true;
            for (int i = 0; i < info.numParams; ++i)
            {
                const size_t k = (size_t) i;
                if (left[k] == 0) continue;
                if (--left[k] == 0) { value[k] = target[k]; --ramping; continue; }
                const float t = 1.0f - (float) left[k] / (float) rampSamples;
                value[k] = from[k] + (target[k] - from[k]) * t * t * (3.0f - 2.0f * t);
            }
        }
        return changed;
    }

    // Blends the module's output with the delayed input according to the bypass switch.
    void applyBypass (float inL, float inR, float& l, float& r) noexcept
    {
        dry[0].push (inL);
        dry[1].push (inR);
        dryTap.set (latency());
        if (bypass != bypassTarget)
            bypass = bypassTarget > bypass ? std::min (1.0f, bypass + bypassStep)
                                           : std::max (0.0f, bypass - bypassStep);
        if (bypass >= 1.0f)
        {
            l = dryTap.read (dry[0]);
            r = dryTap.read (dry[1]);
        }
        else if (bypass > 0.0f)
        {
            l += bypass * (dryTap.read (dry[0]) - l);
            r += bypass * (dryTap.read (dry[1]) - r);
        }
        dryTap.advance();
    }

    double sr = 48000.0;
    Transport transport;

private:
    void recountRamps() noexcept
    {
        ramping = 0;
        for (int i = 0; i < info.numParams; ++i)
            if (left[(size_t) i] > 0) ++ramping;
    }

    std::array<float, kMaxParams> target {}, value {}, from {};
    std::array<int, kMaxParams> left {};
    int ramping = 0, rampSamples = 1;
    bool dirty = true, started = false, ready = false;
    float bypass = 0.0f, bypassTarget = 0.0f, bypassStep = 0.01f;
    std::array<Delay, 2> dry;
    SwitchableTap dryTap;
};

// D provides: void update() (coefficients, called when a value changed)
//             void tick (float& l, float& r) (one stereo sample, in place)
template <class D>
class FxBase : public Fx
{
public:
    using Fx::Fx;
    void process (const float* inL, const float* inR, float* outL, float* outR, int n) noexcept override
    {
        D& self = *static_cast<D*> (this);
        const double beatsPerSample = transport.bpm / (60.0 * sr);
        for (int i = 0; i < n; ++i)
        {
            if (advanceParams()) self.update();
            const float a = sanitize (inL[i]), b = sanitize (inR[i]);
            float l = a, r = b;
            self.tick (l, r);
            applyBypass (a, b, l, r);
            outL[i] = l;
            outR[i] = r;
            if (transport.playing) transport.beat += beatsPerSample;
        }
    }
};

} // namespace satfx
