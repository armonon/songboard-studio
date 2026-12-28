// Per-effect behaviour. Included by fx_check.cpp.

// Amplitude of one frequency in x[from, to), with a Hann window.
double toneAt (const std::vector<float>& x, double sr, double hz, size_t from, size_t to)
{
    double re = 0, im = 0, sum = 0;
    for (size_t i = from; i < to; ++i)
    {
        const double w = 0.5 - 0.5 * std::cos (2 * kPi * (double) (i - from) / (double) (to - from));
        re += w * x[i] * std::cos (2 * kPi * hz * (double) i / sr);
        im += w * x[i] * std::sin (2 * kPi * hz * (double) i / sr);
        sum += w;
    }
    return 2.0 * std::sqrt (re * re + im * im) / sum;
}
double rmsOf (const std::vector<float>& x, size_t from, size_t to)
{
    double s = 0;
    for (size_t i = from; i < to && i < x.size(); ++i) s += (double) x[i] * x[i];
    return std::sqrt (s / (double) (to - from));
}
double peakOf (const std::vector<float>& x, size_t from, size_t to)
{
    double p = 0;
    for (size_t i = from; i < to && i < x.size(); ++i) p = std::max (p, (double) std::abs (x[i]));
    return p;
}
// Level change in dB of a steady sine through an effect.
double gainAt (int type, const Settings& s, double hz, double amp)
{
    const Stereo in = sig::sine (48000, hz, 1.0, amp);
    const Stereo out = render (type, s, in);
    return db (toneAt (out.l, 48000, hz, 24000, 48000) / amp);
}

void eqBehaviour()
{
    std::printf ("-- EQ\n");
    checkf (std::abs (gainAt (SAT_RACK_EQ, { { "g2", 12 }, { "q2", 1 } }, 1000, 0.1) - 12) < 0.05,
            "a +12 dB bell reads %+.3f dB at its centre", gainAt (SAT_RACK_EQ, { { "g2", 12 }, { "q2", 1 } }, 1000, 0.1));
    const double hp = gainAt (SAT_RACK_EQ, { { "hpf", 300 } }, 300, 0.2), lp = gainAt (SAT_RACK_EQ, { { "lpf", 3000 } }, 3000, 0.2);
    checkf (std::abs (hp + 3.01) < 0.1 && std::abs (lp + 3.01) < 0.1, "high-pass and low-pass are %.2f and %.2f dB at their corners", hp, lp);
    const double ls = gainAt (SAT_RACK_EQ, { { "lowShelfGain", 6 }, { "lowShelfFreq", 200 } }, 30, 0.1);
    const double hs = gainAt (SAT_RACK_EQ, { { "highShelfGain", -6 }, { "highShelfFreq", 5000 } }, 18000, 0.1);
    checkf (std::abs (ls - 6) < 0.1 && std::abs (hs + 6) < 0.1, "shelves reach %+.2f and %+.2f dB", ls, hs);
    const Stereo in = sig::mixture (48000, 2.0);
    check (same (in, render (SAT_RACK_EQ, {}, in)), "with every control at its default the EQ changes nothing, bit for bit");
}

void dynamicsBehaviour()
{
    std::printf ("-- Compressor, gate, de-esser\n");
    {
        const Settings s { { "threshold", -24 }, { "ratio", 4 }, { "knee", 0 }, { "attack", 0.1 }, { "release", 1500 } };
        double worst = 0;
        for (double level : { -36.0, -18.0, -12.0, -6.0, 0.0 })
        {
            const double amp = std::pow (10.0, level / 20.0);
            const double got = gainAt (SAT_RACK_COMPRESSOR, s, 997, amp);
            const double want = level > -24 ? -(level + 24) * 0.75 : 0.0;
            worst = std::max (worst, std::abs (got - want));
            std::printf ("        in %6.1f dBFS peak: gain %7.3f dB (static curve %7.3f)\n", level, got, want);
        }
        checkf (worst < 0.35, "compressor follows its static curve, worst error %.3f dB", worst);
    }
    {
        const Settings s { { "threshold", -30 }, { "range", 48 }, { "hold", 0 }, { "release", 20 } };
        const double closed = gainAt (SAT_RACK_GATE, s, 220, 0.01);
        const Stereo open = render (SAT_RACK_GATE, s, sig::sine (48000, 220, 1.0, 0.5));
        const double openGain = db (rmsOf (open.l, 24000, 48000) / (0.5 / std::sqrt (2.0)));
        checkf (std::abs (closed + 48) < 0.5 && std::abs (openGain) < 0.01, "gate: closed %.2f dB (range 48), open %+.4f dB", closed, openGain);
        // Rhythm gate at 120 bpm, 1/4 notes, half open: open for the first 250 ms of each beat.
        sat_rack* fx = make (SAT_RACK_GATE, { { "rate", 3 }, { "duty", 50 }, { "lookahead", 0 }, { "attack", 0.05 }, { "release", 5 } });
        sat_rack_set_transport (fx, 120, 0, 1);
        const Stereo out = sig::run (fx, sig::sine (48000, 1000, 1.0, 0.5));
        sat_rack_destroy (fx);
        const double a = rmsOf (out.l, 26400, 33600), b = rmsOf (out.l, 38400, 45600);
        checkf (a > 0.3 && b < 0.001, "rhythm gate follows the song position: %.3f open, %.6f shut", a, b);
    }
    {
        const Settings s { { "freq", 4500 }, { "threshold", -45 }, { "range", 18 } };
        Stereo in = sig::sine (48000, 300, 1.0, 0.3);
        const Stereo high = sig::sine (48000, 7000, 1.0, 0.3);
        for (size_t i = 0; i < in.size(); ++i) { in.l[i] += high.l[i]; in.r[i] += high.r[i]; }
        const Stereo out = render (SAT_RACK_DEESSER, s, in);
        const double low = db (toneAt (out.l, 48000, 300, 24000, 48000) / 0.3), hi = db (toneAt (out.l, 48000, 7000, 24000, 48000) / 0.3);
        checkf (hi < -9 && low > -1, "de-esser: 7 kHz %.2f dB, 300 Hz %.2f dB", hi, low);
    }
}

