// Three kits of 16 synthesised sounds. No sample content. GPLv3.
//
// Eleven of the sounds are the suite's own drum voices (vendor/.../SattariDrumKit.h, unchanged);
// cowbell, conga, block, tambourine and snap are made here. Each sound is made once, in one go,
// before audio runs, and pads play it back. That gives every pad resampled pitch and a decay
// control, and the vendored voice's dependence on where a render call starts cannot occur.
// A sound is made with its longest tail (`longTau`); the pad's decay shortens it from there.
#pragma once

#include <sattari_audio_core/SattariDrumKit.h>

#include <algorithm>
#include <cmath>
#include <cstdint>

namespace sattari::inst
{

enum class Sound { kick, snare, closedHat, openHat, clap, rim, tom, ride, shaker, cowbell, conga, block, tambourine, snap };

struct PadSound
{
    Sound sound;
    float tune, decay, tone, level;   // 0..1; decay is the voice's natural tail
    float pan;                        // -1..1
    int choke;                        // 0 none
};

struct KitDef
{
    const char* name;
    float lowpassHz;                  // 0 = none
    float drive;                      // 0 = clean
    PadSound pads[16];
};

// Pad order is the order on the screen, from the bottom row up.
inline const KitDef& kitDef (int index) noexcept
{
    static const KitDef kits[3] = {
        { "Round", 0.0f, 0.0f, {
            { Sound::kick,       0.45f, 0.55f, 0.35f, 0.95f,  0.0f, 0 }, { Sound::snare,  0.50f, 0.50f, 0.55f, 0.85f,  0.0f, 0 },
            { Sound::closedHat,  0.50f, 0.35f, 0.50f, 0.55f,  0.2f, 1 }, { Sound::openHat,0.50f, 0.50f, 0.50f, 0.55f,  0.2f, 1 },
            { Sound::clap,       0.50f, 0.45f, 0.45f, 0.75f, -0.1f, 0 }, { Sound::rim,    0.50f, 0.50f, 0.50f, 0.70f, -0.2f, 0 },
            { Sound::tom,        0.30f, 0.50f, 0.20f, 0.80f, -0.35f,0 }, { Sound::tom,    0.60f, 0.45f, 0.20f, 0.80f,  0.3f, 0 },
            { Sound::ride,       0.45f, 0.40f, 0.50f, 0.40f,  0.35f,0 }, { Sound::ride,   0.10f, 0.85f, 0.50f, 0.50f, -0.3f, 0 },
            { Sound::shaker,     0.60f, 0.50f, 0.50f, 0.45f,  0.4f, 0 }, { Sound::cowbell,0.50f, 0.45f, 0.40f, 0.55f,  0.25f,0 },
            { Sound::conga,      0.50f, 0.50f, 0.40f, 0.75f, -0.4f, 0 }, { Sound::block,  0.50f, 0.40f, 0.50f, 0.60f,  0.4f, 0 },
            { Sound::tambourine, 0.50f, 0.45f, 0.50f, 0.45f, -0.3f, 0 }, { Sound::snap,   0.50f, 0.45f, 0.50f, 0.70f,  0.1f, 0 } } },
        { "Tight", 0.0f, 0.15f, {
            { Sound::kick,       0.58f, 0.22f, 0.90f, 0.95f,  0.0f, 0 }, { Sound::snare,  0.66f, 0.22f, 0.80f, 0.85f,  0.0f, 0 },
            { Sound::closedHat,  0.80f, 0.12f, 0.50f, 0.55f,  0.2f, 1 }, { Sound::openHat,0.80f, 0.25f, 0.50f, 0.50f,  0.2f, 1 },
            { Sound::clap,       0.60f, 0.18f, 0.80f, 0.75f, -0.1f, 0 }, { Sound::rim,    0.70f, 0.25f, 0.50f, 0.70f, -0.2f, 0 },
            { Sound::tom,        0.45f, 0.20f, 0.60f, 0.80f, -0.35f,0 }, { Sound::tom,    0.75f, 0.18f, 0.60f, 0.80f,  0.3f, 0 },
            { Sound::ride,       0.70f, 0.20f, 0.50f, 0.40f,  0.35f,0 }, { Sound::ride,   0.35f, 0.65f, 0.50f, 0.50f, -0.3f, 0 },
            { Sound::shaker,     0.85f, 0.25f, 0.50f, 0.45f,  0.4f, 0 }, { Sound::cowbell,0.68f, 0.20f, 0.60f, 0.55f,  0.25f,0 },
            { Sound::conga,      0.68f, 0.25f, 0.60f, 0.75f, -0.4f, 0 }, { Sound::block,  0.72f, 0.20f, 0.60f, 0.60f,  0.4f, 0 },
            { Sound::tambourine, 0.75f, 0.22f, 0.60f, 0.45f, -0.3f, 0 }, { Sound::snap,   0.70f, 0.20f, 0.70f, 0.70f,  0.1f, 0 } } },
        { "Dusty", 6500.0f, 0.55f, {
            { Sound::kick,       0.30f, 0.60f, 0.15f, 0.95f,  0.0f, 0 }, { Sound::snare,  0.32f, 0.55f, 0.35f, 0.85f,  0.0f, 0 },
            { Sound::closedHat,  0.15f, 0.40f, 0.50f, 0.60f,  0.2f, 1 }, { Sound::openHat,0.15f, 0.55f, 0.50f, 0.55f,  0.2f, 1 },
            { Sound::clap,       0.35f, 0.55f, 0.20f, 0.80f, -0.1f, 0 }, { Sound::rim,    0.30f, 0.55f, 0.50f, 0.70f, -0.2f, 0 },
            { Sound::tom,        0.15f, 0.60f, 0.10f, 0.80f, -0.35f,0 }, { Sound::tom,    0.40f, 0.55f, 0.10f, 0.80f,  0.3f, 0 },
            { Sound::ride,       0.20f, 0.45f, 0.50f, 0.45f,  0.35f,0 }, { Sound::ride,   0.00f, 0.80f, 0.50f, 0.50f, -0.3f, 0 },
            { Sound::shaker,     0.20f, 0.55f, 0.50f, 0.50f,  0.4f, 0 }, { Sound::cowbell,0.30f, 0.55f, 0.20f, 0.55f,  0.25f,0 },
            { Sound::conga,      0.35f, 0.60f, 0.20f, 0.75f, -0.4f, 0 }, { Sound::block,  0.30f, 0.50f, 0.30f, 0.60f,  0.4f, 0 },
            { Sound::tambourine, 0.25f, 0.55f, 0.30f, 0.50f, -0.3f, 0 }, { Sound::snap,   0.30f, 0.50f, 0.20f, 0.70f,  0.1f, 0 } } },
    };
    return kits[index < 0 || index > 2 ? 0 : index];
}

struct PadTimes { float natural, longest; };   // time constants in seconds

inline bool suiteVoice (Sound s) noexcept
{
    return s == Sound::kick || s == Sound::snare || s == Sound::closedHat || s == Sound::openHat
        || s == Sound::clap || s == Sound::rim || s == Sound::tom || s == Sound::ride || s == Sound::shaker;
}

inline PadTimes padTimes (const PadSound& p) noexcept
{
    float base = 0, range = 0;        // the vendored voice's own formula: tau = base + range * decay
    switch (p.sound)
    {
        case Sound::kick: base = 0.03f; range = 0.22f; break;
        case Sound::snare: base = 0.04f; range = 0.16f; break;
        case Sound::closedHat: case Sound::shaker: base = 0.010f; range = 0.05f; break;
        case Sound::openHat: base = 0.05f; range = 0.20f; break;
        case Sound::clap: base = 0.04f; range = 0.12f; break;
        case Sound::tom: base = 0.05f; range = 0.22f; break;
        case Sound::rim: base = 0.006f; range = 0.015f; break;
        case Sound::ride: base = 0.12f; range = 0.40f; break;
        case Sound::cowbell: base = 0.03f; range = 0.2f; break;
        case Sound::conga: base = 0.04f; range = 0.2f; break;
        case Sound::block: base = 0.008f; range = 0.04f; break;
        case Sound::tambourine: base = 0.03f; range = 0.15f; break;
        case Sound::snap: base = 0.01f; range = 0.06f; break;
    }
    return { base + range * p.decay, base + range };
}

// Frames a sound needs: its longest tail down to -60 dB, and the clap's re-attacks.
inline int soundFrames (const PadSound& p, double sampleRate) noexcept
{
    return (int) (sampleRate * (padTimes (p).longest * 6.95 + 0.04)) + 2;
}

// Makes one sound into out (soundFrames long). Not for the audio path.
inline void renderSound (const KitDef& kit, int pad, double sampleRate, float* out, int frames) noexcept
{
    const PadSound& p = kit.pads[pad];
    const float sr = (float) sampleRate;
    std::fill_n (out, frames, 0.0f);
    std::uint32_t rng = 0x2545f491u + (std::uint32_t) pad * 0x9e3779b9u;
    auto white = [&rng]
    {
        rng = rng * 1664525u + 1013904223u;
        return (float) ((rng >> 9) & 0x7fffff) / 4194304.0f - 1.0f;
    };

    if (suiteVoice (p.sound))
    {
        static const dsp::DrumType types[] = { dsp::DrumType::Kick, dsp::DrumType::Snare, dsp::DrumType::ClosedHat,
            dsp::DrumType::OpenHat, dsp::DrumType::Clap, dsp::DrumType::Rim, dsp::DrumType::Tom, dsp::DrumType::Ride,
            dsp::DrumType::ClosedHat };
        dsp::DrumVoice voice;
        voice.prepare (sampleRate);
        // Move this pad's noise generator on, so two pads of the same kind are not the same noise.
        voice.setType (dsp::DrumType::Rim);
        for (int skip = 0; skip < pad; ++skip)
        {
            float waste[512] = {};
            voice.trigger (0.0f, {});
            voice.render (waste, 512);
        }
        voice.setType (types[(int) p.sound]);
        dsp::DrumVoiceParams params { p.tune, 1.0f, p.tone, p.level };
        voice.trigger (1.0f, params);
        voice.render (out, frames);
        if (p.sound == Sound::shaker)                       // a soft start instead of a hit
            for (int i = 0, n = (int) (0.012f * sr); i < n && i < frames; ++i) out[i] *= (float) i / (float) n;
    }
    else
    {
        const float tune = std::pow (2.0f, p.tune - 0.5f);  // half an octave either way
        const float tau = padTimes (p).longest;
        const float twoPi = 6.28318530718f;
        float ph1 = 0, ph2 = 0, hpZ = 0, lpZ = 0;
        auto onePole = [sr, twoPi] (float x, float& z, float hz)
        {
            const float a = std::exp (-twoPi * hz / sr);
            z = (1.0f - a) * x + a * z;
            return z;
        };
        for (int i = 0; i < frames; ++i)
        {
            const float t = (float) i / sr;
            const float env = std::exp (-t / tau);
            float s = 0;
            switch (p.sound)
            {
                case Sound::cowbell:
                    ph1 += 540.0f * tune / sr; ph2 += 800.0f * tune / sr;
                    ph1 -= std::floor (ph1); ph2 -= std::floor (ph2);
                    s = (ph1 < 0.5f ? 0.5f : -0.5f) + (ph2 < 0.5f ? 0.5f : -0.5f);
                    s = onePole (s, lpZ, 2500.0f + 4000.0f * p.tone);
                    s -= onePole (s, hpZ, 400.0f);
                    break;
                case Sound::conga:
                    ph1 += 210.0f * tune * (1.0f + 0.25f * std::exp (-t / 0.012f)) / sr;
                    ph1 -= std::floor (ph1);
                    s = std::sin (twoPi * ph1) + p.tone * 0.25f * white() * std::exp (-t / 0.003f);
                    break;
                case Sound::block:
                    ph1 += 920.0f * tune / sr; ph2 += 1370.0f * tune / sr;
                    ph1 -= std::floor (ph1); ph2 -= std::floor (ph2);
                    s = 0.7f * std::sin (twoPi * ph1) + 0.3f * std::sin (twoPi * ph2);
                    break;
                case Sound::tambourine:
                {
                    s = white();
                    s -= onePole (s, hpZ, 5500.0f * tune);
                    s -= onePole (s, lpZ, 5500.0f * tune);
                    const float shake = 0.6f + 0.4f * std::sin (twoPi * 46.0f * t);
                    s *= 1.3f * shake * std::min (1.0f, t / 0.004f);
                    break;
                }
                case Sound::snap:
                    s = white();
                    s = onePole (s, lpZ, 3200.0f * tune + 1500.0f * p.tone);
                    s -= onePole (s, hpZ, 1500.0f * tune);
                    s *= t < 0.002f ? 2.2f : 1.4f;
                    break;
                default: break;
            }
            out[i] = std::tanh (s * 1.2f) * env * (0.1f + 0.9f * p.level);
        }
    }

    // The kit's colour.
    float lp = 0;
    const float a = kit.lowpassHz > 0 ? std::exp (-6.28318530718f * kit.lowpassHz / sr) : 0.0f;
    const float gain = 1.0f + 3.0f * kit.drive;
    const float norm = kit.drive > 0 ? std::tanh (gain) : 1.0f;
    for (int i = 0; i < frames; ++i)
    {
        float s = out[i];
        if (kit.drive > 0) s = std::tanh (s * gain) / norm * (1.0f - 0.25f * kit.drive);
        lp = (1.0f - a) * s + a * lp;
        out[i] = std::fabs (lp) < 1.0e-20f ? 0.0f : lp;
    }
    // Close the very end, where the vendored voice stops at about -60 dB.
    const int fade = std::min (frames, (int) (0.003f * sr));
    int last = frames - 1;
    while (last > 0 && out[last] == 0.0f) --last;
    for (int i = 0; i < fade && last - i >= 0; ++i) out[last - i] *= (float) i / (float) fade;
}

} // namespace sattari::inst
