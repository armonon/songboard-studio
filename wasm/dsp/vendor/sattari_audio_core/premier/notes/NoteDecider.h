#pragma once
// Note decisions: correct the settled centre of each note, keep everything else as sung.
// One set of rules for all three forms; they differ only in how far ahead they may look:
//   live        lookaheadMs = 0        causal
//   look-ahead  lookaheadMs = kLookaheadMs (after a 30 ms LookaheadTracker: 150 ms in all)
//   phrase      decidePhrase()         whole take, for the note editor
// prepare() allocates. push(), flush(), reset() and addEdit() do not.
// TargetSource must give the same answer for the same question. Note targets are never
// chosen from the moving pitch (the hard settings aside, and only for slides/ornaments).
// A target is the same note when unit and degree match and it moved by no more than a
// two-pitch note is wide (300 cents): inside a two-pitch note's free zone Target.midi is the
// sung pitch, so midi alone says nothing. A style repeating every 300 cents or less would
// therefore blur its repeats together.
#include "../Contract.h"
#include "NoteControls.h"
#include <algorithm>
#include <array>
#include <cmath>
#include <utility>
#include <vector>

namespace sattari::premier::notes
{
struct TimedDecision
{
    int64_t sample = 0;
    double sungMidi = kNone;
    int noteId = 0;          // 0 = none
    Decision decision;
};

struct NoteInfo
{
    int id = 0;
    int64_t start = 0, end = 0;
    double centreMidi = kNone;
    Target target;
    Reason reason = Reason::none;
    float confidence = 0;
};

struct Edit { int64_t start = 0, end = 0; double targetMidi = kNone; };

class NoteDecider
{
public:
    static constexpr double kNodeMs = 5.0;
    static constexpr double kLookaheadMs = 120.0;   // with a 30 ms LookaheadTracker: 150 ms

    void prepare (double sampleRate, const TargetSource* source, double lookaheadMs = 0,
                  double maxSeconds = 20.0)
    {
        sr = sampleRate > 0 ? sampleRate : 48000.0;
        targets = source;
        nodeLen = std::max (1, (int) std::lround (sr * kNodeMs * 0.001));
        lookahead = (int64_t) std::llround (std::max (0.0, lookaheadMs) * 0.001 * sr);
        const double held = std::max (0.0, lookaheadMs) * 0.001 + 0.5;
        // frames arrive about once per millisecond, never faster than every 0.5 ms
        frames.assign ((size_t) (std::min (held, maxSeconds + 1.0) * 2000.0) + 64, {});
        nodes.assign ((size_t) (std::max (maxSeconds, 8.0) * 1000.0 / kNodeMs) + 64, {});
        noteRing.assign (std::max<size_t> (512, nodes.size() / 8), {});
        scratch.reserve (4096);
        edits.reserve (256);
        reset();
    }

    void setControls (const Controls& c) noexcept { ctl = c; }
    /// A new style (from StyleSlot, say). Held notes forget their target and choose afresh.
    void setTargets (const TargetSource* source) noexcept
    {
        if (source == targets) return;
        targets = source;
        for (auto& n : noteRing) { n.target = {}; n.switchCount = 0; n.free = false; }
    }
    const Controls& controls() const noexcept { return ctl; }

    void reset() noexcept
    {
        frameHead = frameTail = 0;
        nodeCount = 0;
        nextNoteId = 1;
        current = 0;
        chased = {};
        chased.midi = kNone;
        sent = kNone;
        nodeStart = -1;
        bucketCount = 0;
        for (auto& n : noteRing) n = {};
        clearRun();
        smooth = 0; smoothNote = 0; lastOut = -1; voicedOut = false;
    }

    /// The user's own target for a stretch of the take. Returns false when full.
    bool addEdit (const Edit& e) noexcept
    {
        if (edits.size() >= edits.capacity()) return false;
        edits.push_back (e);
        return true;
    }
    void clearEdits() noexcept { edits.clear(); }

    /// Feed one tracker frame. Returns true when `out` holds a decision (for an earlier
    /// sample if looking ahead).
    bool push (const PitchFrame& f, TimedDecision& out) noexcept
    {
        if (nodeStart < 0) nodeStart = f.sample;
        while (f.sample >= nodeStart + nodeLen) closeNode();
        if (bucketCount < (int) bucket.size()) bucket[(size_t) bucketCount++] = f;

        if (frameHead - frameTail >= (int64_t) frames.size()) ++frameTail;
        frames[(size_t) (frameHead % (int64_t) frames.size())] = { f, nodeCount };
        ++frameHead;

        if (frameTail < frameHead && f.sample - oldest().frame.sample >= lookahead)
        {
            emit (out);
            return true;
        }
        return false;
    }

    /// After the last frame: call until it returns false.
    bool flush (TimedDecision& out) noexcept
    {
        if (bucketCount > 0) closeNode();
        if (frameTail >= frameHead) return false;
        emit (out);
        return true;
    }

    /// Notes still held, oldest first. Not for the audio thread.
    std::vector<NoteInfo> notes() const
    {
        std::vector<NoteInfo> v;
        for (const auto& n : noteRing)
            if (n.id > 0 && n.hasCentre)
                v.push_back ({ n.id, n.start, n.end, n.centre, n.target, n.reason, n.confidence });
        std::sort (v.begin(), v.end(), [] (const NoteInfo& a, const NoteInfo& b) { return a.id < b.id; });
        return v;
    }

private:
    enum class Kind : uint8_t { unvoiced, moving, settled, ornament };
    struct Held { PitchFrame frame; int64_t node = 0; };
    struct Node
    {
        int64_t sample = 0;
        double midi = kNone;        // median of the frames in it
        double core = kNone;        // vibrato-free pitch, settled nodes only
        double drift = 0;           // cents of slow movement around the centre, held through ornaments
        float weight = 0;
        float figureCents = 0;
        bool figure = false;
        int note = 0;
        Kind kind = Kind::unvoiced;
    };
    struct Note
    {
        int id = 0;
        int64_t firstNode = 0, lastNode = 0, start = 0, end = 0;
        double centre = kNone;
        double previousCentre = kNone;
        Target target;
        bool hasCentre = false;
        int switchCount = 0;
        bool vibratoChecked = false; // its target was checked once against a whole vibrato cycle
        bool ageChecked = false;     // and once against its mean, when it had lasted kAgeMs
        float confidence = 0;
        int coreNodes = 0;
        double driftState = 0;
        bool free = false;           // inside a two-pitch note's free zone (or nowhere to go)
        Reason reason = Reason::none;
        double figureCents = 0;      // a trill or gamaka: the one offset for all of it
        int64_t figureUntil = -1;    // last node the figure was still going
    };
    struct Turn { int64_t node; double midi; };