void timeBehaviour()
{
    std::printf ("-- Echo, reverb\n");
    for (double bpm : { 120.0, 97.0 })
    {
        sat_rack* fx = make (SAT_RACK_ECHO, { { "mix", 1 }, { "feedback", 0.6 }, { "tone", 0 }, { "division", 3 } });
        sat_rack_set_transport (fx, bpm, 0, 0);
        Stereo in (96000);
        in.l[0] = in.r[0] = 1.0f;
        const Stereo out = sig::run (fx, in);
        sat_rack_destroy (fx);
        const double want = 30.0 / bpm * 48000;    // an eighth note
        size_t first = 1;
        while (first < out.size() && std::abs (out.l[first]) < 0.05) ++first;
        checkf (std::abs ((double) first - want) <= 1.0, "echo at %.0f bpm, 1/8: first repeat at sample %zu (%.2f)", bpm, first, want);
    }
    // Decay time. Schroeder's curve (energy still to come), a straight line fitted to it from -5
    // to -35 dB, the time it takes that line to fall 60 dB.
    auto rt60 = [] (const std::vector<float>& x, double sr)
    {
        std::vector<double> left (x.size() + 1, 0.0);
        for (size_t i = x.size(); i-- > 0;) left[i] = left[i + 1] + (double) x[i] * x[i];
        double n = 0, st = 0, sy = 0, stt = 0, sty = 0;
        for (size_t i = 0; i < x.size(); ++i)
        {
            const double y = 10 * std::log10 (left[i] / left[0] + 1.0e-30);
            if (y > -5) continue;
            if (y < -35) break;
            const double t = (double) i / sr;
            n += 1; st += t; sy += y; stt += t * t; sty += t * y;
        }
        return -60.0 / ((n * sty - st * sy) / (n * stt - st * st));
    };
    // One octave around `hz`: two band-pass filters in a row.
    auto octave = [] (const std::vector<float>& x, double sr, double hz)
    {
        satfx::SvfCoeffs c;
        c.bandpass (sr, hz, 1.41);
        satfx::Svf one, two;
        std::vector<float> y (x.size());
        for (size_t i = 0; i < x.size(); ++i) y[i] = (float) two.run (c, one.run (c, x[i]));
        return y;
    };
    for (double wanted : { 0.6, 1.8, 5.0 })
    {
        for (double sr : { 48000.0, 44100.0 })
        {
            auto impulse = [&] (double damping, double movement)
            {
                Stereo in ((size_t) (sr * (wanted * 1.5 + 0.5)));
                in.l[0] = in.r[0] = 1.0f;
                return render (SAT_RACK_REVERB,
                               { { "decay", wanted }, { "mix", 1 }, { "damping", damping }, { "lowCut", 20 },
                                 { "modulation", movement }, { "preDelay", 0 } }, in, sr);
            };
            // Damping fully open, no movement: the whole signal.
            const Stereo open = impulse (18000, 0);
            const double whole = 0.5 * (rt60 (open.l, sr) + rt60 (open.r, sr));
            double ll = 0, rr = 0, lr = 0;
            for (size_t i = (size_t) (0.1 * sr); i < (size_t) ((0.1 + wanted * 0.5) * sr); ++i)
            { ll += (double) open.l[i] * open.l[i]; rr += (double) open.r[i] * open.r[i]; lr += (double) open.l[i] * open.r[i]; }
            const double corr = lr / std::sqrt (ll * rr);
            checkf (std::abs (whole / wanted - 1.0) < 0.03 && std::abs (corr) < 0.35,
                    "reverb %d Hz, decay set %.1f s, damping open: measured %.3f s (%+.1f %%), left/right correlation %+.3f",
                    (int) sr, wanted, whole, 100 * (whole / wanted - 1), corr);
            // The damping and movement the defaults and presets use: the 500 Hz and 1 kHz octaves.
            for (double damping : { 4500.0, 7000.0, 9500.0 })
            {
                const Stereo out = impulse (damping, 0.3);
                const double low = 0.5 * (rt60 (octave (out.l, sr, 500), sr) + rt60 (octave (out.r, sr, 500), sr));
                const double high = 0.5 * (rt60 (octave (out.l, sr, 1000), sr) + rt60 (octave (out.r, sr, 1000), sr));
                const double mid = 0.5 * (low + high);
                checkf (std::abs (mid / wanted - 1.0) < 0.03,
                        "reverb %d Hz, decay set %.1f s, damping %.0f Hz: mid decay %.3f s (%+.1f %%), 500 Hz %.3f, 1 kHz %.3f",
                        (int) sr, wanted, damping, mid, 100 * (mid / wanted - 1), low, high);
            }
        }
    }
    {
        // Loudness of the wet signal should not run away with the decay time.
        const Stereo noise = [] { Stereo x (48000 * 8); sig::Noise n; for (size_t i = 0; i < x.size(); ++i) x.l[i] = x.r[i] = 0.2f * n.next(); return x; }();
        for (double d : { 0.6, 2.0, 8.0 })
        {
            const Stereo out = render (SAT_RACK_REVERB, { { "decay", d }, { "mix", 1 } }, noise);
            std::printf ("        reverb wet level, decay %.1f s, white noise in: %+.1f dB against the input\n", d,
                         db (rmsOf (out.l, 48000 * 6, 48000 * 8) / rmsOf (noise.l, 48000 * 6, 48000 * 8)));
        }
        const Stereo same_ = render (SAT_RACK_REVERB, { { "mix", 0 } }, noise);
        check (same (noise, same_), "reverb at mix 0 is the input, bit for bit");
    }
}

