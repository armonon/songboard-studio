#pragma once
// Engine A: play the singer's recording slightly faster or slower, and repeat or skip one whole cycle
// when playback has drifted too far from its nominal delay. Between splices it IS the recording.
//
// - Ratio 1 from reset: the exact delayed input.
// - After a correction the read point can sit up to about 3/4 of a cycle early or late. It returns to
//   the exact delayed input at the next silence.
// - Vowel-colour correction: none below 25 cents, full from 75 cents.
// - leastDelay: 2 ms. Splices only ever look back (planLeast), measure the cycle themselves and treat
//   the given period as a hint. The read point can sit up to about a cycle further back than the 2 ms.
//   No vowel-colour correction.
#include "Formant.h"

namespace sattari::premier::engine
{
class SpliceShifter final : public Shifter
{
public:
    explicit SpliceShifter (Quality q = Quality::high, bool keepVowelColour = true)
        : quality (q), formantsOn (keepVowelColour && q != Quality::leastDelay) {}

    void prepare (double sampleRate, int /*maxBlock*/, int channels) override
    {
        const double sr = sampleRate > 0 ? sampleRate : 48000.0;
        const bool high = quality == Quality::high;
        const bool least = quality == Quality::leastDelay;
        const int taps = high ? 48 : 32;
        const double maxPeriod = sr / (high ? 60.0 : least ? 65.0 : 100.0);
        latency = least ? (int) std::lround (0.002 * sr)
                        : (int) std::lround ((high ? 1.5 : 0.95) * maxPeriod) + taps;
        history.prepare (sr, channels, maxPeriod, latency, taps);
        //  Low delay corrects down to 70 Hz (the note trackers' floor). Its delay stays sized for
        //  100 Hz: a splice for a longer cycle still has the audio it needs.
        if (quality == Quality::lowDelay) history.longest = sr / 70.0;
        formant.prepare (history, latency, taps, maxPeriod);
        reset();
    }

    void reset() noexcept override
    {
        history.reset();
        formant.reset();
        position = -(double) latency;
        fading = armed = snapping = false;
        fadeSample = fadeLength = 0;
        jump = 0;
        correlation = 1;
        fireAt = 0;
        quietRun = 0;
        warmUntil = -1;
        splices = 0;
        measured = 0;
        retryAt = 0;
    }

    int latencySamples() const noexcept override { return latency; }
    int spliceCount() const noexcept { return splices; }
    /// How far behind its nominal delay the read point is now, in samples (negative: ahead of it).
    double behindSamples() const noexcept { return (double) (history.written - 1 - latency) - position; }

    void process (const float* const* in, float* const* out, int numSamples,
                  const double* ratio, const float* voicing, const double* period) noexcept override
    {
        for (int n = 0; n < numSamples; ++n)
        {
            float frame[kMaxChannels] = {};
            for (int c = 0; c < history.channels; ++c) frame[c] = in[c][n];
            // Least delay measures cycles itself: a period outside the range is only a bad hint, not
            // a reason to leave the voice uncorrected.
            const bool badHint = quality == Quality::leastDelay && ! (period[n] <= history.maxPeriod);
            history.push (frame, ratio[n], voicing[n], badHint ? 0.0 : period[n]);
            // Vowel-colour work only around corrections near or above 25 cents. The curve is known a
            // latency ahead of the sound, which is the time the filters have to warm up.
            const int64_t newest = history.written - 1;
            if (formantsOn && std::abs (history.logRatioAt (newest)) > 20.0 * kCent)
                warmUntil = newest + latency + (int64_t) (0.05 * history.sr);
            formant.push (history, newest <= warmUntil);
            trackQuiet (voicing[n]);
            float result[kMaxChannels] = {};
            render (result);
            for (int c = 0; c < history.channels; ++c) out[c][n] = result[c];
        }
    }

private:
    void trackQuiet (float voiced) noexcept
    {
        float peak = 0;
        for (int c = 0; c < history.channels; ++c)
            peak = std::max (peak, std::abs (history.audio[c].at (history.written - 1)));
        const bool quiet = peak < 3e-4f || (voiced < 0.05f && peak < 4e-3f);
        quietRun = quiet ? quietRun + 1 : 0;
    }