    static int msToNodes (double ms) noexcept { return std::max (1, (int) std::lround (ms / kNodeMs)); }
    Node& node (int64_t i) noexcept { return nodes[(size_t) (i % (int64_t) nodes.size())]; }
    bool nodeHeld (int64_t i) const noexcept { return i >= 0 && i < nodeCount && i >= nodeCount - (int64_t) nodes.size(); }
    Note* note (int id) noexcept
    {
        if (id <= 0) return nullptr;
        Note& n = noteRing[(size_t) id % noteRing.size()];
        return n.id == id ? &n : nullptr;
    }
    Held& oldest() noexcept { return frames[(size_t) (frameTail % (int64_t) frames.size())]; }

    void clearRun() noexcept
    {
        turnCount = 0; zigDir = 0; extreme = 0; extremeNode = 0; zigStarted = false;
        runStart = nodeCount; gap = 0; pending = 0; ornament = false; jumpedUp = false;
        ornamentFrom = 0; vibratoHalf = 0; nearCentre = 0;
    }

    static float frameWeight (const PitchFrame& f) noexcept
    {
        return std::isfinite (f.midi) ? std::max (0.0f, f.voicing) * f.confidence : 0.0f;
    }

    // ---------------------------------------------------------------- analysis
    void closeNode() noexcept
    {
        std::array<double, 16> v {};
        int n = 0;
        float w = 0;
        for (int i = 0; i < bucketCount; ++i)
            if (std::isfinite (bucket[(size_t) i].midi) && bucket[(size_t) i].voicing > 0.25f && n < (int) v.size())
            {
                v[(size_t) n++] = bucket[(size_t) i].midi;
                w += frameWeight (bucket[(size_t) i]);
            }
        const bool voiced = n > 0 && n * 2 >= bucketCount;
        const int64_t index = nodeCount++;
        Node& nd = node (index);
        nd = {};
        nd.sample = nodeStart;
        nodeStart += nodeLen;
        bucketCount = 0;
        if (voiced)
        {
            std::sort (v.begin(), v.begin() + n);
            nd.midi = 0.5 * (v[(size_t) ((n - 1) / 2)] + v[(size_t) (n / 2)]);
            nd.weight = w / (float) n;
            nd.kind = Kind::moving;
        }
        step (index);
    }

    void step (int64_t i) noexcept
    {
        Node& nd = node (i);
        if (nd.kind == Kind::unvoiced)
        {
            if (++gap > msToNodes (60)) { current = 0; clearRun(); runStart = i + 1; }
            else nd.note = current;
            return;
        }
        gap = 0;
        Note* cur = note (current);
        if (cur == nullptr) { cur = newNote (i, i, kNone); }
        nd.note = cur->id;
        cur->lastNode = i;
        cur->end = nd.sample + nodeLen;

        // a fast flip: tahrir, or a leap
        double jump = 0;
        for (int back = 1; back <= 3; ++back)
            if (nodeHeld (i - back) && i - back >= runStart && std::isfinite (node (i - back).midi))
            {
                const double d = (nd.midi - node (i - back).midi) * 100.0;
                if (std::abs (d) > std::abs (jump)) jump = d;
            }
        // A flip is an ornament ON a note. Before there is a note to flip from (speech, rap,
        // a rough onset) a jump is just the pitch moving; and an ornament that stops flipping
        // is over.
        if (ornament && i - lastJump > msToNodes (250)) ornament = false;
        if (std::abs (jump) > 150.0 && (cur->hasCentre || ornament))
        {
            if (! ornament) { ornament = true; ornamentFrom = i; jumpedUp = jump > 0; }
            turnCount = 0; zigStarted = false; vibratoHalf = 0; lastJump = i;
        }

        zigzag (i, nd.midi);
        figure (*cur, i);

        double vibAnchor = kNone;
        const bool vib = vibrato (i, nd.midi, vibAnchor);

        const int shortN = msToNodes (std::max (30.0, ctl.settlingMs));
        double flat = kNone;
        bool plateau = stableSpan (i, shortN, flat);
        // only while that vibrato is still going on, and only inside the pitch it covered
        if (plateau && vibratoHalf > 0 && turnCount > 0
            && i - turns[(size_t) turnCount - 1].node < vibratoHalf * 8 / 5 + 2
            && flat >= vibratoLow - 0.1 && flat <= vibratoHigh + 0.1)
            plateau = false;     // the top of a vibrato cycle is not a new note

        double anchor = vib ? vibAnchor : plateau ? flat : kNone;
        double away = kNone;
        const bool left = ! std::isfinite (anchor) && cur->hasCentre && departed (*cur, i, away);
        if (left) anchor = away;

        if (std::isfinite (anchor))
        {
            if (! cur->hasCentre)
            {
                accept (*cur, i, anchor, shortN, vib);
                ornament = false;
            }
            else
            {
                if (isOtherNote (*cur, anchor))
                {
                    double longFlat = kNone;
                    const int longN = msToNodes (std::max (ornament && jumpedUp ? 110.0 : 80.0, ctl.settlingMs));
                    const bool proven = vib || left || stableSpan (i, longN, longFlat);
                    if (++pending >= msToNodes (ctl.holdMs) && proven)
                    {
                        int64_t split = splitPoint (i, cur->firstNode, cur->centre, anchor);
                        // vibrato wider than the step keeps crossing back: the swings
                        // that proved the new note already belonged to it
                        if (vib && turns[(size_t) turnCount - 3].node > cur->firstNode + 1)
                            split = std::min (split, turns[(size_t) turnCount - 3].node);
                        const double prevCentre = cur->centre;
                        Note* next = newNote (split, i, prevCentre);
                        cur = note (current == 0 ? 0 : next->id);
                        if (Note* old = note (next->id - 1)) { old->lastNode = split - 1; old->end = node (split).sample; }
                        for (int64_t k = split; k <= i; ++k)
                            if (nodeHeld (k)) { node (k).note = next->id; node (k).core = kNone;
                                                if (node (k).kind == Kind::settled) node (k).kind = Kind::moving; }
                        accept (*next, i, anchor, left ? msToNodes (kAwayMs) : vib ? shortN : longN, vib || left);
                        if (Note* old = note (next->id - 1)) recentre (*old);
                        cur = next;
                        ornament = false;
                        pending = 0;
                    }
                }
                else
                {
                    pending = 0;
                    ornament = false;
                    settle (*cur, i, anchor);
                    if (vib && ! cur->vibratoChecked) { cur->vibratoChecked = true; recheck (*cur, anchor, evenVibrato()); }
                }
            }
        }
        else if (cur->hasCentre && ornament)
        {
            nearCentre = std::abs (nd.midi - cur->centre) * 100.0 < 60.0 ? nearCentre + 1 : 0;
            if (nearCentre >= msToNodes (30) && i - lastJump > msToNodes (30)) ornament = false;
        }

        if (node (i).kind == Kind::moving && (ornament || reversing (i)))
            node (i).kind = Kind::ornament;
        if (ornament)
            node (i).kind = Kind::ornament;
        if (cur->hasCentre)
        {
            recentre (*cur);
            if (! cur->ageChecked && ! ornament && cur->figureUntil < i && i - cur->firstNode >= msToNodes (kAgeMs))
            {
                cur->ageChecked = true;
                double middle = 0;
                if (meanOver (i, msToNodes (kAgeMs) * 5 / 6, middle)) recheck (*cur, middle);
            }
            Node& now = node (i);
            if (std::isfinite (now.core))     // slow movement only: vibrato stays out of it
                cur->driftState += ((now.core - cur->centre) * 100.0 - cur->driftState)
                                   * (1.0 - std::exp (-kNodeMs / 250.0));
            now.drift = cur->driftState;
        }
        if (cur->figureUntil >= i)
        {
            // mark the whole figure, including the part that proved it where still unplayed
            const int64_t from = turnCount >= 3 ? turns[(size_t) turnCount - 3].node : i;
            for (int64_t k = from; k <= i; ++k)
                if (nodeHeld (k) && node (k).kind != Kind::unvoiced)
                { node (k).figure = true; node (k).figureCents = (float) cur->figureCents; node (k).kind = Kind::ornament; }
        }
    }