// The same curve with no oversampling, to show what the oversampling buys.
void colorBehaviour()
{
    std::printf ("-- Saturation, width, transient shaper\n");
    for (double hz : { 1100.0, 3300.0, 5000.0, 9000.0 })
    {
        const Stereo in = sig::sine (48000, hz, 1.0, 0.5);
        const Stereo out = render (SAT_RACK_SATURATION, { { "drive", 24 } }, in);
        std::vector<float> naive (in.size());
        for (size_t i = 0; i < in.size(); ++i) naive[i] = std::tanh (in.l[i] * (float) std::pow (10.0, 24.0 / 20.0));
        // Every odd harmonic above 24 kHz folds back to these places. `limit` leaves out what
        // lands above it.
        auto aliases = [&] (const std::vector<float>& x, double limit)
        {
            double worst = 0;
            for (int h = 3; h < 400; h += 2)
            {
                double f = std::fmod (h * hz, 48000.0);
                if (f > 24000) f = 48000 - f;
                bool harmonic = false;
                for (int k = 1; k * hz < 24000; k += 2) harmonic = harmonic || std::abs (f - k * hz) < 50;
                if (harmonic || f < 100 || f >= limit) continue;
                worst = std::max (worst, toneAt (x, 48000, f, 4800, 48000));
            }
            return db (worst / toneAt (x, 48000, hz, 4800, 48000));
        };
        float peak = 0;
        for (float v : out.l) peak = std::max (peak, std::abs (v));
        const double heard = aliases (out.l, 20000), all = aliases (out.l, 24001), without = aliases (naive, 20000);
        checkf (heard < -75 && peak < 1.3f,
                "saturation, %.0f Hz driven 24 dB: loudest alias below 20 kHz %.1f dB under the tone (%.1f without oversampling), up to 24 kHz %.1f; peak %.2f",
                hz, heard, without, all, peak);
    }
    {
        const Stereo in = sig::sine (48000, 1000, 1.0, 0.1);
        const Stereo out = render (SAT_RACK_SATURATION, { { "mix", 0 } }, in);
        bool exact = true;
        for (size_t i = 32; i < in.size(); ++i) exact = exact && out.l[i] == in.l[i - 32];
        check (exact, "saturation at mix 0 is the input 32 samples late, bit for bit (below the ceiling)");
        const Stereo wet = render (SAT_RACK_SATURATION, {}, in);
        double worst = 0;
        for (size_t i = 24000; i < in.size(); ++i) worst = std::max (worst, (double) std::abs (wet.l[i] - in.l[i - 32]));
        checkf (worst < 0.01, "saturation at drive 0 lines up with its latency: largest difference %.5f on a 0.1 tone", worst);
    }
    {
        const Stereo in = sig::mixture (48000, 4.0);
        check (same (in, render (SAT_RACK_WIDTH, {}, in)), "width at its defaults changes nothing, bit for bit");
        const Stereo out = render (SAT_RACK_WIDTH, busy (SAT_RACK_WIDTH), in);
        double worst = 0;
        for (size_t i = 0; i < in.size(); ++i)
            worst = std::max (worst, std::abs ((double) out.l[i] + out.r[i] - ((double) in.l[i] + in.r[i])));
        checkf (worst < 1.0e-5, "width, everything on: the mono sum is unchanged (largest difference %.2e)", worst);
        Stereo mono = in;
        mono.r = mono.l;
        const Stereo spread = render (SAT_RACK_WIDTH, { { "spread", 1 } }, mono);
        double side = 0;
        for (size_t i = 48000; i < mono.size(); ++i) side = std::max (side, (double) std::abs (spread.l[i] - spread.r[i]));
        checkf (side > 0.01, "spread gives a mono source a side signal (peak %.3f)", side);
    }
    {
        Stereo in (48000 * 3);
        for (size_t i = 0; i < in.size(); ++i)
            in.l[i] = in.r[i] = (float) (0.7 * std::exp (-(double) (i % 12000) / 2400.0) * std::sin (2 * kPi * 200 * (double) i / 48000));
        const double peak0 = peakOf (in.l, 24000, in.size());
        const double up = db (peakOf (render (SAT_RACK_TRANSIENT, { { "attack", 0.9 } }, in).l, 24000, in.size()) / peak0);
        const double down = db (peakOf (render (SAT_RACK_TRANSIENT, { { "attack", -0.9 } }, in).l, 24000, in.size()) / peak0);
        double tu = 0, td = 0;
        const Stereo su = render (SAT_RACK_TRANSIENT, { { "sustain", 0.9 } }, in), sd = render (SAT_RACK_TRANSIENT, { { "sustain", -0.9 } }, in);
        for (size_t at = 24000; at + 12000 <= in.size(); at += 12000) { tu += rmsOf (su.l, at + 2880, at + 6720); td += rmsOf (sd.l, at + 2880, at + 6720); }
        checkf (up > 1 && down < -1 && db (tu / td) > 1, "transient: onset peak %+.2f / %+.2f dB, tail %.2f dB apart", up, down, db (tu / td));
    }
}

