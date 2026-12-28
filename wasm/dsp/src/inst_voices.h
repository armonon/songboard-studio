// The two kinds of voice (a resampled pad sound, and a two-oscillator synth note), the bus
// limiter, and the rule for giving up a voice without a click. GPLv3.
//
// The oscillator shapes and the state-variable filter follow the suite's
// SattariVoxSynthEngine.h (PolyBLEP, TPT low-pass after Zavalishin), rewritten for notes with
// envelopes. Nothing here allocates.
#pragma once

#include "inst_math.h"

#include <algorithm>
#include <cmath>
#include <cstdint>

namespace sattari::inst
{

// Where a voice came from, so note offs and transport jumps reach the right ones.
enum class From : std::uint8_t { live, clip, step };

struct VoiceTag
{
    bool on = false;
    bool released = false;
    From from = From::live;
    int note = -1;               // the note that was asked for (before scale lock and chords)
    double offBeat = -1.0;       // clip notes: the beat the note ends on
    std::uint64_t order = 0;     // age
    int fadeLeft = 0, fadeLen = 0;   // > 0: being faded out to make room

    float fadeGain() noexcept    // call once per sample while fading
    {
        const float t = (float) fadeLeft / (float) fadeLen;
        const float g = t * t * (3.0f - 2.0f * t);       // no corner at either end
        if (--fadeLeft <= 0) on = false;
        return g;
    }
};

struct PadVoice
{
    VoiceTag tag;
    const float* left = nullptr;
    const float* right = nullptr;
    int pad = -1, choke = 0;
    bool held = false;
    double pos = 0, inc = 1, start = 0, end = 0;
    float gainL = 0, gainR = 0;
    float attack = 1, attackStep = 1;     // 0..1 ramp
    float env = 1, envCoeff = 1;          // the pad's decay
    float release = 1, releaseCoeff = 1;
    float endFade = 1;                    // output samples of fade before the end

    float level() const noexcept { return env * release * std::max (gainL, gainR); }

    // Adds into l and r.
    void render (float* l, float* r, int n) noexcept
    {
        const long long first = (long long) start, last = (long long) end - 1;
        for (int i = 0; i < n && tag.on; ++i)
        {
            if (pos >= end) { tag.on = false; break; }
            const long long k = (long long) pos;
            const float f = (float) (pos - (double) k);
            auto at = [&] (const float* d, long long j) { return j < first || j > last ? 0.0f : d[j]; };
            auto cubic = [&] (const float* d)
            {
                if (f == 0.0f) return d[k];
                const float a = at (d, k - 1), b = d[k], c = at (d, k + 1), e = at (d, k + 2);
                const float c1 = 0.5f * (c - a), c2 = a - 2.5f * b + 2.0f * c - 0.5f * e,
                            c3 = 0.5f * (e - a) + 1.5f * (b - c);
                return ((c3 * f + c2) * f + c1) * f + b;
            };
            const float sl = cubic (left);
            const float sr = right == left ? sl : cubic (right);
            const float toEnd = (float) ((end - pos) / inc);
            float g = attack * env * release;
            if (toEnd < endFade) g *= toEnd / endFade;
            if (tag.fadeLen > 0) g *= tag.fadeGain();
            l[i] += sl * g * gainL;
            r[i] += sr * g * gainR;
            pos += inc;
            attack = std::min (1.0f, attack + attackStep);
            env *= envCoeff;
            if (tag.released) release *= releaseCoeff;
            if (env * release < 1.0e-4f) tag.on = false;
        }
    }
};

struct SynthParams
{
    int wave1 = 1, wave2 = 1;
    float semis2 = 0, cents2 = 7, mix = 0.5f;
    float cutoff = 1200, resonance = 0.2f, envAmount = 2, keytrack = 0.3f;
    float ampA = 0.005f, ampD = 0.3f, ampS = 0.7f, ampR = 0.15f;
    float filA = 0.005f, filD = 0.25f, filS = 0.2f, filR = 0.2f;
    float glide = 0;
    bool mono = false;
};

struct Envelope
{
    float v = 0;
    int stage = 0;               // 0 attack, 1 decay and hold, 2 release