    void render (float* result) noexcept
    {
        const int64_t newest = history.written - 1;
        const double nominal = (double) (newest - latency);
        const int64_t at = (int64_t) std::llround (position);
        const double logR = history.logRatioAt (at);
        const double speed = logR == 0 ? 1.0 : std::exp (logR);
        const double offset = nominal - position;            // > 0: playing late
        double period = history.periodAt (at);

        if (! fading)
        {
            if (quality == Quality::leastDelay) planLeast (speed, period);
            else planJump (offset, speed, period, at);
        }

        const double level = History::cutoffFor (speed);
        const bool resynthesise = formant.available (at);
        const double colour = formantsOn && resynthesise
            ? smoothstep ((std::abs (logR) / kCent - 25.0) / 50.0) * formant.readiness (at) : 0.0;
        double gainFrom = 1, gainTo = 0;
        if (fading) fadeGains ((fadeSample + 0.5) / fadeLength, correlation, gainFrom, gainTo);

        Kernel here, there;
        history.makeKernel (position, level, here);
        if (fading) history.makeKernel (position + jump, level, there);

        double direct[kMaxChannels] = {}, excitation[kMaxChannels] = {};
        for (int c = 0; c < history.channels; ++c)
        {
            direct[c] = history.apply (history.audio[c], here);
            if (fading) direct[c] = gainFrom * direct[c] + gainTo * history.apply (history.audio[c], there);
            if (! resynthesise) continue;
            excitation[c] = history.apply (formant.residual[c], here);
            if (fading) excitation[c] = gainFrom * excitation[c] + gainTo * history.apply (formant.residual[c], there);
        }
        if (resynthesise) formant.restore (excitation, at);
        for (int c = 0; c < history.channels; ++c)
            result[c] = (float) (colour > 0 ? direct[c] + colour * (excitation[c] - direct[c]) : direct[c]);

        position += speed;
        if (fading && ++fadeSample >= fadeLength)
        {
            position += jump;
            fading = false;
            if (snapping && quality != Quality::leastDelay) position = nominal + speed;
            snapping = false;
        }
        // At exactly ratio 1, ease a leftover fraction of a sample away (under 1 cent for a few ms).
        if (logR == 0 && ! fading)
        {
            const double frac = position - std::floor (position + 0.5);
            position -= std::clamp (frac, -0.0005, 0.0005);
        }
        // Never read ahead of what has arrived.
        position = std::min (position, (double) (newest - history.sinc.numTaps() / 2));
    }

    void planJump (double offset, double speed, double period, int64_t at) noexcept
    {
        // In silence, go straight back to the nominal delay: from then on the output nulls again.
        if (offset != 0 && quietRun > 0)
        {
            const double nominal = (double) (history.written - 1 - latency);
            const int64_t oldest = (int64_t) std::floor (std::min (position, nominal)) - (int64_t) (0.003 * history.sr);
            if (history.written - quietRun <= oldest)
            {
                jump = nominal - position;
                startFade ((int) (0.002 * history.sr), 1.0);
                snapping = true;
                armed = false;
                return;
            }
        }

        const bool known = period > 0;
        if (! known) period = history.sr / 200.0;
        const double threshold = 0.55 * period;
        // Drift that will happen during the fade counts too.
        const double ahead = offset + (1.0 - speed) * 0.35 * period;
        const bool late = ahead > threshold, early = ahead < -threshold;
        if (! (late || early)) { armed = false; return; }

        if (! armed)
        {
            armed = true;
            // Fire at the quietest moment of the next cycle: find it in the cycle just played.
            const int length = std::max (8, (int) period);
            const int64_t lead = (int64_t) (0.15 * period);
            int64_t quietest = at + lead;
            float lowest = 1e30f;
            for (int64_t i = at + lead - length; i < at + lead; ++i)
            {
                const float v = history.energy.at (i);
                if (v < lowest) { lowest = v; quietest = i; }
            }
            fireAt = quietest + length - lead;
        }
        const bool urgent = std::abs (offset) > 0.72 * period || std::abs (speed - 1) > 0.08;
        if (at < fireAt && ! urgent) return;
        armed = false;

        // Late: skip forward a cycle. Early: repeat one.
        const double direction = late ? 1.0 : -1.0;
        const int length = std::max (32, (int) period);
        const int64_t newest = history.written - 1;
        const double room = (double) (newest - at) - history.sinc.numTaps();
        double lo = known ? 0.8 * period : 0.002 * history.sr;
        double hi = known ? 1.25 * period : history.maxPeriod;
        if (direction > 0) { hi = std::min (hi, room); lo = std::min (lo, hi); }
        if (hi < 2) return;
        // The comparison window sits around the read point, as far ahead as has arrived.
        const int forward = (int) std::clamp (std::min (0.4 * period, room - (direction > 0 ? hi : 0.0)), 0.0, (double) length);
        const int64_t start = at + forward - length;
        double score = 0;
        double lag = direction > 0
            ? history.bestLag (start, length, lo, hi, std::min (period, hi), score)
            : history.bestLag (start, length, -hi, -lo, -period, score);
        // A poor match may mean the tracker gave half the true cycle (an octave slip): try twice as long.
        const double twiceLo = 1.6 * period, twiceHi = std::min (2.4 * period, direction > 0 ? room : history.maxPeriod);
        if (known && score < 0.9 && twiceHi > twiceLo)
        {
            double other = 0;
            const int twice = (int) (2 * period);
            const int ahead = std::min (forward, (int) std::max (0.0, room - (direction > 0 ? twiceHi : 0.0)));
            const double longer = direction > 0
                ? history.bestLag (at + ahead - twice, twice, twiceLo, twiceHi, 2 * period, other)
                : history.bestLag (at + ahead - twice, twice, -twiceHi, -twiceLo, -2 * period, other);
            if (other > score + 0.05) { lag = longer; score = other; }
        }
        jump = lag;
        startFade ((int) std::max (8.0, 0.35 * period / std::max (1.0, speed)), score);
        ++splices;
    }