    Note* newNote (int64_t first, int64_t now, double previousCentre) noexcept
    {
        // a figure does not end because the note was relabelled in the middle of it
        double figureCents = 0;
        int64_t figureUntil = -1;
        if (const Note* before = note (current)) { figureCents = before->figureCents; figureUntil = before->figureUntil; }
        const int id = nextNoteId++;
        Note& n = noteRing[(size_t) id % noteRing.size()];
        n = {};
        n.id = id;
        n.firstNode = first;
        n.lastNode = now;
        n.start = node (first).sample;
        n.end = node (now).sample + nodeLen;
        n.previousCentre = previousCentre;
        if (figureUntil >= now) { n.figureCents = figureCents; n.figureUntil = figureUntil; }
        current = id;
        return &n;
    }

    // mark the span that proved the note as settled
    void accept (Note& n, int64_t i, double anchor, int span, bool vib) noexcept
    {
        const int64_t from = vib && turnCount >= 3 && turns[(size_t) turnCount - 3].node < i - span + 1
                                 ? turns[(size_t) turnCount - 3].node : i - span + 1;
        for (int64_t k = std::max (from, n.firstNode); k <= i; ++k)
            if (nodeHeld (k) && node (k).kind != Kind::unvoiced)
            {
                node (k).core = vib ? anchor : node (k).midi;
                node (k).kind = Kind::settled;
                ++n.coreNodes;
            }
        n.hasCentre = true;
        recentre (n);
    }

    void settle (Note& n, int64_t i, double anchor) noexcept
    {
        node (i).core = anchor;
        node (i).kind = Kind::settled;
        ++n.coreNodes;
        // the path between two settled parts of one note was vibrato or a small wobble
        for (int64_t k = i - 1; k > i - msToNodes (250) && k >= n.firstNode && nodeHeld (k); --k)
        {
            if (node (k).kind == Kind::settled || node (k).kind == Kind::ornament) break;
            if (node (k).kind == Kind::moving && std::abs (node (k).midi - anchor) * 100.0 < 120.0 && turnCount >= 2)
            { node (k).kind = Kind::settled; node (k).core = anchor; }
        }
    }

    static bool sameNote (const Target& a, const Target& b) noexcept
    {
        return a.unit == b.unit && a.degree == b.degree && std::abs (a.midi - b.midi) <= 3.0001;
    }

    bool isOtherNote (const Note& n, double anchor) const noexcept
    {
        const double away = (anchor - n.centre) * 100.0;
        if (std::abs (away) > 150.0 && (targets == nullptr || ! std::isfinite (n.target.midi)
                                        || ! sameNote (targets->nearest (anchor, 0, ctl.unit), n.target))) return true;
        if (targets == nullptr || ! std::isfinite (n.target.midi)) return std::abs (away) > 70.0;
        if (sameNote (targets->nearest (anchor, 0, ctl.unit), n.target)) return false;
        const double e = (anchor - n.target.midi) * 100.0;
        const double g = e >= 0 ? n.target.gapAboveCents : n.target.gapBelowCents;
        const double share = ctl.holdWithinNote ? std::max (0.0, ctl.holdShare) : 0.0;
        return std::abs (e) > g * (0.5 + share) && std::abs (away) > std::min (70.0, 0.5 * g);
    }

    static constexpr double kAwayMs = 160;
    static constexpr double kAgeMs = 300;
    static constexpr double kRecheckShare = 0.07, kRecheckMs = 350, kEvenShare = 0.05, kEvenMs = 500;
    static constexpr double kAheadMs = 30;      // look-ahead: pitch averaged this far each side
    static constexpr double kAheadReach = 1.0;  // look-ahead: share of the gap followed to
    static constexpr double kAheadStep = 9.9;   // following a moving pitch, live or ahead: most the correction may change, cents per ms
    static constexpr double kChaseMs = 15;      // live: how fast the followed part arrives
    static constexpr double kChaseReach = 0.6;  // share of the gap a moving pitch is followed to
    static constexpr double kChaseHold = 0.35;  // past the midpoint, before a note, to change target

    // Wide vibrato on a new note never holds still. If the pitch has stayed to one side of
    // the current target for longer than a vibrato cycle half can, it has moved on.
    bool departed (const Note& n, int64_t i, double& middle) noexcept
    {
        if (targets == nullptr || ornament || ! std::isfinite (n.target.midi)) return false;
        const int count = msToNodes (kAwayMs);
        if (i - count + 1 < std::max (runStart, n.firstNode)) return false;
        double lo = 1.0e9, hi = -1.0e9;
        for (int64_t k = i - count + 1; k <= i; ++k)
        {
            if (! nodeHeld (k) || node (k).kind == Kind::unvoiced) return false;
            lo = std::min (lo, node (k).midi); hi = std::max (hi, node (k).midi);
        }
        if (hi - lo > 1.6 || lastJump > i - count) return false;
        // the middle of the last swing, not of the span: the span may still hold the slide in
        if (turnCount < 2) return false;
        const Turn a = turns[(size_t) turnCount - 2], b = turns[(size_t) turnCount - 1];
        if (a.node < i - count + 1 || std::abs (b.midi - a.midi) < 0.25) return false;
        middle = 0.5 * (a.midi + b.midi);
        if (sameNote (targets->nearest (middle, 0, ctl.unit), n.target)) return false;
        const bool above = middle > n.target.midi;
        const double gap = (above ? n.target.gapAboveCents : n.target.gapBelowCents) / 100.0;
        const double nearest = above ? lo - n.target.midi : n.target.midi - hi;
        return nearest > 0.25 * gap;
    }

