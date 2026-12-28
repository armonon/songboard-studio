// "Chop a sample": finds onsets in the user's audio and keeps them as slice markers. The
// marker model (locked and deleted markers survive a new search) is the suite's
// SattariSliceTable.h, copied unchanged. GPLv3. Allocates: never call from the audio thread.
#include "inst_api.h"

#include "inst_SattariSliceTable.h"

#include <algorithm>
#include <cmath>
#include <new>
#include <vector>

struct sat_slices
{
    double sr = 48000.0;
    sattari::dsp::SliceTable table;
    std::vector<sattari::dsp::SliceTable::Candidate> candidates;
};

namespace
{

// Higher sensitivity, lower threshold.
float threshold (double sensitivity) { return (float) (0.05 + 0.6 * (1.0 - std::clamp (sensitivity, 0.0, 1.0))); }

// An onset is where loudness, or the loudness of the high band, jumps between short frames.
void find (const float* x, int frames, double sr, std::vector<sattari::dsp::SliceTable::Candidate>& out)
{
    out.clear();
    const int hop = std::max (16, (int) (sr * 0.004));
    const int win = hop * 2;
    const int count = frames / hop;
    if (count < 2) return;

    std::vector<double> sum ((size_t) frames + 1, 0.0), high ((size_t) frames + 1, 0.0);
    double top = 0.0;
    for (int i = 0; i < frames; ++i)
    {
        const double v = x[i], d = i > 0 ? (double) x[i] - x[i - 1] : (double) x[i];
        sum[(size_t) i + 1] = sum[(size_t) i] + v * v;
        high[(size_t) i + 1] = high[(size_t) i] + d * d;
    }
    auto energy = [&] (const std::vector<double>& s, long long from, long long to)
    {
        from = std::max (0LL, from);
        to = std::min ((long long) frames, to);
        return to > from ? std::max (0.0, s[(size_t) to] - s[(size_t) from]) / (double) (to - from) : 0.0;
    };
    for (int f = 0; f < count; ++f) top = std::max (top, energy (sum, (long long) f * hop, (long long) f * hop + win));
    if (top <= 1.0e-12) return;
    const double floor = top * 1.0e-4;                       // 40 dB under the loudest frame

    std::vector<double> rise ((size_t) count, 0.0);
    for (int f = 0; f < count; ++f)
    {
        const long long at = (long long) f * hop;
        const double now = energy (sum, at, at + win), before = energy (sum, at - win, at);
        const double nowHigh = energy (high, at, at + win), beforeHigh = energy (high, at - win, at);
        if (now < floor) continue;
        rise[(size_t) f] = std::max (0.0, std::log ((now + floor) / (before + floor)))
                         + 0.5 * std::max (0.0, std::log ((nowHigh + floor) / (beforeHigh + floor)));
    }

    const int reach = std::max (1, (int) (0.03 * sr / hop));     // one onset per 30 ms
    std::vector<std::pair<int, double>> peaks;
    for (int f = 0; f < count; ++f)
    {
        const double r = rise[(size_t) f];
        if (r < 0.4) continue;
        bool peak = true;
        for (int j = std::max (0, f - reach); j <= std::min (count - 1, f + reach) && peak; ++j)
            if (rise[(size_t) j] > r || (j < f && rise[(size_t) j] == r)) peak = false;
        if (! peak) continue;
        peaks.push_back ({ f, r });
    }

    for (const auto& [f, r] : peaks)
    {
        // Place it on the sample: the first one in the frame's neighbourhood that stands
        // clear of what came before.
        const long long from = std::max (0LL, (long long) f * hop - hop), to = std::min ((long long) frames, (long long) f * hop + win);
        float before = 0.0f, loudest = 0.0f;
        for (long long i = std::max (0LL, from - win); i < from; ++i) before = std::max (before, std::fabs (x[i]));
        for (long long i = from; i < to; ++i) loudest = std::max (loudest, std::fabs (x[i]));
        const float gate = std::min (std::max (before * 1.3f, loudest * 0.08f), loudest);
        long long at = from;
        while (at < to - 1 && std::fabs (x[at]) < gate) ++at;
        // and back to where the wave last crossed zero, at most 2 ms
        const long long limit = std::max (0LL, at - (long long) (0.002 * sr));
        while (at > limit && x[at] * x[at - 1] > 0.0f) --at;
        // Strength on a fixed scale (not against the loudest hit, which would hide quiet ones).
        out.push_back ({ at, (float) std::min (1.0, r / 6.0) });
    }
}

} // namespace

extern "C" {

sat_slices* sat_slices_create (double sampleRate)
{
    sat_slices* s = new (std::nothrow) sat_slices();
    if (s == nullptr) return nullptr;
    s->sr = sampleRate > 0 ? sampleRate : 48000.0;
    s->table.setMergeTolerance ((std::int64_t) (0.01 * s->sr));
    return s;
}

void sat_slices_destroy (sat_slices* s) { delete s; }

int sat_slices_detect (sat_slices* s, const float* mono, int frames, double sensitivity)
{
    if (s == nullptr || mono == nullptr || frames <= 0) return 0;
    find (mono, frames, s->sr, s->candidates);
    s->table.applyDetection (s->candidates, threshold (sensitivity));
    return s->table.activeCount();
}

int sat_slices_sensitivity (sat_slices* s, double sensitivity)
{
    if (s == nullptr) return 0;
    s->table.applyDetection (s->candidates, threshold (sensitivity));
    return s->table.activeCount();
}

void sat_slices_add (sat_slices* s, double frame) { if (s != nullptr) s->table.addMarker ((std::int64_t) frame); }
void sat_slices_move (sat_slices* s, double from, double to)
{
    if (s != nullptr) s->table.moveMarkerNear ((std::int64_t) from, (std::int64_t) to);
}
void sat_slices_remove (sat_slices* s, double frame) { if (s != nullptr) s->table.deleteMarkerNear ((std::int64_t) frame); }
int sat_slices_count (const sat_slices* s) { return s != nullptr ? s->table.activeCount() : 0; }

double sat_slices_at (const sat_slices* s, int index)
{
    if (s == nullptr) return -1.0;
    const auto active = s->table.active();
    return index >= 0 && index < (int) active.size() ? (double) active[(size_t) index].samplePos : -1.0;
}

double sat_slices_strength (const sat_slices* s, int index)
{
    if (s == nullptr) return 0.0;
    const auto active = s->table.active();
    return index >= 0 && index < (int) active.size() ? (double) active[(size_t) index].strength : 0.0;
}

}