    float next (float attackStep, float decay, float sustain, float release) noexcept
    {
        if (stage == 0) { v += attackStep; if (v >= 1.0f) { v = 1.0f; stage = 1; } }
        else if (stage == 1) v = sustain + (v - sustain) * decay;
        else v = tiny (v * release);
        return v;
    }
};

struct SynthVoice
{
    static constexpr int kControl = 16;   // samples between filter and glide updates

    VoiceTag tag;
    float note = 60, target = 60;         // in semitones; glide moves note to target
    float velocity = 1;
    float ph1 = 0, ph2 = 0, dt1 = 0, dt2 = 0;
    Envelope amp, fil;
    float ic1 = 0, ic2 = 0, a1 = 0, a2 = 0, k = 1;
    int age = 0;
    // fixed per block of parameters
    float ampStep = 0, ampDecay = 0, ampRel = 0, filStep = 0, filDecay = 0, filRel = 0;

    float level() const noexcept { return amp.v * velocity; }

    void start (float fromNote, float toNote, float vel) noexcept
    {
        note = fromNote; target = toNote; velocity = vel;
        ph1 = 0.0f; ph2 = 0.0f; ic1 = ic2 = 0.0f;
        amp = Envelope(); fil = Envelope(); age = 0;
    }
    // Mono playing: move to a new note without starting the oscillators again.
    void retune (float toNote, float vel) noexcept
    {
        target = toNote; velocity = vel; amp.stage = 0; fil.stage = 0; age -= age % kControl;
    }
    // Back to a note that was held all along: the pitch moves, the envelopes carry on.
    void slideTo (float toNote) noexcept { target = toNote; age -= age % kControl; }
    void release() noexcept { tag.released = true; amp.stage = 2; fil.stage = 2; }

    static float blep (float t, float dt) noexcept
    {
        if (t < dt) { t /= dt; return t + t - t * t - 1.0f; }
        if (t > 1.0f - dt) { t = (t - 1.0f) / dt; return t * t + t + t + 1.0f; }
        return 0.0f;
    }
    static float osc (int wave, float ph, float dt) noexcept
    {
        if (wave == 1) return (2.0f * ph - 1.0f) - blep (ph, dt);
        if (wave == 2)
        {
            float other = ph + 0.5f;
            if (other >= 1.0f) other -= 1.0f;
            return (ph < 0.5f ? 1.0f : -1.0f) + blep (ph, dt) - blep (other, dt);
        }
        if (wave == 3) return ph < 0.5f ? 4.0f * ph - 1.0f : 3.0f - 4.0f * ph;
        return sin2pi (ph);
    }

    void control (const SynthParams& p, float sampleRate, float tuning) noexcept
    {
        if (p.glide > 0.0f && age > 0)
            note = target + (note - target) * decayCoeff (p.glide, sampleRate / (float) kControl);
        else
            note = target;
        const float hz = tuning * exp2f_ ((note - 69.0f) * (1.0f / 12.0f));
        dt1 = std::min (hz / sampleRate, 0.45f);
        dt2 = std::min (hz * exp2f_ ((p.semis2 + p.cents2 * 0.01f) * (1.0f / 12.0f)) / sampleRate, 0.45f);
        const float cut = clampf (p.cutoff * exp2f_ (p.envAmount * fil.v + p.keytrack * (note - 60.0f) * (1.0f / 12.0f)),
                                  20.0f, sampleRate * 0.45f);
        const float w = cut / sampleRate * 0.5f;             // tan(pi cut / sr)
        const float g = sin2pi (w) / sin2pi (w + 0.25f);
        k = 2.0f - 1.96f * p.resonance;
        a1 = 1.0f / (1.0f + g * (g + k));
        a2 = g * a1;
    }