    int64_t splitPoint (int64_t i, int64_t first, double oldCentre, double newAnchor) noexcept
    {
        const double mid = 0.5 * (oldCentre + newAnchor);
        const double sign = newAnchor > oldCentre ? 1.0 : -1.0;
        int64_t k = i;
        while (k - 1 > first && nodeHeld (k - 1) && i - k < msToNodes (600)
               && node (k - 1).kind != Kind::unvoiced && sign * (node (k - 1).midi - mid) > 0)
            --k;
        return std::max (k, first + 1 <= i ? first + 1 : i);
    }

    void zigzag (int64_t i, double p) noexcept
    {
        constexpr double h = 0.20;    // semitones of retrace that confirm a turn
        if (! zigStarted) { zigStarted = true; zigDir = 0; extreme = p; extremeNode = i; return; }
        if (zigDir == 0)
        {
            if (p > extreme + h) { zigDir = 1; extreme = p; extremeNode = i; }
            else if (p < extreme - h) { zigDir = -1; extreme = p; extremeNode = i; }
            return;
        }
        if ((p - extreme) * zigDir > 0) { extreme = p; extremeNode = i; return; }
        if ((extreme - p) * zigDir > h)
        {
            if (turnCount == (int) turns.size())
            {
                std::copy (turns.begin() + 1, turns.end(), turns.begin());
                --turnCount;
            }
            turns[(size_t) turnCount++] = { extremeNode, extreme };
            zigDir = -zigDir; extreme = p; extremeNode = i;
        }
    }

    // three turns, two swings of believable rate and size
    bool vibrato (int64_t i, double p, double& anchor) noexcept
    {
        if (turnCount < 3) return false;
        const Turn a = turns[(size_t) turnCount - 3], b = turns[(size_t) turnCount - 2], c = turns[(size_t) turnCount - 1];
        const double d1 = (double) (b.node - a.node) * kNodeMs, d2 = (double) (c.node - b.node) * kNodeMs;
        const double s1 = std::abs (b.midi - a.midi) * 100.0, s2 = std::abs (c.midi - b.midi) * 100.0;
        if (d1 < 40 || d2 < 40 || d1 > 160 || d2 > 160) return false;
        if (d1 > 1.8 * d2 || d2 > 1.8 * d1) return false;
        if (s1 < 25 || s2 < 25 || s1 > 420 || s2 > 420 || s1 > 2.2 * s2 || s2 > 2.2 * s1) return false;
        // the two tops (or two bottoms) must line up, or this is travel between notes
        if (std::abs (c.midi - a.midi) * 100.0 > 0.45 * std::min (s1, s2) + 8.0) return false;
        if (a.node < lastJump) return false;
        if ((double) (i - c.node) * kNodeMs > 1.5 * std::max (d1, d2)) return false;
        const double mid = (a.midi + 2 * b.midi + c.midi) * 0.25;
        if (std::abs (p - mid) * 100.0 > 0.75 * std::max (s1, s2) + 20.0) return false;
        anchor = mid;
        vibratoLow = std::min ({ a.midi, b.midi, c.midi });
        vibratoHigh = std::max ({ a.midi, b.midi, c.midi });
        vibratoHalf = (int) ((c.node - a.node) / 2);
        return true;
    }

    // A trill or gamaka is two alternating pitches, not one pitch with a wobble on it. By
    // pitch alone a rounded semitone trill IS a wide vibrato, so this only ever moves the
    // figure by what both of its own notes are out, and otherwise leaves it as sung.
    void figure (Note& n, int64_t i) noexcept
    {
        if (targets == nullptr || turnCount < 3) return;
        const Turn a = turns[(size_t) turnCount - 3], b = turns[(size_t) turnCount - 2], c = turns[(size_t) turnCount - 1];
        const int longest = msToNodes (170);
        if (b.node - a.node > longest || c.node - b.node > longest || i - c.node > longest) return;
        const double other = 0.5 * (a.midi + c.midi);
        const double swing = std::abs (b.midi - other);
        const bool going = n.figureUntil >= i;
        // Speech and rap swing widely too, but not in time. Short of exactly clean notes, a
        // figure starts only after evenly spaced turns with nothing unvoiced between them.
        bool timed = false, homeAndAway = false;
        if (turnCount >= 4)
        {
            const Turn d = turns[(size_t) turnCount - 4];
            const int64_t h1 = a.node - d.node, h2 = b.node - a.node, h3 = c.node - b.node;
            const int64_t lo = std::min ({ h1, h2, h3 }), hi = std::max ({ h1, h2, h3 });
            timed = lo >= msToNodes (40) && hi <= longest && hi <= lo * 18 / 10 + 1;
            for (int64_t k = d.node; timed && k <= i; ++k)
                timed = nodeHeld (k) && node (k).kind != Kind::unvoiced;
            // gamaka: one side comes back to the same pitch while the other wanders.
            // A wide vibrato moves both sides together.
            const double p = std::abs (c.midi - a.midi), q = std::abs (b.midi - d.midi);
            homeAndAway = std::min (p, q) <= 0.12 && std::max (p, q) >= 0.35;
        }
        const Target one = targets->nearest (b.midi, 0, ctl.unit), two = targets->nearest (other, 0, ctl.unit);
        if (! std::isfinite (one.midi) || ! std::isfinite (two.midi)) return;
        const double e1 = (b.midi - one.midi) * 100.0, e2 = (other - two.midi) * 100.0;
        const bool differ = ! sameNote (one, two);

        // how much of the time is spent out at the two pitches: a sine gives about half
        const double middle = 0.5 * (b.midi + other);
        int out = 0, all = 0;
        for (int64_t k = a.node; k <= c.node; ++k)
            if (nodeHeld (k) && std::isfinite (node (k).midi))
            { ++all; out += std::abs (node (k).midi - middle) > 0.35 * swing; }
        const bool dwelling = all > 0 && out >= 0.68 * all;

        const Target mid = targets->nearest (middle, 0, ctl.unit);
        const double g = std::min (mid.gapAboveCents, mid.gapBelowCents);
        const double midOff = std::abs (middle - mid.midi) * 100.0 / std::max (1.0, g);

        const double lim = std::min (1.0, g / 100.0);      // close-set notes ask for closer
        const bool on1 = std::abs (e1) <= 22 * lim, on2 = std::abs (e2) <= 22 * lim;
        double cents = 0;
        bool is = false;
        if (! going && ! timed && ! (differ && std::abs (e1) <= 6 * lim && std::abs (e2) <= 6 * lim)) return;
        if (differ && std::abs (e1) <= 6 * lim && std::abs (e2) <= 6 * lim && midOff >= 0.28) is = true;  // both clean
        else if (dwelling && (on1 || on2) && midOff >= 0.2 && (differ || swing >= 0.9))
        {
            cents = -((on1 ? e1 : 0.0) + (on2 ? e2 : 0.0)) / ((on1 ? 1 : 0) + (on2 ? 1 : 0));
            is = true;
        }
        else if (differ && std::abs (e1) <= 16 * lim && std::abs (e2) <= 16 * lim && midOff >= 0.33)
            is = true;      // both nearly home: more likely a trill than a note sung that far out
        else if (swing >= 1.6 && homeAndAway && (std::abs (e1) <= 20 * lim || std::abs (e2) <= 20 * lim)) is = true; // wider than any vibrato
        // once it is a figure, one note staying home keeps it one
        if (! is && going && (std::abs (e1) <= 15 * lim || std::abs (e2) <= 15 * lim)) { is = true; cents = n.figureCents; }
        if (! is) return;
        n.figureCents = cents;
        n.figureUntil = i + msToNodes (120);
    }