    /// Least delay. Little has arrived beyond the read point, so a splice is made as late as the drift
    /// allows and is always judged on audio that is already in: the newest stretch against the same
    /// stretch one cycle earlier. Every change of read point is a crossfade.
    void planLeast (double speed, double given) noexcept
    {
        const int64_t newest = history.written - 1;
        const double limit = (double) (newest - history.sinc.numTaps() / 2);
        const double nominal = (double) (newest - latency);
        const double headroom = limit - position;            // how far the read point may still run ahead
        if (position != nominal && quietRun > 0
            && history.written - quietRun <= (int64_t) (std::min (position, nominal) - 0.003 * history.sr))
        {
            jump = nominal - position;
            startFade ((int) (0.002 * history.sr), 1.0);
            snapping = true;
            return;
        }

        const double sr = history.sr;
        const double hint = given > 0 ? given : measured;
        const double expected = hint > 0 ? hint : sr / 200.0;
        const double drift = std::abs (speed - 1);
        const double wanted = std::clamp (0.5 * expected, 0.001 * sr, 0.005 * sr);
        const bool back = speed > 1 && headroom <= (speed - 1) * wanted + 4;
        const bool on = speed < 1 && headroom >= 1.1 * expected + 4;
        if (! (back || on) || (on && newest < retryAt)) return;

        const double shortest = sr / 1100.0;
        const double longest = std::min (history.maxPeriod, on ? headroom : history.maxPeriod);
        if (longest <= shortest) return;
        const int length = (int) std::clamp (expected, 0.004 * sr, history.maxPeriod);
        const int64_t start = (int64_t) limit - length;

        double score = -1, lag = -expected;
        if (hint > 0 && 0.83 * hint < longest && 1.2 * hint > shortest)
            lag = history.bestLag (start, length, -std::min (1.2 * hint, longest), -std::max (shortest, 0.83 * hint),
                                   -std::min (hint, longest), score);
        if (score < 0.9)
        {
            // The given period is late, missing or wrong: look at every length a voice could have.
            double wide = 0;
            double found = history.bestLag (start, length, -longest, -shortest, -std::min (expected, longest), wide);
            // Two or three cycles match as well as one, and would leave the read point further behind.
            for (int k = 4; k >= 2; --k)
            {
                const double part = -found / k;
                if (part < shortest) continue;
                double s = 0;
                const double refined = history.bestLag (start, length, -part * 1.03, -part * 0.97, -part, s);
                if (s > wide - 0.03) { found = refined; wide = s; break; }
            }
            if (wide > score) { lag = found; score = wide; }
        }
        // Forwards there must be that much already in. And there is no hurry: without a clean match,
        // wait until even the longest cycle can be looked at.
        if (on && (-lag > headroom || (score < 0.9 && headroom < 1.05 * history.maxPeriod)))
        {
            retryAt = newest + (int64_t) (0.002 * sr);
            return;
        }
        const double cycle = -lag;
        jump = back ? lag : cycle;
        if (score > 0.8) measured = cycle;

        double fade = std::clamp (0.5 * cycle, 0.001 * sr, 0.005 * sr);
        if (score < 0.5) fade = 0.005 * sr;                  // noise: a longer crossfade
        if (back) fade = std::min (fade, std::max (0.0005 * sr, (headroom - 1) / std::max (drift, 1e-6)));
        startFade ((int) fade, score);
        ++splices;
    }

    void startFade (int length, double match) noexcept
    {
        fading = true;
        fadeSample = 0;
        fadeLength = std::max (1, length);
        correlation = match;
    }

    static constexpr double kCent = 0.6931471805599453 / 1200.0;

    Quality quality;
    bool formantsOn;
    int latency = 0;
    History history;
    Formant formant;
    double position = 0, jump = 0, correlation = 1;
    bool fading = false, armed = false, snapping = false;
    double measured = 0;                 // least delay: the last clearly measured cycle
    int64_t retryAt = 0;                 // least delay: when to look again for a forward splice
    int fadeSample = 0, fadeLength = 1, splices = 0;
    int64_t fireAt = 0, quietRun = 0, warmUntil = -1;
};
}