// ------------------------------------------------------------- true peak, checked independently
// 16x with a 256-taps-per-phase Kaiser sinc (beta 10): a finer and longer interpolator than
// the one the limiter itself uses.
double truePeak16 (const std::vector<float>& x)
{
    static std::vector<std::vector<double>> table;
    const int kTaps = 256, kPhases = 16;
    if (table.empty())
    {
        auto bessel = [] (double v) { double s = 1, t = 1; for (int i = 1; i < 60; ++i) { t *= (v / 2) / i; s += t * t; } return s; };
        table.assign (kPhases, std::vector<double> (kTaps));
        for (int p = 0; p < kPhases; ++p)
        {
            double sum = 0;
            for (int m = 0; m < kTaps; ++m)
            {
                const double tau = m - kTaps / 2 + 1 - (double) p / kPhases, r = tau / (kTaps / 2);
                const double w = std::abs (r) < 1 ? bessel (10 * std::sqrt (1 - r * r)) / bessel (10) : 0;
                table[(size_t) p][(size_t) m] = (tau == 0 ? 1 : std::sin (kPi * tau) / (kPi * tau)) * w;
                sum += table[(size_t) p][(size_t) m];
            }
            for (auto& v : table[(size_t) p]) v /= sum;
        }
    }
    double peak = 0;
    const long n = (long) x.size();
    // Only positions with real signal on both sides: cutting a wave off makes its own crest.
    for (long i = kTaps / 2; i < n - kTaps / 2; ++i)
    {
        // Only where a crest could reach the running peak.
        double near = 0;
        for (long j = std::max (0L, i - 2); j <= std::min (n - 1, i + 3); ++j) near = std::max (near, (double) std::abs (x[(size_t) j]));
        if (near * 2.2 < peak) continue;
        for (int p = 0; p < kPhases; ++p)
        {
            double a = 0;
            for (int m = 0; m < kTaps; ++m)
            {
                const long j = i + m - kTaps / 2 + 1;
                if (j >= 0 && j < n) a += table[(size_t) p][(size_t) m] * x[(size_t) j];
            }
            peak = std::max (peak, std::abs (a));
        }
    }
    return peak;
}
double truePeak4 (const std::vector<float>& x)    // the limiter's own measure, same positions
{
    satfx::TruePeakOversampler t;
    double p = 0;
    for (size_t i = 0; i < x.size(); ++i)
    {
        const double v = t.push (x[i]);
        if (i >= 128 + 32) p = std::max (p, v);
    }
    return p;
}

// The desktop test's "hard material", with the same generator.
Stereo hardMaterial (double sr, double secs, unsigned seed)
{
    std::mt19937 rng (seed);
    std::normal_distribution<float> g (0.0f, 1.0f);
    Stereo b ((size_t) (sr * secs));
    float l = 0, r = 0;
    for (size_t i = 0; i < b.size(); ++i)
    {
        l = 0.97f * l + 0.25f * g (rng);
        r = 0.97f * r + 0.25f * g (rng);
        const double t = (double) i / sr;
        const float kick = (float) (1.6 * std::exp (-std::fmod (t, 0.5) * 18.0) * std::sin (2 * kPi * 55.0 * std::fmod (t, 0.5)));
        const float hat = (std::fmod (t, 0.125) < 0.002) ? 1.4f * g (rng) : 0.0f;
        const float tone = (float) (0.9 * std::sin (2 * kPi * 0.37 * sr * t + 0.7));
        b.l[i] = l + kick + hat + 0.3f * tone;
        b.r[i] = r + kick - hat + 0.3f * tone;
    }
    return b;
}