    // several reversals, too fast or uneven to be vibrato
    bool reversing (int64_t i) noexcept
    {
        if (turnCount < 2) return false;
        const Turn b = turns[(size_t) turnCount - 2], c = turns[(size_t) turnCount - 1];
        return (double) (i - b.node) * kNodeMs < 200 && std::abs (c.midi - b.midi) > 0.8
               && (double) (c.node - b.node) * kNodeMs < 100;
    }

    bool stableSpan (int64_t i, int count, double& middle) noexcept
    {
        std::array<double, 64> v {};
        count = std::min (count, (int) v.size());
        if (i - count + 1 < runStart) return false;
        int n = 0;
        for (int64_t k = i - count + 1; k <= i; ++k)
        {
            if (! nodeHeld (k) || node (k).kind == Kind::unvoiced) return false;
            v[(size_t) n++] = node (k).midi;
        }
        // a slow steady slide is not a plateau
        double head = 0, tail = 0;
        const int q = std::max (1, n / 3);
        for (int k = 0; k < q; ++k) { head += v[(size_t) k]; tail += v[(size_t) (n - 1 - k)]; }
        if (std::abs (tail - head) / q > 0.22) return false;
        // the top of a slow wide vibrato stays within range too, but it bends
        double middleThird = 0;
        const int from = (n - q) / 2;
        for (int k = 0; k < q; ++k) middleThird += v[(size_t) (from + k)];
        if (std::abs (middleThird - 0.5 * (head + tail)) / q > 0.08) return false;
        std::sort (v.begin(), v.begin() + n);
        if (v[(size_t) n - 1] - v[0] > 0.35) return false;
        middle = v[(size_t) (n / 2)];
        return true;
    }

    // weighted median of the settled pitch; short notes lean on their end
    void recentre (Note& n) noexcept
    {
        scratch.clear();
        const int64_t last = std::min (n.lastNode, nodeCount - 1);
        const int64_t lenNodes = last - n.firstNode + 1;
        const bool shortNote = lenNodes < msToNodes (600);
        double total = 0, conf = 0;
        for (int64_t k = last; k >= n.firstNode && nodeHeld (k) && scratch.size() < scratch.capacity(); --k)
        {
            const Node& nd = node (k);
            if (nd.note != n.id || ! std::isfinite (nd.core)) continue;
            double w = std::max (0.05f, nd.weight);
            conf += nd.weight;
            if (shortNote && last - k < msToNodes (150)) w *= 2.0;
            scratch.push_back ({ nd.core, w });
            total += w;
        }
        if (scratch.empty()) { n.hasCentre = false; return; }
        std::sort (scratch.begin(), scratch.end());
        double run = 0;
        for (size_t k = 0; k < scratch.size(); ++k)
        {
            run += scratch[k].second;
            if (run >= total * 0.5) { n.centre = scratch[k].first; break; }
        }
        n.confidence = (float) std::clamp (conf / (double) scratch.size(), 0.0, 1.0);
        choose (n);
    }

    // Mean pitch of the last nodes, if they are one voiced stretch that is going nowhere.
    bool meanOver (int64_t i, int count, double& middle) noexcept
    {
        double early = 0, late = 0, lo = 1.0e9, hi = -1.0e9;
        const int half = count / 2;
        for (int k = 0; k < 2 * half; ++k)
        {
            if (! nodeHeld (i - k) || node (i - k).kind == Kind::unvoiced) return false;
            (k < half ? late : early) += node (i - k).midi;
            lo = std::min (lo, node (i - k).midi); hi = std::max (hi, node (i - k).midi);
        }
        middle = (early + late) / (2 * half);
        // a scoop or slide has no centre yet; wide vibrato is for its own cycle to judge
        return std::abs (early - late) / half < 0.10 && hi - lo < 0.6;
    }

    // The last two swings match in length and size; a rap line that wanders does not.
    bool evenVibrato() const noexcept
    {
        const Turn a = turns[(size_t) turnCount - 3], b = turns[(size_t) turnCount - 2], c = turns[(size_t) turnCount - 1];
        const double d1 = (double) (b.node - a.node), d2 = (double) (c.node - b.node);
        const double s1 = std::abs (b.midi - a.midi), s2 = std::abs (c.midi - b.midi);
        return std::max (d1, d2) <= 1.35 * std::min (d1, d2) && std::max (s1, s2) <= 1.4 * std::min (s1, s2);
    }

    // The first estimate of a note with vibrato is one side of a swing. Once a whole cycle has been
    // heard, its middle decides once, without the hold margin; so does its mean at kAgeMs.
    void recheck (Note& n, double middle, bool even = false) noexcept
    {
        if (targets == nullptr || ! std::isfinite (n.target.midi)) return;
        const Target t = targets->nearest (middle, 0, ctl.unit);
        if (! std::isfinite (t.midi) || sameNote (t, n.target)) return;
        // Moving a note while it sounds is heard, so only on clear evidence, and early. Even vibrato
        // is surer evidence than a mean or a wandering voice, and takes a cycle to show itself.
        const double e = (middle - n.target.midi) * 100.0;
        const double g = e >= 0 ? n.target.gapAboveCents : n.target.gapBelowCents;
        if (std::abs (e) < g * (0.5 + (even ? kEvenShare : kRecheckShare))
            || nodeCount - n.firstNode > msToNodes (even ? kEvenMs : kRecheckMs)) return;
        n.target = t;
        n.switchCount = 0;
        // what the wrong side of the swing left behind would pull the choice back
        for (int64_t k = n.firstNode; k <= n.lastNode; ++k)
            if (nodeHeld (k) && node (k).note == n.id && std::isfinite (node (k).core)) node (k).core = middle;
    }

