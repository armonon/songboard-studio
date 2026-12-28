#pragma once
// Turns today's Auto Pitch settings (scale number, key, note mask) into a Style that picks the
// same targets as the code at commit 7eb0d054, including exact half-way cases.
#include "Style.h"
#include <array>

namespace sattari::premier::style
{
/// The three places in today's plug-in that choose notes do not treat the note mask alike.
enum class LegacyPath
{
    studio,     // buildCorrectionFrame: nearest scale note, then the nearest allowed note to THAT
    live,       // Live Mode: nearest note that is in the scale and allowed
    polyphonic  // as live, but nothing allowed means no correction
};

constexpr std::array<const char*, 13> kLegacyScaleNames {
    "major", "minor", "chromatic", "dorian", "phrygian", "lydian", "mixolydian", "locrian",
    "harmonic minor", "melodic minor", "major pentatonic", "minor pentatonic", "blues"
};
// Bit n: n semitones above the key is in the scale.
constexpr std::array<int, 13> kLegacyScaleMasks {
    0xab5, 0x5ad, 0xfff, 0x6ad, 0x5ab, 0xad5, 0x6b5, 0x56b, 0x9ad, 0xaad, 0x295, 0x4a9, 0x4e9
};

/// scale 0..12, root 0 = C, noteMask bit 0 = C (0 means no mask), all as the plug-in stores them.
inline Style legacyStyle (int scale, int root, int noteMask, LegacyPath path = LegacyPath::studio)
{
    scale = scale < 0 ? 0 : scale > 12 ? 12 : scale;
    root = ((root % 12) + 12) % 12;
    noteMask &= 0xfff;
    auto inScale = [&] (int pc) { return (kLegacyScaleMasks[(size_t) scale] >> (((pc - root) % 12 + 12) % 12)) & 1; };
    auto allowed = [&] (int pc) { return noteMask == 0 || ((noteMask >> (((pc % 12) + 12) % 12)) & 1); };

    bool any = false;
    for (int pc = 0; pc < 12; ++pc) any = any || (inScale (pc) && allowed (pc));

    Style s;
    s.name = std::string (kLegacyScaleNames[(size_t) scale]);
    s.source = "equal temperament";
    s.tonicMidi = 60 + root;
    s.tiesGoUp = path == LegacyPath::studio && scale == 2;   // today's chromatic uses std::round
    s.units.resize (1);
    s.units[0].name = "scale";

    for (int n = 0; n < 12; ++n)
    {
        const int pc = (root + n) % 12;
        Degree d;
        d.cents = n * 100;
        d.role = n == 0 ? Role::home : Role::main;
        d.firmness = 1;
        if (path == LegacyPath::studio)
        {
            if (! inScale (pc)) continue;
            if (! allowed (pc) && any)
                for (int r = 1; r <= 12; ++r)
                {
                    if (inScale (pc - r + 24) && allowed (pc - r + 24)) { d.sendCents = -100.0 * r; break; }
                    if (inScale (pc + r) && allowed (pc + r))           { d.sendCents =  100.0 * r; break; }
                }
        }
        else if (path == LegacyPath::live)
        {
            if (any && ! (inScale (pc) && allowed (pc))) continue;   // nothing allowed: all twelve
        }
        else
        {
            if (! (inScale (pc) && allowed (pc))) continue;
        }
        s.units[0].degrees.push_back (d);
    }
    // Polyphonic with nothing allowed: a note that is skipped and has nowhere to go.
    if (s.units[0].degrees.empty()) { Degree d; d.sendCents = 0; s.units[0].degrees.push_back (d); }
    return s;
}
}