std::vector<std::pair<std::string, Stereo>> limiterWorstCases (double sr)
{
    const size_t n = (size_t) (sr * 3.0);
    std::vector<std::pair<std::string, Stereo>> worst;
    worst.push_back ({ "desktop hard material", hardMaterial (sr, 3.0, 7) });
    worst.push_back ({ "fs/4 at 45 degrees, +6 dB", sig::sine (sr, sr / 4, 3.0, 2.0, kPi / 4) });
    worst.push_back ({ "tone at 0.41 fs", sig::sine (sr, sr * 0.41, 3.0, 1.8, 0.3) });
    worst.push_back ({ "18 kHz, +12 dB", sig::sine (sr, 18000, 3.0, 4.0, 0.6) });
    Stereo clicks_ (n), square (n), noise (n), onset (n), nyq (n);
    sig::Noise a (3), b (4);
    for (size_t i = 0; i < n; ++i)
    {
        clicks_.l[i] = clicks_.r[i] = i % 4801 == 0 ? 4.0f : (i % 4801 == 1 ? -4.0f : 0.0f);
        square.l[i] = square.r[i] = std::fmod ((double) i * 997.0 / sr, 1.0) < 0.5 ? 2.0f : -2.0f;
        noise.l[i] = 3.0f * a.next();
        noise.r[i] = 3.0f * b.next();
        onset.l[i] = onset.r[i] = (i / 9600) % 2 == 1 ? (float) (3.0 * std::sin (2 * kPi * 7000 * (double) i / sr)) : 0.0f;
        nyq.l[i] = nyq.r[i] = (float) ((i & 1 ? -1.5 : 1.5) * ((i / 2400) % 2));
    }
    worst.push_back ({ "isolated +/- pairs, +12 dB", clicks_ });
    worst.push_back ({ "square wave, +6 dB", square });
    worst.push_back ({ "white noise, +9.5 dB", noise });
    worst.push_back ({ "7 kHz bursts from silence", onset });
    worst.push_back ({ "half the sample rate, in bursts", nyq });   // outside what true peak defines
    return worst;
}

void limiterBehaviour()
{
    std::printf ("-- Limiter: true peak of the output, by its own 4x measure and by a separate 16x one\n");
    for (double sr : { 48000.0, 44100.0 })
    {
        const auto worst = limiterWorstCases (sr);

        for (double ceiling : { -1.0, -6.0, 0.0 })
        {
            double over4 = -300, over16 = -300, nyquist4 = -300, nyquist16 = -300;
            std::string name16;
            long clipped = 0;
            for (const auto& w : worst)
            {
                sat_rack* fx = make (SAT_RACK_LIMITER, { { "ceiling", ceiling } }, sr);
                const Stereo out = sig::run (fx, w.second);
                clipped += (long) sat_rack_get (fx, 1);
                sat_rack_destroy (fx);
                const double four = db (std::max (truePeak4 (out.l), truePeak4 (out.r))) - ceiling;
                const double sixteen = db (std::max (truePeak16 (out.l), truePeak16 (out.r))) - ceiling;
                if (w.first.rfind ("half", 0) == 0) { nyquist4 = four; nyquist16 = sixteen; }
                else
                {
                    over4 = std::max (over4, four);
                    if (sixteen > over16) { over16 = sixteen; name16 = w.first; }
                }
                if (ceiling == -1.0) std::printf ("        %-34s against -1 dB: 4x %+.3f dB, 16x %+.3f dB\n", w.first.c_str(), four, sixteen);
            }
            std::printf ("        (content at exactly half the rate, not judged: 4x %+.3f, 16x %+.3f dB)\n", nyquist4, nyquist16);
            checkf (over4 <= 0.005, "%d Hz, ceiling %.0f: 4x true peak over the ceiling by %+.3f dB at most (16x: %+.3f, %s); clip guard %ld samples",
                    (int) sr, ceiling, over4, over16, name16.c_str(), clipped);
        }
    }
    // The stricter mode: the finer measure too stays at or under the ceiling.
    for (double sr : { 48000.0, 44100.0 })
    {
        const auto worst = limiterWorstCases (sr);
        for (double ceiling : { -1.0, -6.0, 0.0 })
        {
            double over4 = -300, over16 = -300, lost = 0, lostWorst = 0;
            std::string name16, nameLost;
            for (const auto& w : worst)
            {
                if (w.first.rfind ("half", 0) == 0) continue;
                const Stereo plain = render (SAT_RACK_LIMITER, { { "ceiling", ceiling } }, w.second, sr);
                const Stereo out = render (SAT_RACK_LIMITER, { { "ceiling", ceiling }, { "strict", 1 } }, w.second, sr);
                const double four = db (std::max (truePeak4 (out.l), truePeak4 (out.r))) - ceiling;
                const double sixteen = db (std::max (truePeak16 (out.l), truePeak16 (out.r))) - ceiling;
                over4 = std::max (over4, four);
                if (sixteen > over16) { over16 = sixteen; name16 = w.first; }
                const double less = db (rmsOf (plain.l, 4800, plain.size()) / rmsOf (out.l, 4800, out.size()));
                lost += less / (double) (worst.size() - 1);
                if (less > lostWorst) { lostWorst = less; nameLost = w.first; }
            }
            checkf (over4 <= 0.005 && over16 <= 0.005,
                    "%d Hz stricter, ceiling %.0f: 16x true peak at most %+.3f dB against it (%s), 4x %+.3f; quieter than the default by %.3f dB on average, %.3f at most (%s)",
                    (int) sr, ceiling, over16, name16.c_str(), over4, lost, lostWorst, nameLost.c_str());
        }
    }
    {
        const Stereo in = hardMaterial (48000, 3.0, 7);
        Stereo quiet = in;
        for (size_t i = 0; i < quiet.size(); ++i) { quiet.l[i] *= 0.05f; quiet.r[i] *= 0.05f; }
        const Stereo out = render (SAT_RACK_LIMITER, {}, quiet);
        bool exact = true;
        for (size_t i = 127; i < quiet.size(); ++i) exact = exact && out.l[i] == quiet.l[i - 127] && out.r[i] == quiet.r[i - 127];
        check (exact, "under the ceiling the limiter is a 127-sample delay, bit for bit");
        // Ceiling turned down while running.
        sat_rack* fx = make (SAT_RACK_LIMITER, { { "ceiling", 0 } });
        Stereo out2 (in.size());
        for (size_t at = 0; at < in.size(); at += 128)
        {
            if (at == 64000) sat_rack_set_param (fx, 0, -12);
            sat_rack_process (fx, in.l.data() + at, in.r.data() + at, out2.l.data() + at, out2.r.data() + at, (int) std::min ((size_t) 128, in.size() - at));
        }
        sat_rack_destroy (fx);
        const std::vector<float> after (out2.l.begin() + 64000 + 256, out2.l.end());
        checkf (db (truePeak4 (after)) <= -12 + 0.005, "ceiling moved from 0 to -12 while running: true peak afterwards %.3f dB", db (truePeak4 (after)));
    }
}