    void choose (Note& n) noexcept
    {
        if (targets == nullptr) return;
        int direction = 0;
        if (ctl.followDirection && std::isfinite (n.previousCentre))
            direction = n.centre > n.previousCentre + 0.1 ? 1 : n.centre < n.previousCentre - 0.1 ? -1 : 0;
        const Target t = targets->nearest (n.centre, direction, ctl.unit);
        if (! std::isfinite (n.target.midi) || ! std::isfinite (t.midi) || ! ctl.holdWithinNote)
        { n.target = t; n.switchCount = 0; }
        else if (sameNote (t, n.target)) { n.target = t; n.switchCount = 0; }
        else
        {
            const double e = (n.centre - n.target.midi) * 100.0;
            const double g = e >= 0 ? n.target.gapAboveCents : n.target.gapBelowCents;
            if (std::abs (e) > g * (0.5 + std::max (0.0, ctl.holdShare)))
            {
                // young notes follow at once: the first estimate had little to go on
                if (n.coreNodes < msToNodes (120) || ++n.switchCount >= msToNodes (ctl.holdMs))
                { n.target = t; n.switchCount = 0; }
            }
            else n.switchCount = 0;
        }
        // where the style answers with the question itself, there is nothing to tune to
        n.free = false;
        if (std::abs (n.target.midi - n.centre) < 1.0e-9)
        {
            const double probe = n.centre + 0.002;
            n.free = std::abs (targets->nearest (probe, direction, ctl.unit).midi - probe) < 1.0e-9;
        }
    }

    // ---------------------------------------------------------------- output
    struct Plan { double offset = 0, follow = 0; Reason reason = Reason::none; float confidence = 0; };

    static double smoothstep (double a, double b, double x) noexcept
    {
        if (b <= a) return x >= a ? 1.0 : 0.0;
        const double t = std::clamp ((x - a) / (b - a), 0.0, 1.0);
        return t * t * (3 - 2 * t);
    }

    const Edit* editAt (int64_t sample) const noexcept
    {
        for (auto it = edits.rbegin(); it != edits.rend(); ++it)
            if (sample >= it->start && sample < it->end) return &*it;
        return nullptr;
    }

    // the smooth, per-note part of the correction (cents) at one node
    double noteOffset (Note& n, const Node& nd, Reason& reason, Target& target, Target& suggestion,
                       int64_t sample, float& confidence) noexcept
    {
        target = n.target;
        confidence = n.confidence;
        const double drift = nd.drift;
        if (const Edit* ed = editAt (sample))
        {
            target.midi = ed->targetMidi;
            reason = Reason::userEdit;
            confidence = 1;
            return (ed->targetMidi - n.centre) * 100.0 - ctl.drift * drift;
        }
        if (nd.figure)
        {
            reason = Reason::ornament;
            return nd.figureCents * ctl.tune * std::clamp ((double) n.target.strength, 0.0, 1.0);
        }
        if (n.free || ! std::isfinite (n.target.midi))
        {
            reason = n.free ? Reason::inTune : Reason::none;
            return 0;
        }
        const double e = (n.centre - n.target.midi) * 100.0;
        const double g = e >= 0 ? n.target.gapAboveCents : n.target.gapBelowCents;
        const double sure = std::clamp (ctl.confidence, 0.0, 1.0);
        bool between = false;
        if (sure > 0)
        {
            if (g >= 150.0 && std::abs (e) >= 65.0)
            {
                reason = Reason::maybeWrongNote;
                suggestion = n.target;
                confidence = (float) (n.confidence * 0.5);
                return 0;
            }
            // at the default only the few cents either side of the midpoint; more as Confidence rises
            if (std::abs (e) > g * (0.5 - 0.3 * std::max (0.0, sure - 0.4)))
            {
                reason = Reason::betweenTargets;
                between = true;
                confidence = (float) (n.confidence * 0.5);
                // raised Confidence leaves it; otherwise it goes to the nearest, slowly
                if (sure > 0.5) return 0;
            }
        }
        // the user's flex shrinks with close-set notes, and nothing exceeds a quarter of the gap
        const double nearest = std::min (n.target.gapAboveCents, n.target.gapBelowCents);
        const double flex = ctl.flexCents * std::min (1.0, nearest / 100.0);
        const double tol = std::min (std::max (n.target.toleranceCents, flex), 0.25 * nearest);
        const double move = tol > 0 ? smoothstep (tol, 1.5 * tol, std::abs (e)) : 1.0;
        if (! between)
            reason = tol > 0 && std::abs (e) <= tol ? Reason::inTune
                   : std::abs (e) < 0.5 ? Reason::inTune : Reason::settledOffCentre;
        const double strength = ctl.tune >= 1.0 && sure <= 0 ? 1.0 : std::clamp ((double) n.target.strength, 0.0, 1.0);
        double out = -(e * move + ctl.drift * drift) * ctl.tune * strength;
        if (ctl.humanize > 0)
        {
            // a pure function of time within the note, so it cannot pile up
            const double t = (double) (sample - n.start) / sr;
            const double ph = (double) (n.id % 97) * 2.39996;
            const double wander = 0.6 * std::sin (6.2831853 * 0.9 * t + ph) + 0.4 * std::sin (6.2831853 * 1.7 * t + 2 * ph);
            out += ctl.humanize * 10.0 * std::min (1.0, g / 100.0) * wander;
        }
        return out;
    }

    // offset of whatever note a node belongs to, for the look-ahead transition curve
    bool offsetAtNode (int64_t k, double& value) noexcept
    {
        if (! nodeHeld (k)) return false;
        const Node& nd = node (k);
        Note* n = note (nd.note);
        if (n == nullptr || ! n->hasCentre || nd.kind == Kind::unvoiced) return false;
        Reason r {}; Target t, s; float c = 0;
        value = noteOffset (*n, nd, r, t, s, nd.sample, c);
        return true;
    }

    // Before there is a note: the nearest target to a moving pitch, kept until the pitch is
    // clearly past the midpoint.
    Target chase (double p) noexcept
    {
        const Target t = targets->nearest (p, 0, ctl.unit);
        if (std::isfinite (chased.midi) && std::isfinite (t.midi) && ! sameNote (t, chased))
        {
            const double e = (p - chased.midi) * 100.0;
            const double g = e >= 0 ? chased.gapAboveCents : chased.gapBelowCents;
            if (std::abs (e) <= g * (0.5 + kChaseHold)) return chased;
        }
        chased = t;
        return t;
    }

