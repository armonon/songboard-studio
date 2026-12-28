#pragma once
// What the user can turn. Amounts are how much of that part is CORRECTED (0 = as sung).

namespace sattari::premier::notes
{
struct Controls
{
    double tune = 0.9;          // 0..1, how far a settled centre moves to its target
    double speedMs = 35;        // how fast the correction arrives; 0 = at once
    double flexCents = 10;      // leave errors smaller than this alone (the style's tolerance may be wider)
    double drift = 0.25;        // 0..1 slow sag or rise inside a note
    double vibrato = 0;         // 0..1
    double slides = 0;          // 0..1 scoops and travel between notes
    double ornaments = 0;       // 0..1 tahrir, trills, fast flips. 0 = full guard
    double humanize = 0;        // 0..1 small bounded wander around the target; never accumulates
    double transitionMs = 60;   // length of the change from one note's correction to the next
    double settlingMs = 60;     // how long a pitch must hold still to count as a note
    double holdShare = 0.2;     // pass the midpoint by this share of the local gap to change target
    double holdMs = 40;
    double confidence = 0.5;    // 0..1 how sure before acting fully; 0 = always act
    int    unit = 0;            // style unit passed to TargetSource
    bool   followDirection = false;  // pass rising/falling to the style (see report: patent check)
    bool   holdWithinNote = true;    // false = plain style boundaries at all times

    /// Live, keeping the performance: nothing that is still moving is touched unless Slides is up.
    /// Held to every protection mark (vibrato, scoops, trills, tahrir).
    static Controls liveNatural() noexcept
    {
        Controls c;
        c.tune = 0.7; c.speedMs = 40;
        return c;
    }
    /// Mixing (look-ahead and the note editor), keeping the performance: held to every protection mark.
    static Controls mixNatural() noexcept { return {}; }
    /// Mixing, firm: tunes note centres hard and follows pitch that has not settled. Flattens part of
    /// the vibrato and scoops, and applies probable wrong notes, so it is not held to those marks.
    static Controls mixFirm() noexcept
    {
        Controls c;
        c.tune = 1; c.confidence = 0; c.drift = 1; c.speedMs = 3; c.flexCents = 3;
        c.vibrato = 0.36; c.slides = 1; c.settlingMs = 35; c.transitionMs = 30;
        c.holdShare = 0.15; c.holdMs = 30;
        return c;
    }
    static Controls mixDefault() noexcept { return mixFirm(); }
    /// Live, firm: the same amounts, which through the plug-in also did best live (six real clips).
    /// Tunes rap and quick phrases; flattens part of the vibrato and scoops.
    static Controls liveFirm() noexcept { return mixFirm(); }
    static Controls liveDefault() noexcept { return liveFirm(); }

    /// Classic hard robotic tuning.
    static Controls hard() noexcept
    {
        Controls c;
        c.tune = 1; c.speedMs = 0; c.flexCents = 0; c.drift = 1; c.vibrato = 1; c.slides = 1;
        c.ornaments = 1; c.transitionMs = 0; c.confidence = 0; c.settlingMs = 30;
        return c;
    }
};
}
