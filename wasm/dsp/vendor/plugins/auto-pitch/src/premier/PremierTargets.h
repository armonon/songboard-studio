#pragma once
// Targets for the premier engine when it follows the Key and Scale controls, or MIDI.
// Same choice of notes as the classic code (scale, then the note mask), but answering for a
// fractional pitch. No allocation; pure C++.
#include <sattari_audio_core/premier/Contract.h>
#include <sattari_audio_core/premier/style/LegacyScales.h>
#include <cmath>

namespace sattari::autopitch
{
class KeyTargets final : public sattari::premier::TargetSource
{
public:
    /// noteMidi >= 0: that one note (MIDI Target). Otherwise the scale in the key, cut by the mask.
    void set (int scale, int root, int noteMask, int noteMidi) noexcept
    {
        using namespace sattari::premier::style;
        scale = scale < 0 ? 0 : scale > 12 ? 12 : scale;
        root = ((root % 12) + 12) % 12;
        int in = 0;
        for (int n = 0; n < 12; ++n)
            if ((kLegacyScaleMasks[(size_t) scale] >> n) & 1) in |= 1 << ((root + n) % 12);
        pcs = (noteMask & 0xfff) != 0 && (in & noteMask) != 0 ? in & noteMask : in;
        single = noteMidi;
    }

    sattari::premier::Target nearest (double midi, int, int) const noexcept override
    {
        sattari::premier::Target t;
        if (! std::isfinite (midi)) return t;
        if (single >= 0)
        {
            t.midi = single; t.gapBelowCents = t.gapAboveCents = 100; t.degree = single % 12;
            return t;
        }
        const int base = (int) std::floor (midi);
        int below = base, above = base + 1;
        for (int i = 0; i < 12 && ! has (below); ++i) --below;
        for (int i = 0; i < 12 && ! has (above); ++i) ++above;
        const int note = above - midi <= midi - below ? above : below;
        int lower = note - 1, upper = note + 1;
        for (int i = 0; i < 12 && ! has (lower); ++i) --lower;
        for (int i = 0; i < 12 && ! has (upper); ++i) ++upper;
        t.midi = note;
        t.gapBelowCents = (note - lower) * 100.0;
        t.gapAboveCents = (upper - note) * 100.0;
        t.degree = ((note % 12) + 12) % 12;
        return t;
    }

    bool same (const KeyTargets& o) const noexcept { return pcs == o.pcs && single == o.single; }

private:
    bool has (int m) const noexcept { return (pcs >> (((m % 12) + 12) % 12)) & 1; }
    int pcs = 0xfff, single = -1;
};
}