    // Looking ahead, the followed part is worked out around the node, so it has no lag: the
    // target is the note this sound becomes, and the pitch is averaged either side. Returns
    // false where nothing should be followed.
    bool followAhead (int64_t ni, Target& t, double& cents) noexcept
    {
        t = {};
        t.midi = kNone;
        if (! nodeHeld (ni) || ! std::isfinite (node (ni).midi)) return false;
        const int reachNodes = (int) (lookahead / std::max (1, nodeLen));
        for (int64_t k = ni; k <= ni + reachNodes && nodeHeld (k) && node (k).kind != Kind::unvoiced; ++k)
            if (const Note* m = note (node (k).note))
                if (m->hasCentre && ! m->free && std::isfinite (m->target.midi)) { t = m->target; break; }
        auto within = [&] (double midi)
        {
            const double e = (midi - t.midi) * 100.0;
            return std::abs (e) <= (e >= 0 ? t.gapAboveCents : t.gapBelowCents) * kAheadReach;
        };
        // not the coming note's pitch yet (a scoop from far off): the nearest one, held
        if (! std::isfinite (t.midi) || ! within (node (ni).midi)) t = chase (node (ni).midi);
        if (! std::isfinite (t.midi) || ! within (node (ni).midi)) return false;
        const int half = msToNodes (kAheadMs);
        double sum = 0;
        int count = 0;
        for (int dir = -1; dir <= 1; dir += 2)
            for (int64_t k = dir < 0 ? ni : ni + 1; std::abs (k - ni) <= half && nodeHeld (k); k += dir)
            {
                if (node (k).kind == Kind::unvoiced || node (k).kind == Kind::ornament || ! within (node (k).midi)) break;
                sum += node (k).midi;
                ++count;
            }
        if (count == 0) return false;
        cents = (t.midi - sum / count) * 100.0 * ctl.tune;
        return true;
    }

    // Following a moving pitch, a change of target or a brief loss of voicing must not step.
    void limitStep (double& cents, int64_t dt) noexcept
    {
        if (ctl.slides > 0 && ctl.speedMs > 0 && std::isfinite (sent) && dt < (int64_t) (0.003 * sr))
        {
            const double most = kAheadStep * std::min (1.0, (double) std::max<int64_t> (1, dt) * 1000.0 / sr);
            cents = std::clamp (cents, sent - most, sent + most);
        }
        sent = cents;
    }

    void emit (TimedDecision& out) noexcept
    {
        const Held h = oldest();
        ++frameTail;
        const PitchFrame& f = h.frame;
        out = {};
        out.sample = f.sample;
        out.sungMidi = f.midi;
        Decision& d = out.decision;
        const int64_t dt = lastOut < 0 ? 0 : std::max<int64_t> (0, f.sample - lastOut);
        lastOut = f.sample;

        int64_t ni = std::min (h.node, nodeCount - 1);
        const bool voiced = std::isfinite (f.midi) && f.voicing > 0.25f;
        if (! voiced || ni < 0 || ! nodeHeld (ni))
        {
            voicedOut = false;
            // glide out, so a short dropout does not step
            smooth *= std::exp (-(double) dt / (0.010 * sr));
            d.correctionCents = ctl.speedMs <= 0 ? 0.0 : smooth;
            limitStep (d.correctionCents, dt);
            d.reason = Reason::none;
            return;
        }
        // the node holding this frame may still be open: use the latest closed one
        int64_t back = 0;
        while (back < 6 && nodeHeld (ni) && node (ni).kind == Kind::unvoiced) { --ni; ++back; }
        const bool have = nodeHeld (ni) && node (ni).kind != Kind::unvoiced;
        Note* n = have ? note (node (ni).note) : nullptr;
        if (n != nullptr) out.noteId = n->id;

        const double p = f.midi;
        double offset = 0, follow = 0;   // follow = the part that tracks the moving pitch
        // Live with Slides up (and not the hard effect): what follows a moving pitch goes into
        // the smoothed offset instead of being added raw.
        bool chasing = false;
        const bool gentle = lookahead == 0 && ctl.speedMs > 0;
        const bool ahead = lookahead > 0 && ctl.speedMs > 0;
        Kind kind = have ? node (ni).kind : Kind::moving;
        const Edit* ed = editAt (f.sample);

        if (n != nullptr && n->hasCentre)
        {
            d.centreMidi = n->centre;
            offset = noteOffset (*n, node (ni), d.reason, d.target, d.suggestion, f.sample, d.confidence);
            const double anchor = std::isfinite (node (ni).core) ? node (ni).core : n->centre;
            // a frame that has already leapt away is not part of the note
            if (kind == Kind::settled && std::abs (p - anchor) > 2.0) kind = Kind::ornament;
            const bool act = (d.reason != Reason::betweenTargets || ctl.confidence <= 0.5) && d.reason != Reason::maybeWrongNote
                             && ((! n->free && std::isfinite (n->target.midi)) || ed != nullptr);
            if (kind == Kind::settled)
            {
                // everything faster than the drift is vibrato
                if (act) follow = -((p - n->centre) * 100.0 - node (ni).drift) * ctl.vibrato * ctl.tune;
            }
            else
            {
                const double amount = std::clamp (kind == Kind::ornament ? ctl.ornaments : ctl.slides, 0.0, 1.0);
                if (ed == nullptr) d.reason = kind == Kind::ornament ? Reason::ornament : Reason::slide;
                if (ahead && ed == nullptr && targets != nullptr && kind != Kind::ornament && amount > 0)
                {
                    Target t; double cents = 0;
                    if (followAhead (ni, t, cents)) { offset += amount * (cents - offset); d.target = t; }
                    chasing = true;
                }
                else if (gentle && kind != Kind::ornament && amount > 0 && targets != nullptr && ed == nullptr)
                {
                    // Stay with the note's own target: only the note tracker, which knows about
                    // vibrato, may change it. Well away from it, keep the note's own correction.
                    const Target& t = n->target;
                    if (std::isfinite (t.midi))
                    {
                        const double e = (p - t.midi) * 100.0, g = e >= 0 ? t.gapAboveCents : t.gapBelowCents;
                        if (std::abs (e) <= g * kChaseReach)
                        {
                            offset += amount * ((t.midi - p) * 100.0 * ctl.tune - offset);
                            d.target = t;
                        }
                    }
                    chasing = true;
                }
                else if (amount > 0 && targets != nullptr)
                {
                    const double goal = ed != nullptr ? ed->targetMidi : targets->nearest (p, 0, ctl.unit).midi;
                    if (std::isfinite (goal)) follow = amount * ((goal - p) * 100.0 - offset);
                }
            }
        }
        else
        {
            d.reason = ornament ? Reason::ornament : Reason::unsure;
            d.confidence = 0;
            if (targets != nullptr)
            {
                const double amount = std::clamp (ornament ? ctl.ornaments : ctl.slides, 0.0, 1.0);
                const bool soft = gentle && ! ornament && amount > 0 && ed == nullptr;
                const bool softAhead = ahead && ! ornament && amount > 0 && ed == nullptr && kind != Kind::ornament;
                Target t;
                t.midi = kNone;
                double cents = 0;
                if (softAhead)
                {
                    if (followAhead (ni, t, cents)) offset = amount * cents;
                    else t.midi = kNone;
                    chasing = true;
                }
                else
                {
                    t = soft ? chase (p) : targets->nearest (p, 0, ctl.unit);
                    if (soft && std::isfinite (t.midi)) { offset = amount * ctl.tune * (t.midi - p) * 100.0; chasing = true; }
                    else if (amount > 0 && std::isfinite (t.midi)) follow = amount * (t.midi - p) * 100.0;
                }
                if (ed != nullptr) { d.target = t; d.target.midi = ed->targetMidi; d.reason = Reason::userEdit;
                                     follow = (ed->targetMidi - p) * 100.0; }
                else if (amount > 0 && std::isfinite (t.midi)) d.target = t;
            }
        }

        // unsure readings get less
        double sureWeight = 1;
        if (ctl.confidence > 0 && d.reason != Reason::userEdit)
        {
            sureWeight = smoothstep (0.40 + 0.1 * ctl.confidence, 0.55 + 0.3 * ctl.confidence, f.confidence);
            // unsure means slower, not left alone, unless the user raises Confidence
            if (ctl.confidence > 0.5) follow *= sureWeight;
            d.confidence = (float) (d.confidence * sureWeight);
            if (sureWeight < 0.5) d.reason = Reason::unsure;
        }

        // ---- shape the change ----
        const bool hasOffset = chasing || (n != nullptr && n->hasCentre);
        if (! chasing)
        {
            if (n != nullptr && n->hasCentre) chased = n->target;
            else chased.midi = kNone;
        }
        if (! hasOffset && lookahead == 0 && kind != Kind::ornament) offset = smooth;   // hold, don't snap back
        if (lookahead > 0)
        {
            // the change is centred on the note boundary, inside the singer's own slide
            const double widthMs = std::min ({ std::max (ctl.transitionMs, ctl.speedMs),
                                               1.9 * 1000.0 * (double) lookahead / sr });
            const int half = (int) (widthMs / kNodeMs * 0.5);
            double value = offset;
            if (half > 0 && hasOffset && ! chasing)
            {
                double sum = offset, weight = 1;
                for (int k = 1; k <= half; ++k)
                {
                    const double w = 0.5 + 0.5 * std::cos (3.14159265358979 * k / (half + 1.0));
                    double v = 0;
                    if (offsetAtNode (ni - k, v)) { sum += w * v; weight += w; }
                    if (offsetAtNode (ni + k, v)) { sum += w * v; weight += w; }
                }
                value = sum / weight;
            }
            if (ctl.confidence > 0.5) value *= sureWeight;
            // known from the start of the sound: there at once (a scoop keeps its shape).
            // Learned late (longer than the look-ahead): eased in.
            const double ms = 2.0 * std::max (5.0, ctl.speedMs);
            if (! voicedOut || ctl.speedMs <= 0) smooth = value;
            else smooth += (value - smooth) * (1.0 - std::exp (-(double) dt / (ms * 0.5 * 0.001 * sr)));
        }
        else
        {
            const bool newNoteNow = n != nullptr && n->id != smoothNote;
            if (newNoteNow) { smoothNote = n->id; sinceNote = 0; } else sinceNote += dt;
            const double usual = (double) sinceNote < ctl.transitionMs * 0.001 * sr && n != nullptr
                                  && std::isfinite (n->previousCentre) ? ctl.transitionMs / 3.0 : ctl.speedMs;
            const double ms = chasing ? std::min (usual, kChaseMs) : usual;
            if (ctl.confidence > 0.5) offset *= sureWeight;
            const double pace = (d.reason == Reason::betweenTargets ? 3.0 : 1.0) / std::max (0.25, sureWeight);
            if (ms <= 0) smooth = offset;
            else smooth += (offset - smooth) * (1.0 - std::exp (-(double) dt / (ms * pace * 0.001 * sr)));
        }
        voicedOut = true;
        d.correctionCents = std::clamp (smooth + follow, -1200.0, 1200.0);
        limitStep (d.correctionCents, dt);
        if (n != nullptr) n->reason = d.reason == Reason::slide ? n->reason : d.reason;
    }