// ------------------------------------------------------------- loudness: EBU reference signals
// Generated as the desktop test stemdeck_loudness.cpp generates them.
struct Tone
{
    double sr, hz = 1000.0, phase = 0.0;
    Stereo data;
    void add (double secs, double dbfs)
    {
        const double a = std::pow (10.0, dbfs / 20.0);
        const auto n = (size_t) std::llround (secs * sr);
        for (size_t i = 0; i < n; ++i)
        {
            const float v = (float) (a * std::sin (phase));
            data.l.push_back (v);
            data.r.push_back (v);
            phase += 2.0 * kPi * hz / sr;
        }
    }
};
struct Reading { std::vector<double> m, s; double i = 0, range = 0, tp = 0; };
Reading measure (const Stereo& x, double sr)
{
    satfx::LoudnessAnalyzer a;
    a.prepare (sr);
    Reading r;
    const size_t hop = (size_t) std::lround (0.1 * sr);
    for (size_t i = 0; i < x.size(); ++i)
    {
        a.push (x.l[i], x.r[i]);
        if ((i + 1) % hop == 0) { r.m.push_back (a.momentary()); r.s.push_back (a.shortTerm()); }
    }
    a.finish();
    r.i = a.integrated();
    r.range = a.range();
    r.tp = a.truePeakDb();
    return r;
}

