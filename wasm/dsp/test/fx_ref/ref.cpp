// Reference comparison: the plug-in suite's own modules (commit be9116a3) and the desktop
// limiter and meter, built with real JUCE, against the effect rack, on the same signals.
#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_dsp/juce_dsp.h>
#include <sattari_audio_core/modules/EqModule.h>
#include <sattari_audio_core/modules/CompModule.h>
#include <sattari_audio_core/modules/GateModule.h>
#include <sattari_audio_core/modules/DeEssModule.h>
#include <sattari_audio_core/modules/EchoModule.h>
#include <sattari_audio_core/modules/SpaceModule.h>
#include <sattari_audio_core/modules/HeatModule.h>
#include <sattari_audio_core/modules/ImageModule.h>
#include <sattari_audio_core/modules/TransientModule.h>
#include "MasterLimiter.h"
#include "LoudnessMeter.h"
#include "fx_signals.h"
#include <cstdio>
#include <map>
#include <memory>
#include <random>
#include <string>

using sig::Stereo;
using sig::kPi;
using Map = std::map<std::string, double>;

namespace
{
struct Host : juce::AudioProcessor
{
    Host() : AudioProcessor (BusesProperties().withInput ("in", juce::AudioChannelSet::stereo(), true)
                                              .withOutput ("out", juce::AudioChannelSet::stereo(), true)) {}
    const juce::String getName() const override { return "h"; }
    void prepareToPlay (double, int) override {}
    void releaseResources() override {}
    void processBlock (juce::AudioBuffer<float>&, juce::MidiBuffer&) override {}
    double getTailLengthSeconds() const override { return 0; }
    bool acceptsMidi() const override { return false; }
    bool producesMidi() const override { return false; }
    juce::AudioProcessorEditor* createEditor() override { return nullptr; }
    bool hasEditor() const override { return false; }
    int getNumPrograms() override { return 1; }
    int getCurrentProgram() override { return 0; }
    void setCurrentProgram (int) override {}
    const juce::String getProgramName (int) override { return {}; }
    void changeProgramName (int, const juce::String&) override {}
    void getStateInformation (juce::MemoryBlock&) override {}
    void setStateInformation (const void*, int) override {}
};

struct Out { Stereo audio; int latency = 0; };

template <typename M>
Out plugin (const Map& values, const Stereo& in)
{
    M module;
    Host host;
    typename M::ParamList list;
    module.addParameters (list, "");
    juce::AudioProcessorValueTreeState state (host, nullptr, "s", { list.begin() == list.end() ? juce::AudioProcessorValueTreeState::ParameterLayout {} : juce::AudioProcessorValueTreeState::ParameterLayout { std::make_move_iterator (list.begin()), std::make_move_iterator (list.end()) } });
    module.link (state, "");
    for (const auto& kv : values)
    {
        auto* p = state.getParameter (kv.first);
        if (p == nullptr) { std::printf ("no parameter %s\n", kv.first.c_str()); std::exit (1); }
        p->setValueNotifyingHost (p->convertTo0to1 ((float) kv.second));
    }
    module.prepare (48000, 512, 2);
    sattari::host::TransportSnapshot t;
    t.bpm = 120; t.hasHostBpm = true;
    Out o { in, 0 };
    juce::MidiBuffer midi;
    for (size_t at = 0; at < in.size(); at += 512)
    {
        float* ch[2] { o.audio.l.data() + at, o.audio.r.data() + at };
        juce::AudioBuffer<float> view (ch, 2, (int) std::min ((size_t) 512, in.size() - at));
        module.setTransport (t);
        module.process (view, midi);
    }
    o.latency = module.latencySamples();
    return o;
}

Out rack (int type, const Map& values, const Stereo& in)
{
    sat_rack* fx = sat_rack_create (type);
    const std::string all = sat_rack_catalog_json();
    const size_t from = all.find ("{\"type\":" + std::to_string (type) + ",");
    for (const auto& kv : values)
    {
        // The position of this id in the type's list.
        size_t at = all.find ("\"params\":[", from);
        int id = 0;
        const size_t want = all.find ("{\"id\":\"" + kv.first + "\"", at);
        while ((at = all.find ("{\"id\":\"", at)) < want) { ++id; at += 3; }
        sat_rack_set_param (fx, id, kv.second);
    }
    sat_rack_set_transport (fx, 120, 0, 0);
    sat_rack_prepare (fx, 48000, 128);
    Out o { sig::run (fx, in), sat_rack_latency (fx) };
    sat_rack_destroy (fx);
    return o;
}

double db (double g) { return g > 1e-12 ? 20 * std::log10 (g) : -240; }
double rmsOf (const std::vector<float>& x, size_t from, size_t to)
{
    double s = 0;
    for (size_t i = from; i < to; ++i) s += (double) x[i] * x[i];
    return std::sqrt (s / (double) (to - from));
}
double toneAt (const std::vector<float>& x, double hz, size_t from)
{
    double re = 0, im = 0;
    for (size_t i = from; i < x.size(); ++i) { re += x[i] * std::cos (2 * kPi * hz * i / 48000); im += x[i] * std::sin (2 * kPi * hz * i / 48000); }
    return 2 * std::sqrt (re * re + im * im) / (double) (x.size() - from);
}
// RMS of the difference against RMS of the plug-in's output, latencies removed, after `skip`.
void report (const char* name, const Out& a, const Out& b, size_t skip = 4800)
{
    double d = 0, r = 0, worst = 0;
    const size_t n = a.audio.size() - (size_t) std::max (a.latency, b.latency);
    for (size_t i = skip; i < n; ++i)
    {
        const double x = a.audio.l[i + (size_t) a.latency], y = b.audio.l[i + (size_t) b.latency];
        d += (x - y) * (x - y);
        r += x * x;
        worst = std::max (worst, std::abs (x - y));
    }
    char diff[32];
    if (d == 0) std::snprintf (diff, sizeof diff, "identical");
    else std::snprintf (diff, sizeof diff, "%.1f dB", 10 * std::log10 (d / std::max (r, 1e-30)));
    std::printf ("| %s | %s | %.4f | %+.3f dB |\n", name, diff, worst,
                 db (rmsOf (b.audio.l, skip, n)) - db (rmsOf (a.audio.l, skip, n)));
}
Stereo two (double f1, double a1, double f2, double a2)
{
    Stereo x = sig::sine (48000, f1, 1.0, a1);
    const Stereo y = sig::sine (48000, f2, 1.0, a2);
    for (size_t i = 0; i < x.size(); ++i) { x.l[i] += y.l[i]; x.r[i] += y.r[i]; }
    return x;
}
Stereo bursts()
{
    Stereo x (144000);
    for (size_t i = 0; i < x.size(); ++i)
        x.l[i] = x.r[i] = (float) (0.7 * std::exp (-(double) (i % 12000) / 2400.0) * std::sin (2 * kPi * 200 * i / 48000.0));
    return x;
}
} // namespace