    // Adds into out (mono; the synth is centred).
    void render (float* out, int n, const SynthParams& p, float sampleRate, float tuning) noexcept
    {
        for (int i = 0; i < n && tag.on; ++i)
        {
            if (age % kControl == 0) control (p, sampleRate, tuning);
            ++age;
            float s = (1.0f - p.mix) * osc (p.wave1, ph1, dt1) + p.mix * osc (p.wave2, ph2, dt2);
            ph1 += dt1; if (ph1 >= 1.0f) ph1 -= 1.0f;
            ph2 += dt2; if (ph2 >= 1.0f) ph2 -= 1.0f;
            const float v3 = s - ic2;
            const float v1 = a1 * ic1 + a2 * v3;
            const float v2 = ic2 + (a2 / a1) * v1;
            ic1 = tiny (2.0f * v1 - ic1);
            ic2 = tiny (2.0f * v2 - ic2);
            float g = amp.next (ampStep, ampDecay, p.ampS, ampRel) * velocity * 0.25f;   // -12 dB a voice
            fil.next (filStep, filDecay, p.filS, filRel);
            if (tag.fadeLen > 0) g *= tag.fadeGain();
            out[i] += v2 * g;
            if (amp.stage == 2 && amp.v < 1.0e-4f) tag.on = false;
        }
    }

    void setTimes (const SynthParams& p, float sampleRate) noexcept
    {
        ampStep = 1.0f / std::max (1.0f, p.ampA * sampleRate);
        filStep = 1.0f / std::max (1.0f, p.filA * sampleRate);
        ampDecay = decayCoeff (p.ampD, sampleRate);
        filDecay = decayCoeff (p.filD, sampleRate);
        ampRel = decayCoeff (std::max (p.ampR, 0.002f), sampleRate);
        filRel = decayCoeff (std::max (p.filR, 0.002f), sampleRate);
    }
};

// A stereo sample-peak limiter that looks `look` samples ahead: the gain is already down when a
// peak leaves the delay, so nothing passes the ceiling and there is no step in the gain.
struct Limiter
{
    static constexpr int kMax = 256;      // 1 ms at up to 192 kHz
    int look = 48;
    float ceiling = 0.89125094f;          // -1 dBFS
    float delayL[kMax] = {}, delayR[kMax] = {}, need[kMax] = {}, smooth[kMax] = {};
    int at = 0;
    long long count = 0;
    long long minAt[kMax] = {};           // a queue of positions with rising gains: its head is the minimum
    float minVal[kMax] = {};
    int head = 0, size = 0;
    float held = 1.0f, release = 0.999f;
    double sum = 0.0;

    void prepare (float sampleRate) noexcept
    {
        look = std::clamp ((int) (sampleRate * 0.001f + 0.5f), 8, kMax - 1);
        release = decayCoeff (0.08f, sampleRate);
        reset();
    }
    void reset() noexcept
    {
        for (int i = 0; i < kMax; ++i) { delayL[i] = delayR[i] = 0.0f; smooth[i] = 1.0f; need[i] = 1.0f; }
        at = 0; count = 0; head = 0; size = 0; held = 1.0f; sum = (double) look;
    }

    // In place. Returns the lowest gain used.
    float run (float* l, float* r, int n, bool on) noexcept
    {
        float lowest = 1.0f;
        for (int i = 0; i < n; ++i)
        {
            const float peak = std::max (std::fabs (l[i]), std::fabs (r[i]));
            const float g = peak > ceiling ? ceiling / peak : 1.0f;
            // sliding minimum over the last look + 1 samples
            while (size > 0 && minVal[(head + size - 1) % kMax] >= g) --size;
            minVal[(head + size) % kMax] = g;
            minAt[(head + size) % kMax] = count;
            ++size;
            if (minAt[head] < count - look) { head = (head + 1) % kMax; --size; }
            const float m = minVal[head];
            held = m < held ? m : m + (held - m) * release;
            // average over `look` samples turns the step down into a ramp
            const int s = (int) (count % look);
            sum += (double) held - (double) smooth[s];
            smooth[s] = held;
            const float gain = on ? std::min (1.0f, (float) (sum / (double) look)) : 1.0f;

            const float outL = delayL[at], outR = delayR[at];
            delayL[at] = l[i]; delayR[at] = r[i];
            at = (at + 1) % look;
            l[i] = clampf (outL * gain, on ? -ceiling : -1.0e9f, on ? ceiling : 1.0e9f);
            r[i] = clampf (outR * gain, on ? -ceiling : -1.0e9f, on ? ceiling : 1.0e9f);
            lowest = std::min (lowest, gain);
            ++count;
        }
        return lowest;
    }
};

} // namespace sattari::inst