void meterBehaviour()
{
    std::printf ("-- Loudness meter: EBU Tech 3341 / 3342 signals, generated as the desktop test does\n");
    {
        const auto k = satfx::KWeighting::forRate (48000.0);
        const double pb[] { 1.53512485958697, -2.69169618940638, 1.19839281085285 };
        double worst = 0;
        for (int i = 0; i < 3; ++i) worst = std::max (worst, std::abs (k.pb[i] - pb[i]));
        worst = std::max ({ worst, std::abs (k.pa[1] + 1.69065929318241), std::abs (k.pa[2] - 0.73248077421585),
                            std::abs (k.ra[1] + 1.99004745483398), std::abs (k.ra[2] - 0.99007225036621) });
        checkf (worst < 1.0e-7, "K-weighting at 48 kHz matches the printed coefficients (largest difference %.1e)", worst);
    }
    for (double sr : { 48000.0, 44100.0 })
    {
        for (double level : { -23.0, -33.0 })
        {
            Tone t { sr }; t.add (20.0, level);
            const Reading r = measure (t.data, sr);
            double worst = std::abs (r.i - level);
            for (size_t i = 4; i < r.m.size(); ++i) worst = std::max (worst, std::abs (r.m[i] - level));
            for (size_t i = 30; i < r.s.size(); ++i) worst = std::max (worst, std::abs (r.s[i] - level));
            checkf (worst <= 0.1, "%d Hz case %d: M, S, I of a %.0f dBFS tone, worst error %.3f LU", (int) sr, level > -30 ? 1 : 2, level, worst);
        }
        auto integrated = [sr] (const char* name, std::initializer_list<std::pair<double, double>> parts)
        {
            Tone t { sr };
            for (auto p : parts) t.add (p.first, p.second);
            const double i = measure (t.data, sr).i;
            checkf (std::abs (i + 23.0) <= 0.1, "%d Hz %s: I = %.3f LUFS (expected -23.0)", (int) sr, name, i);
        };
        integrated ("case 3", { { 10, -36 }, { 60, -23 }, { 10, -36 } });
        integrated ("case 4", { { 10, -72 }, { 10, -36 }, { 60, -23 }, { 10, -36 }, { 10, -72 } });
        integrated ("case 5", { { 20, -26 }, { 20.1, -20 }, { 20, -26 } });
        {
            Tone t { sr }; for (int i = 0; i < 20; ++i) { t.add (1.34, -20); t.add (1.66, -30); }
            const Reading r = measure (t.data, sr);
            double worst = 0;
            for (size_t i = 30; i < r.s.size(); ++i) worst = std::max (worst, std::abs (r.s[i] + 23.0));
            checkf (worst <= 0.1, "%d Hz case 9: short-term stays at -23.0 (worst error %.3f LU)", (int) sr, worst);
        }
        {
            Tone t { sr }; for (int i = 0; i < 50; ++i) { t.add (0.18, -20); t.add (0.22, -30); }
            const Reading r = measure (t.data, sr);
            double worst = 0;
            for (size_t i = 4; i < r.m.size(); ++i) worst = std::max (worst, std::abs (r.m[i] + 23.0));
            checkf (worst <= 0.1, "%d Hz case 12: momentary stays at -23.0 (worst error %.3f LU)", (int) sr, worst);
        }
        {
            auto lra = [sr] (std::initializer_list<std::pair<double, double>> parts)
            { Tone t { sr }; for (auto p : parts) t.add (p.first, p.second); return measure (t.data, sr).range; };
            const double a = lra ({ { 20, -20 }, { 20, -30 } }), b = lra ({ { 20, -20 }, { 20, -15 } }), c = lra ({ { 20, -40 }, { 20, -20 } }),
                         d = lra ({ { 20, -50 }, { 20, -35 }, { 20, -20 }, { 20, -35 }, { 20, -50 } });
            checkf (std::abs (a - 10) <= 1 && std::abs (b - 5) <= 1 && std::abs (c - 20) <= 1 && std::abs (d - 15) <= 1,
                    "%d Hz range cases 1-4: %.2f / %.2f / %.2f / %.2f LU (expected 10 / 5 / 20 / 15)", (int) sr, a, b, c, d);
        }
        struct TP { const char* name; double frac, phase, dbfs; };
        for (const TP& c : { TP { "15", 4, 0, -6 }, TP { "16", 4, 45, -6 }, TP { "17", 6, 60, -6 }, TP { "18", 8, 67.5, -6 }, TP { "19", 4, 45, 3 } })
        {
            Stereo x = sig::sine (sr, sr / c.frac, 1.0, std::pow (10.0, c.dbfs / 20.0), c.phase * kPi / 180.0);
            const size_t fade = (size_t) (0.05 * sr), n = x.size();
            for (size_t i = 0; i < fade; ++i)
            {
                const float w = (float) (0.5 - 0.5 * std::cos (kPi * (double) i / (double) fade));
                x.l[i] *= w; x.r[i] *= w; x.l[n - 1 - i] *= w; x.r[n - 1 - i] *= w;
            }
            const double err = measure (x, sr).tp - c.dbfs;
            checkf (err <= 0.2 && err >= -0.4, "%d Hz case %s: true peak error %+.4f dB", (int) sr, c.name, err);
        }
    }
    // The same through the module, as the page will read it.
    {
        Tone t { 48000 }; t.add (10, -36); t.add (60, -23); t.add (10, -36);
        sat_rack* fx = make (SAT_RACK_LOUDNESS, {});
        const Stereo out = sig::run (fx, t.data);
        const double i = sat_rack_get (fx, 2), m = sat_rack_get (fx, 0);
        sat_rack_destroy (fx);
        checkf (std::abs (i + 23.0) <= 0.1 && std::abs (m + 36.0) <= 0.1 && same (out, t.data),
                "through the module: I = %.3f, momentary = %.3f, audio untouched", i, m);
    }
}

