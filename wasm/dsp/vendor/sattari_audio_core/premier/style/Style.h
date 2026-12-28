#pragma once
// The editable description of a singing style: which pitches are correct, and how firmly.
// Plain data. Compile it (CompiledStyle.h) before the audio thread uses it. Pure C++17.
#include "../Contract.h"
#include <cmath>
#include <string>
#include <vector>

namespace sattari::premier::style
{
constexpr int    kMaxUnits = 64, kMaxDegrees = 512, kMaxNext = 64, kMaxName = 512;
constexpr double kMaxCents = 9600.0;                    // limit for any note or offset
constexpr double kMinPeriodCents = 20.0;
constexpr int    kAnyRegister = 1000;

/// How important a note is. It sets the default firmness.
enum class Role : uint8_t { home, resting, main, passing };
/// When a note is allowed. A note that is not allowed for a direction does not exist in it.
enum class When : uint8_t { always, rising, falling };

inline float defaultFirmness (Role r) noexcept
{
    switch (r) { case Role::home: return 1.0f;  case Role::resting: return 0.95f;
                 case Role::main: return 0.85f; case Role::passing: return 0.65f; }
    return 0.85f;
}

struct Degree
{
    double cents = 0;                 // above the unit's home note
    Role   role = Role::main;
    When   when = When::always;
    double toleranceCents = 0;        // no-pull zone each side; capped at half the nearest gap
    float  firmness = -1;             // 0..1; below 0 means "from the role"
    double otherCents = kNone;        // second correct pitch: anything between the two is left alone
    double sendCents = kNone;         // skipped note: singing it goes to the note this far away
    int    fromRegister = -kAnyRegister, toRegister = kAnyRegister; // repeats in which it exists
    std::string name;

    float effectiveFirmness() const noexcept { return firmness >= 0 ? firmness : defaultFirmness (role); }
};

/// A jins, dang, pentachord, raga region or a whole scale.
struct Unit
{
    std::string name;
    double rootCents = 0;             // the unit's home, above the style's tonic
    std::string fill;                 // unit that supplies the notes outside this unit's own range
    std::vector<std::string> next;    // units that may follow; empty means any
    std::vector<Degree> degrees;
};

struct Style
{
    std::string name, source;         // source: "theory", "equal temperament", "ours", ...
    double tonicMidi = 60;            // home note, fractional MIDI
    double trimCents = 0;             // fine tuning of the home note
    double referenceHz = 440;         // the A that MIDI 69 stands for (used by the pitch tracker)
    double periodCents = 1200;        // repeat interval; 0 means the notes do not repeat
    bool   tiesGoUp = false;          // exactly half way: false picks the lower note
    std::vector<Unit> units;

    double homeMidi() const noexcept { return tonicMidi + trimCents / 100.0; }

    int unitIndex (const std::string& n) const noexcept
    {
        for (size_t i = 0; i < units.size(); ++i)
            if (units[i].name == n) return (int) i;
        return -1;
    }

    /// Move one note (and its second pitch, if any) by `deltaCents`, e.g. +1. Recompile afterwards.
    bool nudge (int unit, int degree, double deltaCents) noexcept
    {
        if (unit < 0 || unit >= (int) units.size() || degree < 0 || degree >= (int) units[(size_t) unit].degrees.size())
            return false;
        auto& d = units[(size_t) unit].degrees[(size_t) degree];
        if (! std::isfinite (deltaCents) || std::abs (d.cents + deltaCents) > kMaxCents
            || std::abs (d.otherCents + deltaCents) > kMaxCents) return false;
        d.cents += deltaCents;
        d.otherCents += deltaCents;   // NaN stays NaN
        return true;
    }

    /// One unit holding the whole scale.
    static Style scale (std::string styleName, const std::vector<double>& cents, double period = 1200.0)
    {
        Style s; s.name = std::move (styleName); s.periodCents = period;
        s.units.resize (1); s.units[0].name = "scale";
        for (double c : cents)
        {
            Degree d; d.cents = c; d.role = c == 0 ? Role::home : Role::main;
            s.units[0].degrees.push_back (d);
        }
        return s;
    }
};
}