    double sr = 48000;
    const TargetSource* targets = nullptr;
    Controls ctl;
    Target chased;
    double sent = kNone;            // the last correction handed out
    int nodeLen = 240;
    int64_t lookahead = 0;

    std::vector<Held> frames;
    std::vector<Node> nodes;
    std::vector<Note> noteRing;
    std::vector<std::pair<double, double>> scratch;
    std::vector<Edit> edits;
    std::array<PitchFrame, 32> bucket {};
    int bucketCount = 0;
    int64_t frameHead = 0, frameTail = 0, nodeCount = 0, nodeStart = -1;
    int nextNoteId = 1, current = 0;

    // state of the voiced run being sung
    std::array<Turn, 8> turns {};
    int turnCount = 0, zigDir = 0, gap = 0, pending = 0, vibratoHalf = 0, nearCentre = 0;
    double extreme = 0, vibratoLow = 0, vibratoHigh = 0;
    int64_t extremeNode = 0, runStart = 0, ornamentFrom = 0, lastJump = -1;
    bool zigStarted = false, ornament = false, jumpedUp = false;

    // output smoothing
    double smooth = 0;
    int smoothNote = 0;
    int64_t lastOut = -1, sinceNote = 0;
    bool voicedOut = false;
};

/// Whole-phrase form for the note editor. Allocates; not for the audio thread.
inline std::vector<TimedDecision> decidePhrase (const std::vector<PitchFrame>& frames, double sampleRate,
                                                const TargetSource& source, const Controls& controls,
                                                std::vector<NoteInfo>* notesOut = nullptr,
                                                const std::vector<Edit>* edits = nullptr)
{
    std::vector<TimedDecision> out;
    if (frames.empty()) return out;
    out.reserve (frames.size());
    const double seconds = (double) (frames.back().sample - frames.front().sample) / sampleRate + 1.0;
    NoteDecider d;
    d.prepare (sampleRate, &source, (seconds + 1.0) * 1000.0, seconds);
    d.setControls (controls);
    if (edits != nullptr) for (const auto& e : *edits) d.addEdit (e);
    TimedDecision t;
    for (const auto& f : frames) if (d.push (f, t)) out.push_back (t);
    while (d.flush (t)) out.push_back (t);
    if (notesOut != nullptr) *notesOut = d.notes();
    return out;
}
}