void presetBehaviour()
{
    std::printf ("-- Presets\n");
    const std::string all = sat_rack_catalog_json();
    int bad = 0, count = 0;
    double hottest = -300;
    for (int type = 1; type < SAT_RACK_TYPE_END; ++type)
    {
        if (! exists (type)) continue;
        const auto ps = paramsOf (type);
        size_t at = all.find ("\"presets\":[", all.find ("{\"type\":" + std::to_string (type) + ","));
        const size_t end = all.find ("]}", at);
        while ((at = all.find ("\"values\":\"", at)) != std::string::npos && at < end)
        {
            at += 10;
            std::string values = all.substr (at, all.find ('"', at) - at);
            sat_rack* fx = sat_rack_create (type);
            size_t from = 0;
            while (from < values.size())
            {
                const size_t comma = std::min (values.find (',', from), values.size());
                const std::string one = values.substr (from, comma - from);
                const size_t eq = one.find ('=');
                const int id = idOf (ps, one.substr (0, eq));
                const double v = std::atof (one.c_str() + eq + 1);
                if (id < 0 || v < ps[(size_t) id].min - 1e-6 || v > ps[(size_t) id].max + 1e-6) ++bad;
                sat_rack_set_param (fx, id, v);
                from = comma + 1;
            }
            sat_rack_prepare (fx, 48000, 128);
            const Stereo out = sig::run (fx, sig::mixture (48000, 2.0));
            for (float v : out.l) hottest = std::max (hottest, db (std::abs (v)));
            sat_rack_destroy (fx);
            ++count;
        }
    }
    checkf (bad == 0 && count > 30, "%d presets: every name and value is inside its table (%d outside); loudest output %.1f dBFS", count, bad, hottest);
}

// Auto Pitch: that it tunes, how late it says it is against how late it is, and reset.
void pitchBehaviour()
{
    std::printf ("-- Auto Pitch\n");
    const double sr = 48000.0;
    // A harmonic tone 35 cents above A3. Key C major (the default), so the note is A3.
    Stereo in ((size_t) (sr * 3.0));
    const double f0 = 220.0 * std::pow (2.0, 35.0 / 1200.0);
    for (size_t i = 0; i < in.size(); ++i)
    {
        double v = 0.0;
        for (int h = 1; h <= 8; ++h) v += std::sin (2 * kPi * f0 * h * (double) i / sr) / h;
        in.l[i] = in.r[i] = (float) (0.2 * v);
    }
    for (int delay = 0; delay < 2; ++delay)
    {
        sat_rack* fx = sat_rack_create (SAT_RACK_AUTOPITCH);
        sat_rack_set_param (fx, 4, delay);
        sat_rack_prepare (fx, sr, 128);
        const int late = sat_rack_latency (fx);
        const Stereo a = sig::run (fx, in);
        const double sung = sat_rack_get (fx, 0), target = sat_rack_get (fx, 1), cents = sat_rack_get (fx, 2);
        sat_rack_reset (fx);
        const Stereo b = sig::run (fx, in);
        size_t differ = 0;
        for (size_t i = 0; i < a.size(); ++i) differ += a.l[i] != b.l[i];
        // Upward zero crossings of the last second, after a low-pass that leaves the fundamental.
        double low1 = 0, low2 = 0, was = 0, first = -1, last = -1;
        int count = 0;
        const double k = 1.0 - std::exp (-2 * kPi * 250.0 / sr);
        for (size_t i = (size_t) sr; i < a.size(); ++i)
        {
            low1 += k * (a.l[i] - low1);
            low2 += k * (low1 - low2);
            if (i > (size_t) (2 * sr) && was <= 0 && low2 > 0)
            {
                const double at = (double) i - 1 + was / (was - low2);
                if (first < 0) first = at; else ++count;
                last = at;
            }
            was = low2;
        }
        const double off = count > 0 ? 1200.0 * std::log2 (sr * count / (last - first) / 220.0) : 1e9;
        checkf (std::abs (off) < 5.0 && std::abs (target - 57.0) < 1e-9 && std::abs (sung - 57.35) < 0.05 && std::abs (cents + 35.0) < 5.0,
                "%s: a tone 35 cents above A3 comes out %+.2f cents from it (sung %.2f, target %.0f, correction %+.1f); latency %d samples",
                delay ? "Live" : "Lowest", off, sung, target, cents, late);
        checkf (differ == 0, "%s: a take after reset equals the first take (%zu samples differ)", delay ? "Live" : "Lowest", differ);
        sat_rack_destroy (fx);
    }
    {
        // Amount 0 is the voice as sung, only late.
        sat_rack* fx = sat_rack_create (SAT_RACK_AUTOPITCH);
        sat_rack_set_param (fx, 2, 0);
        sat_rack_prepare (fx, sr, 128);
        const int late = sat_rack_latency (fx);
        const Stereo out = sig::run (fx, in);
        double diff = 0, ref = 0;
        for (size_t i = (size_t) sr; i < in.size(); ++i)
        {
            const double d = out.l[i] - in.l[i - (size_t) late];
            diff += d * d;
            ref += in.l[i] * (double) in.l[i];
        }
        checkf (diff / ref < 1.0e-4, "amount 0 is the input %d samples late (difference %.1f dB)", late, 10 * std::log10 (diff / ref + 1e-30));
        sat_rack_destroy (fx);
    }
}

void behaviour()
{
    eqBehaviour();
    dynamicsBehaviour();
    timeBehaviour();
    colorBehaviour();
    limiterBehaviour();
    meterBehaviour();
    pitchBehaviour();
    presetBehaviour();
}