int main()
{
    juce::ScopedJuceInitialiser_GUI init;
    using namespace sattari::dsp;
    const Stereo mix = sig::mixture (48000, 4.0);
    std::printf ("| Case | Difference from the plug-in | Largest sample difference | Level, ours minus plug-in |\n|---|---|---|---|\n");

    const Map eqBoost { { "f2", 1000 }, { "g2", 12 }, { "q2", 1 } }, eqCut { { "f2", 1000 }, { "g2", -12 }, { "q2", 1 } };
    const Map eqDyn { { "f2", 1000 }, { "g2", -12 }, { "q2", 1 }, { "d2", 1 } };
    const Map eqAll { { "hpf", 90 }, { "lpf", 12000 }, { "g1", -6 }, { "g2", 5 }, { "d2", 0.8 }, { "g3", -4 }, { "output", -3 } };
    for (auto& c : std::initializer_list<std::pair<const char*, std::pair<Map, Stereo>>> {
             { "EQ, +12 dB bell, 1 kHz tone", { eqBoost, sig::sine (48000, 1000, 1, 0.3) } },
             { "EQ, -12 dB bell, 1 kHz tone", { eqCut, sig::sine (48000, 1000, 1, 0.3) } },
             { "EQ, high-pass 300, 80 Hz tone", { { { "hpf", 300 } }, sig::sine (48000, 80, 1, 0.3) } },
             { "EQ, dynamic cut, loud tone", { eqDyn, sig::sine (48000, 1000, 1, 0.8) } },
             { "EQ, dynamic cut, quiet tone", { eqDyn, sig::sine (48000, 1000, 1, 0.02) } },
             { "EQ, many bands, mixture", { eqAll, mix } } })
        report (c.first, plugin<EqModule> (c.second.first, c.second.second), rack (SAT_RACK_EQ, c.second.first, c.second.second));

    const Map comp { { "threshold", -24 }, { "ratio", 4 }, { "knee", 0 }, { "attack", 5 }, { "release", 120 } };
    const Map compMix { { "threshold", -30 }, { "ratio", 6 }, { "autoGain", 1 }, { "autoRelease", 1 } };
    const Map compKey { { "threshold", -30 }, { "ratio", 6 }, { "keyHpf", 120 } };
    Map compKeyP = compKey; compKeyP.erase ("keyHpf"); compKeyP["scHpf"] = 120;
    report ("Compressor, contract settings, hot 220 Hz tone", plugin<CompModule> (comp, sig::sine (48000, 220, 1, 0.5)), rack (SAT_RACK_COMPRESSOR, comp, sig::sine (48000, 220, 1, 0.5)));
    report ("Compressor, contract settings, quiet tone", plugin<CompModule> (comp, sig::sine (48000, 220, 1, 0.03)), rack (SAT_RACK_COMPRESSOR, comp, sig::sine (48000, 220, 1, 0.03)));
    report ("Compressor, auto gain and release, mixture", plugin<CompModule> (compMix, mix), rack (SAT_RACK_COMPRESSOR, compMix, mix));
    report ("Compressor, key high-pass 120 Hz, mixture (meant to differ)", plugin<CompModule> (compKeyP, mix), rack (SAT_RACK_COMPRESSOR, compKey, mix));

    const Map gate { { "threshold", -40 }, { "range", 60 }, { "attack", 0.5 }, { "hold", 40 }, { "release", 60 }, { "lookahead", 0 }, { "hysteresis", 6 } };
    const Map gateMix { { "threshold", -25 }, { "range", 40 }, { "lookahead", 2 } };
    Map gateExp = gateMix; gateExp["expander"] = 1;
    report ("Gate, contract settings, hot tone", plugin<GateModule> (gate, sig::sine (48000, 220, 1, 0.5)), rack (SAT_RACK_GATE, gate, sig::sine (48000, 220, 1, 0.5)));
    report ("Gate, contract settings, quiet tone", plugin<GateModule> (gate, sig::sine (48000, 220, 1, 0.001)), rack (SAT_RACK_GATE, gate, sig::sine (48000, 220, 1, 0.001)));
    report ("Gate, look-ahead 2 ms, mixture", plugin<GateModule> (gateMix, mix), rack (SAT_RACK_GATE, gateMix, mix));
    report ("Gate, expander, mixture", plugin<GateModule> (gateExp, mix), rack (SAT_RACK_GATE, gateExp, mix));

    const Map de { { "freq", 4500 }, { "threshold", -45 }, { "range", 18 } };
    Map deWide = de; deWide["mode"] = 1;
    report ("De-esser, contract signal (300 Hz + 7 kHz)", plugin<DeEssModule> (de, two (300, 0.3, 7000, 0.3)), rack (SAT_RACK_DEESSER, de, two (300, 0.3, 7000, 0.3)));
    report ("De-esser, whole voice, mixture", plugin<DeEssModule> (deWide, mix), rack (SAT_RACK_DEESSER, deWide, mix));

    Stereo click (96000); click.l[0] = click.r[0] = 1;
    const Map echoP { { "mix", 1 }, { "feedback", 0.6 }, { "tone", 0 } };
    report ("Echo, contract impulse, 1/8 at 120 bpm", plugin<EchoModule> (echoP, click), rack (SAT_RACK_ECHO, echoP, click), 0);
    const Map echoQ { { "feedback", 0.6 }, { "diffusion", 0.5 }, { "duck", 0.5 }, { "width", 0.5 } };
    report ("Echo, tone, smear, duck, mixture", plugin<EchoModule> (echoQ, mix), rack (SAT_RACK_ECHO, echoQ, mix));

    for (double attack : { 0.9, -0.9 })
    {
        const Map t { { "attack", attack }, { "sustain", -attack } };
        report (attack > 0 ? "Transient, attack up, bursts" : "Transient, attack down, bursts",
                plugin<TransientModule> (t, bursts()), rack (SAT_RACK_TRANSIENT, t, bursts()));
    }

    const Map img { { "width", 1.5 }, { "widthLow", 0.5 } };
    report ("Width, 1.5 with narrow lows, mixture", plugin<ImageModule> (img, mix), rack (SAT_RACK_WIDTH, img, mix));

    std::printf ("\nSaturation (different oversampling filter, so levels and harmonics are compared, not samples)\n");
    std::printf ("| Model | Plug-in latency / ours | RMS plug-in / ours, dB | 3rd harmonic plug-in / ours, dB | 5th |\n|---|---|---|---|---|\n");
    const char* models[] = { "Tube", "Tape", "Transformer", "Transistor" };
    for (int m = 0; m < 4; ++m)
    {
        const Map p { { "model", m }, { "drive", 24 }, { "output", -12 }, { "bias", 0.2 } };
        const Stereo in = sig::sine (48000, 180, 1, 0.9);
        const Out a = plugin<HeatModule> (p, in), b = rack (SAT_RACK_SATURATION, p, in);
        std::printf ("| %s | %d / %d | %.3f / %.3f | %.2f / %.2f | %.2f / %.2f |\n", models[m], a.latency, b.latency,
                     db (rmsOf (a.audio.l, 4800, 48000)), db (rmsOf (b.audio.l, 4800, 48000)),
                     db (toneAt (a.audio.l, 540, 4800)), db (toneAt (b.audio.l, 540, 4800)),
                     db (toneAt (a.audio.l, 900, 4800)), db (toneAt (b.audio.l, 900, 4800)));
    }

    std::printf ("\nReverb (a different design on purpose): contract signal, 50 ms of 300 Hz then silence\n");
    Stereo burst (57600);
    for (int i = 0; i < 2400; ++i) burst.l[(size_t) i] = burst.r[(size_t) i] = (float) (0.5 * std::sin (2 * kPi * 300 * i / 48000.0));
    const Out sp = plugin<SpaceModule> ({ { "revmix", 0.7 }, { "div", 0 }, { "delaymix", 0 } }, burst);
    const Out rv = rack (SAT_RACK_REVERB, { { "mix", 0.7 } }, burst);
    std::printf ("tail 0.6 to 1.0 s, dB: plug-in Space %.1f, our reverb at its defaults %.1f\n",
                 db (rmsOf (sp.audio.l, 28800, 48000)), db (rmsOf (rv.audio.l, 28800, 48000)));

    std::printf ("\nDesktop limiter and meter against the port (desktop test's hard material, 20 s)\n");
    for (double sr : { 48000.0, 44100.0 })
    {
        std::mt19937 rng (7); std::normal_distribution<float> g (0.0f, 1.0f);
        Stereo x ((size_t) (sr * 20)); float l = 0, r = 0;
        for (size_t i = 0; i < x.size(); ++i)
        {
            l = 0.97f * l + 0.25f * g (rng); r = 0.97f * r + 0.25f * g (rng);
            const double t = i / sr;
            const float kick = (float) (1.6 * std::exp (-std::fmod (t, 0.5) * 18.0) * std::sin (2 * kPi * 55.0 * std::fmod (t, 0.5)));
            const float hat = (std::fmod (t, 0.125) < 0.002) ? 1.4f * g (rng) : 0.0f;
            const float tone = (float) (0.9 * std::sin (2 * kPi * 0.37 * sr * t + 0.7));
            x.l[i] = l + kick + hat + 0.3f * tone; x.r[i] = r + kick - hat + 0.3f * tone;
        }
        Stereo a = x;
        MasterLimiter lim; lim.prepare (sr);
        for (size_t at = 0; at < a.size(); at += 512)
        {
            float* ch[2] { a.l.data() + at, a.r.data() + at };
            lim.processRaw (ch, 2, (int) std::min ((size_t) 512, a.size() - at), -1.0f);
        }
        sat_rack* fx = sat_rack_create (SAT_RACK_LIMITER); sat_rack_prepare (fx, sr, 128);
        const Stereo b = sig::run (fx, x);
        const bool same = a.l == b.l && a.r == b.r;
        std::printf ("%d Hz limiter: latency %d / %d, output %s\n", (int) sr, lim.getLatencySamples(), sat_rack_latency (fx), same ? "identical, sample for sample" : "DIFFERENT");
        sat_rack_destroy (fx);

        juce::AudioBuffer<float> buf (2, (int) a.size());
        std::copy (a.l.begin(), a.l.end(), buf.getWritePointer (0));
        std::copy (a.r.begin(), a.r.end(), buf.getWritePointer (1));
        const auto d = stemdeck::LoudnessMeter::measure (buf, sr);
        sat_rack* m = sat_rack_create (SAT_RACK_LOUDNESS); sat_rack_prepare (m, sr, 128);
        sig::run (m, a);
        std::printf ("%d Hz meter, desktop / port: I %.6f / %.6f, range %.6f / %.6f, max momentary %.6f / %.6f, max short-term %.6f / %.6f, true peak %.6f / %.6f (port: no offline flush)\n",
                     (int) sr, d.integratedLufs, sat_rack_get (m, 2), d.loudnessRange, sat_rack_get (m, 3), d.maxMomentaryLufs, sat_rack_get (m, 5),
                     d.maxShortTermLufs, sat_rack_get (m, 6), d.truePeakDb, sat_rack_get (m, 4));
        sat_rack_destroy (m);
    }
    return 0;
}
