// The instrument behind inst_api.h: step patterns, clip notes and live notes placed from a
// tempo map, played on pads or synth voices, through a bus limiter. GPLv3.
// Nothing allocates after prepare except sat_inst_source_alloc.
#include "inst_api.h"

#include "inst_SattariRhythmPatterns.h"
#include "inst_kits.h"
#include "inst_voices.h"

#include <algorithm>
#include <cmath>
#include <cstring>
#include <new>

using namespace sattari::inst;

namespace
{

constexpr int kChunk = 128;                  // events are gathered this many samples at a time
constexpr int kEvents = 512;
constexpr double kStepBeats = 0.25;

// The engine's tempo map, the same sums in the same order (wasm/engine/src/sat_engine.cpp).
struct TempoMap
{
    int count = 1;
    double beat[SAT_INST_TEMPO_POINTS] = { 0.0 };
    double bpm[SAT_INST_TEMPO_POINTS] = { 120.0 };
    double sample[SAT_INST_TEMPO_POINTS] = { 0.0 };
    double sr = 48000.0;

    double samplesPerBeat (int i) const noexcept { return sr * 60.0 / bpm[i]; }
    void finish() noexcept
    {
        if (count < 1) { count = 1; beat[0] = 0; bpm[0] = 120.0; }
        beat[0] = 0.0;
        sample[0] = 0.0;
        for (int i = 1; i < count; ++i)
            sample[i] = sample[i - 1] + (beat[i] - beat[i - 1]) * samplesPerBeat (i - 1);
    }
    double toSample (double b) const noexcept
    {
        int i = 0;
        while (i + 1 < count && beat[i + 1] <= b) ++i;
        return sample[i] + (b - beat[i]) * samplesPerBeat (i);
    }
    double toBeat (double s) const noexcept
    {
        int i = 0;
        while (i + 1 < count && sample[i + 1] <= s) ++i;
        return beat[i] + (s - sample[i]) / samplesPerBeat (i);
    }
    // The one sample a beat lands on.
    double place (double b) const noexcept { return std::floor (toSample (b) + 0.5); }
};

struct Note
{
    double beat = 0, length = 0;
    float velocity = 0.8f, probability = 1.0f;
    int note = 60;
};

struct LiveEvent { double beat; int note; float velocity; bool on; };

// A note still held down in one-note mode: when a newer one is let go, the voice returns to it.
struct Held { int note; int midi; From from; double offBeat; };
constexpr int kHeld = 16;

struct Event
{
    int at;                // sample in the chunk
    int order;             // note offs before note ons at the same sample
    bool on;
    From from;
    int note;              // pads from steps: the pad
    float velocity;
    double offBeat;
};

struct Pattern
{
    int steps = 16;
    float velocity[SAT_INST_PADS][SAT_INST_STEPS] = {};
    float probability[SAT_INST_PADS][SAT_INST_STEPS] = {};
};

struct Pad
{
    const float* left = nullptr;
    const float* right = nullptr;
    int frames = 0;              // kit sounds
    int source = -1;             // >= 0: the user's audio in that slot
    double first = 0, end = 0;   // user audio: the slice (end 0 = all)
    double rateRatio = 1.0;      // source rate over engine rate
    float levelDb = 0, pan = 0, pitch = 0, decay = 0.5f, attack = 0, release = 0.05f;
    int choke = 0;
    bool held = false;
    PadTimes times { 0.1f, 0.2f };
};

struct Source
{
    float* data = nullptr;
    int channels = 0, frames = 0, valid = 0;
    double rate = 48000.0;
};

// Semitones of each scale, in the order of SAT_P_SCALE.
struct Scale { int count; int steps[12]; };
const Scale kScales[13] = {
    { 7, { 0, 2, 4, 5, 7, 9, 11 } }, { 7, { 0, 2, 3, 5, 7, 8, 10 } },
    { 12, { 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11 } }, { 7, { 0, 2, 3, 5, 7, 9, 10 } },
    { 7, { 0, 1, 3, 5, 7, 8, 10 } }, { 7, { 0, 2, 4, 6, 7, 9, 11 } }, { 7, { 0, 2, 4, 5, 7, 9, 10 } },
    { 7, { 0, 1, 3, 5, 6, 8, 10 } }, { 7, { 0, 2, 3, 5, 7, 8, 11 } }, { 7, { 0, 2, 3, 5, 7, 9, 11 } },
    { 5, { 0, 2, 4, 7, 9 } }, { 5, { 0, 3, 5, 7, 10 } }, { 6, { 0, 3, 5, 6, 7, 10 } },
};
// Chords are built on seven notes: the small scales borrow their major or minor.
const int kChordScale[13] = { 0, 1, 0, 3, 4, 5, 6, 7, 8, 9, 0, 1, 1 };

struct Preset { const char* name; SynthParams p; };
const Preset kPresets[SAT_INST_PRESETS] = {
    //                  w1 w2  semi cents mix  cutoff reso env key   amp a d s r                 filter a d s r            glide mono
    { "Round bass",   { 1, 2, -12.0f, 4.0f, 0.45f,  260, 0.15f, 2.2f, 0.4f, 0.004f, 0.35f, 0.75f, 0.09f, 0.002f, 0.18f, 0.15f, 0.12f, 0.025f, true } },
    { "Sub bass",     { 0, 3, 0.0f, 0.0f, 0.25f,    700, 0.0f,  0.0f, 0.3f, 0.006f, 0.5f,  0.9f,  0.08f, 0.01f,  0.2f,  0.5f,  0.1f,  0.0f,   true } },
    { "Pluck bass",   { 2, 1, 0.0f, 9.0f, 0.5f,     180, 0.35f, 4.0f, 0.5f, 0.002f, 0.16f, 0.25f, 0.08f, 0.001f, 0.09f, 0.0f,  0.08f, 0.0f,   true } },
    { "Soft keys",    { 3, 0, 12.0f, 3.0f, 0.3f,   1800, 0.05f, 1.2f, 0.5f, 0.008f, 0.9f,  0.45f, 0.35f, 0.004f, 0.6f,  0.25f, 0.3f,  0.0f,   false } },
    { "Bright keys",  { 1, 2, 12.0f, 7.0f, 0.35f,  1400, 0.2f,  2.5f, 0.6f, 0.003f, 0.6f,  0.4f,  0.25f, 0.002f, 0.35f, 0.2f,  0.25f, 0.0f,   false } },
    { "Warm pad",     { 1, 1, 0.0f, 14.0f, 0.5f,    700, 0.1f,  1.5f, 0.3f, 0.35f,  1.2f,  0.8f,  0.9f,  0.6f,   1.5f,  0.5f,  0.8f,  0.0f,   false } },
    { "Lead",         { 1, 2, 0.0f, 11.0f, 0.5f,   2200, 0.3f,  1.8f, 0.6f, 0.01f,  0.4f,  0.8f,  0.2f,  0.01f,  0.3f,  0.4f,  0.2f,  0.06f,  true } },
};

} // namespace

struct sat_inst
{
    int type = SAT_INST_PADBANK;
    double sr = 48000.0;
    bool prepared = false;

    // settings
    float levelGain = 0.5f, levelNow = 0.5f, levelStep = 0.002f;
    bool limiterOn = true, sequence = true, lock = false;
    float swing = 0.0f, tuning = 440.0f;
    std::uint32_t seed = 1;
    int key = 0, scale = 0, chord = 0, pitchedPad = -1;
    SynthParams synth;

    TempoMap map, staged;
    bool staging = false;

    Pattern patterns[SAT_INST_PATTERNS];
    int chain[SAT_INST_CHAIN] = {};
    int chainLength = 1;

    Note notes[SAT_INST_NOTES];
    int noteCount = 0;
    double notesLoop = 0.0;

    LiveEvent live[SAT_INST_LIVE];
    int liveCount = 0;

    Pad pads[SAT_INST_PADS];
    Source sources[SAT_INST_SOURCES];
    float* kitSound[SAT_INST_KITS][SAT_INST_PADS] = {};
    int kitFrames[SAT_INST_KITS][SAT_INST_PADS] = {};
    int kit = 0;

    PadVoice padVoices[SAT_INST_PAD_VOICES * 2];
    SynthVoice synthVoices[SAT_INST_SYNTH_VOICES * 2];
    float lastNote = -1.0f;
    Held held[kHeld];
    int heldCount = 0;
    long long nextStep = 0;       // the first step not yet played, while stepsSynced
    bool stepsSynced = false;
    std::uint64_t order = 0;
    Limiter limiter;
    Event events[kEvents];
    Event shortOffs[kEvents];
    int eventCount = 0;

    // transport
    double expected = -1.0;      // the position the next block should start at
    bool wasPlaying = false;
    std::uint32_t pass = 0;      // goes up on every jump back, so probabilities vary by pass

    int step = -1, patternNow = 0;
    double hits = 0, stolen = 0, refused = 0, late = 0, dropped = 0;
    float reduction = 1.0f, peak = 0.0f;

    ~sat_inst()
    {
        for (auto& k : kitSound) for (float* s : k) delete[] s;
        for (auto& s : sources) delete[] s.data;
    }

    // ------------------------------------------------------------------ set-up

    bool prepare (double rate)
    {
        sr = rate >= 8000.0 && rate <= 192000.0 ? rate : 48000.0;
        map.sr = sr;
        map.finish();
        limiter.prepare ((float) sr);
        levelStep = 1.0f / (float) (0.005 * sr);
        if (type == SAT_INST_PADBANK)
        {
            for (int k = 0; k < SAT_INST_KITS; ++k)
                for (int p = 0; p < SAT_INST_PADS; ++p)
                {
                    delete[] kitSound[k][p];
                    const int frames = soundFrames (kitDef (k).pads[p], sr);
                    kitSound[k][p] = new (std::nothrow) float[(size_t) frames];
                    if (kitSound[k][p] == nullptr) return false;
                    kitFrames[k][p] = frames;
                    renderSound (kitDef (k), p, sr, kitSound[k][p], frames);
                }
            loadKit (kit);
        }
        else
        {
            sequence = false;
            synth = kPresets[0].p;
        }
        prepared = true;
        reset();
        return true;
    }

    void loadKit (int index) noexcept
    {
        kit = std::clamp (index, 0, SAT_INST_KITS - 1);
        for (int p = 0; p < SAT_INST_PADS; ++p) setSound (p, kit, p);
    }

    // One pad takes one kit sound, with that sound's pan, choke group and natural length.
    void setSound (int index, int k, int sound) noexcept
    {
        const PadSound& def = kitDef (k).pads[sound];
        Pad& pad = pads[index];
        pad = Pad();
        pad.left = pad.right = kitSound[k][sound];
        pad.frames = kitFrames[k][sound];
        pad.pan = def.pan;
        pad.choke = def.choke;
        pad.times = padTimes (def);
    }

    void reset() noexcept
    {
        for (auto& v : padVoices) v = PadVoice();
        for (auto& v : synthVoices) v = SynthVoice();
        limiter.reset();
        liveCount = 0;
        heldCount = 0;
        stepsSynced = false;
        lastNote = -1.0f;
        order = 0;
        expected = -1.0;
        wasPlaying = false;
        pass = 0;
        step = -1;
        patternNow = chain[0];
        hits = stolen = refused = late = dropped = 0;
        reduction = 1.0f;
        peak = 0.0f;
        levelNow = levelGain;
    }

    // ------------------------------------------------------------------ voices

    int fadeSamples (double seconds) const noexcept { return std::max (8, (int) (seconds * sr)); }

    void fadeOut (VoiceTag& tag, int samples) noexcept
    {
        if (tag.fadeLen == 0) tag.fadeLeft = tag.fadeLen = samples;
    }

    // A free voice, after making sure no more than `limit` are sounding: the one given up is a
    // released one if there is one (the quietest), else the oldest, and it fades over 3 ms.
    template <typename Voice>
    Voice* claim (Voice* voices, int limit) noexcept
    {
        int sounding = 0;
        Voice* victim = nullptr;
        Voice* free = nullptr;
        for (int i = 0; i < limit * 2; ++i)
        {
            Voice& v = voices[i];
            if (! v.tag.on) { if (free == nullptr) free = &v; continue; }
            if (v.tag.fadeLen > 0) continue;
            ++sounding;
            if (victim == nullptr || (v.tag.released && ! victim->tag.released)
                || (v.tag.released == victim->tag.released
                    && (v.tag.released ? v.level() < victim->level() : v.tag.order < victim->tag.order)))
                victim = &v;
        }
        if (free == nullptr) { ++refused; return nullptr; }   // never cut a voice dead: that clicks
        if (sounding >= limit && victim != nullptr) { fadeOut (victim->tag, fadeSamples (0.003)); ++stolen; }
        return free;
    }

    void startPad (int index, float velocity, From from, int note, double offBeat, float semitones, bool held) noexcept
    {
        if (index < 0 || index >= SAT_INST_PADS) return;
        const Pad& pad = pads[index];
        const float* left = pad.left;
        const float* right = pad.right;
        double first = 0, end = pad.frames, ratio = 1.0;
        if (pad.source >= 0)
        {
            const Source& s = sources[pad.source];
            if (s.data == nullptr) return;
            left = s.data;
            right = s.channels > 1 ? s.data + s.frames : s.data;
            first = std::clamp (pad.first, 0.0, (double) s.valid);
            end = pad.end > 0 ? std::min (pad.end, (double) s.valid) : (double) s.valid;
            ratio = s.rate / sr;
        }
        if (left == nullptr || end - first < 1.0) return;

        if (pad.choke > 0)
            for (auto& v : padVoices)
                if (v.tag.on && v.choke == pad.choke && v.pad != index) fadeOut (v.tag, fadeSamples (0.005));

        PadVoice* v = claim (padVoices, SAT_INST_PAD_VOICES);
        if (v == nullptr) return;
        *v = PadVoice();
        v->tag.on = true;
        v->tag.from = from;
        v->tag.note = note;
        v->tag.offBeat = offBeat;
        v->tag.order = ++order;
        v->left = left;
        v->right = right;
        v->pad = index;
        v->choke = pad.choke;
        v->held = held || pad.held;
        v->pos = v->start = std::floor (first);
        v->end = std::floor (end);
        v->inc = ratio * (double) exp2f_ ((pad.pitch + semitones) * (1.0f / 12.0f));
        const float g = dbToGain (pad.levelDb) * clampf (velocity, 0.0f, 1.0f);
        v->gainL = g * (pad.pan > 0 ? 1.0f - pad.pan : 1.0f);
        v->gainR = g * (pad.pan < 0 ? 1.0f + pad.pan : 1.0f);
        // A slice that starts inside audio gets 1 ms in, so it cannot click.
        const float attack = std::max (pad.attack, pad.source >= 0 && first > 0 ? 0.001f : 0.0f);
        if (attack > 0) { v->attackStep = 1.0f / (float) (attack * sr); v->attack = 0.0f; }
        v->endFade = (float) fadeSamples (0.003);
        v->releaseCoeff = decayCoeff (std::max (pad.release, 0.002f), (float) sr);
        v->envCoeff = envFor (pad);
    }

    // The extra decay that shortens a sound to what the pad's control asks for.
    float envFor (const Pad& pad) const noexcept
    {
        float tau = 0;
        if (pad.source >= 0)
        {
            if (pad.decay >= 0.999f) return 1.0f;
            tau = 0.005f * exp2f_ (pad.decay * 8.644f);           // 5 ms .. 2 s
        }
        else
        {
            const float natural = pad.times.natural, longest = pad.times.longest;
            const float d = pad.decay;
            const float want = d <= 0.5f ? natural * exp2f_ ((d - 0.5f) * 3.17f)          // down to a third
                                         : natural * exp2f_ ((d - 0.5f) * 2.0f * std::log2 (longest / natural));
            const float rate = 1.0f / want - 1.0f / longest;
            if (rate <= 0.01f) return 1.0f;
            tau = 1.0f / rate;
        }
        return decayCoeff (tau, (float) sr);
    }

    void startSynth (int midi, float velocity, From from, int note, double offBeat) noexcept
    {
        const float target = (float) midi;
        const float fromNote = synth.glide > 0 && lastNote >= 0 ? lastNote : target;
        SynthVoice* v = nullptr;
        if (oneNote())
        {
            if (heldCount == kHeld) { std::copy (held + 1, held + kHeld, held); --heldCount; }
            held[heldCount++] = { note, midi, from, offBeat };
        }
        if (oneNote())
            for (auto& s : synthVoices)
                if (s.tag.on && s.tag.fadeLen == 0 && ! s.tag.released) { v = &s; break; }
        if (v != nullptr) v->retune (target, velocity);          // legato
        else
        {
            if (oneNote())
                for (auto& s : synthVoices) if (s.tag.on) fadeOut (s.tag, fadeSamples (0.005));
            v = claim (synthVoices, SAT_INST_SYNTH_VOICES);
            if (v == nullptr) return;
            v->tag = VoiceTag();
            v->start (fromNote, target, velocity);
            v->tag.on = true;
        }
        v->tag.released = false;
        v->tag.from = from;
        v->tag.note = note;
        v->tag.offBeat = offBeat;
        v->tag.order = ++order;
        v->setTimes (synth, (float) sr);
        lastNote = target;
    }

    // ------------------------------------------------------------------ notes

    // The nearest note of the key (the lower one when two are as near).
    int lockToScale (int note) const noexcept
    {
        const Scale& s = kScales[scale];
        for (int d = 0; d < 7; ++d)
            for (int sign : { -1, 1 })
            {
                const int candidate = note + sign * d;
                const int pc = ((candidate - key) % 12 + 12) % 12;
                for (int i = 0; i < s.count; ++i) if (s.steps[i] == pc) return candidate;
            }
        return note;
    }

    // The notes one asked-for note becomes: scale lock, then the chord.
    int spell (int note, int out[4]) const noexcept
    {
        int root = lock ? lockToScale (note) : note;
        if (chord == 3) { out[0] = root; out[1] = root + 7; return 2; }
        if (chord != 1 && chord != 2) { out[0] = root; return 1; }
        const Scale& s = kScales[kChordScale[scale]];
        const int rel = root - key;
        const int octave = (int) std::floor ((double) rel / 12.0);
        const int pc = rel - octave * 12;
        int degree = 0;
        for (int i = 0; i < s.count; ++i) if (s.steps[i] <= pc) degree = i;
        const int off = pc - s.steps[degree];       // a note outside the key keeps its distance
        const int size = chord == 2 ? 4 : 3;
        for (int i = 0; i < size; ++i)
        {
            const int d = degree + 2 * i;
            out[i] = key + 12 * (octave + d / s.count) + s.steps[d % s.count] + off;
        }
        return size;
    }

    void noteOn (int note, float velocity, From from, double offBeat) noexcept
    {
        if (velocity <= 0.0f) return;
        ++hits;
        if (type == SAT_INST_PADBANK)
        {
            if (from == From::step || pitchedPad < 0)
                startPad (from == From::step ? note : note - SAT_INST_PAD_NOTE, velocity, from, note, offBeat, 0.0f, false);
            else
            {
                int out[4];
                const int n = spell (note, out);
                for (int i = 0; i < n; ++i)
                    startPad (pitchedPad, velocity, from, note, offBeat, (float) (out[i] - 60), true);
            }
            return;
        }
        int out[4];
        const int n = spell (note, out);
        for (int i = 0; i < n; ++i)
            startSynth (std::clamp (out[i], 0, 127), velocity, from, note, offBeat);
    }

    void release (VoiceTag& tag, SynthVoice* s) noexcept
    {
        if (s != nullptr) s->release();
        else tag.released = true;
    }

    bool oneNote() const noexcept { return synth.mono && chord == 0; }

    template <typename Match> void forgetHeld (Match match) noexcept
    {
        heldCount = (int) (std::remove_if (held, held + heldCount, match) - held);
    }

    // A voice whose note was let go: back to the newest note still held, else its release.
    void letGo (SynthVoice& v) noexcept
    {
        if (! oneNote() || heldCount == 0 || v.tag.fadeLen > 0) { release (v.tag, &v); return; }
        const Held& h = held[heldCount - 1];
        v.slideTo ((float) h.midi);
        v.tag.from = h.from;
        v.tag.note = h.note;
        v.tag.offBeat = h.offBeat;
        lastNote = (float) h.midi;
    }

    // Sequenced offs name their end beat too, so an overlapping note of the same pitch lives on.
    void noteOff (int note, From from, double offBeat) noexcept
    {
        auto match = [&] (const VoiceTag& t)
        {
            return t.on && ! t.released && t.from == from && t.note == note && (from == From::live || t.offBeat == offBeat);
        };
        for (auto& v : padVoices) if (v.held && match (v.tag)) release (v.tag, nullptr);
        forgetHeld ([&] (const Held& h) { return h.from == from && h.note == note && (from == From::live || h.offBeat == offBeat); });
        for (auto& v : synthVoices) if (match (v.tag)) letGo (v);
    }

    void releaseSequenced() noexcept
    {
        for (auto& v : padVoices) if (v.tag.on && v.tag.from != From::live && v.held) release (v.tag, nullptr);
        forgetHeld ([] (const Held& h) { return h.from != From::live; });
        for (auto& v : synthVoices) if (v.tag.on && ! v.tag.released && v.tag.from != From::live) letGo (v);
    }

    void allOff() noexcept
    {
        for (auto& v : padVoices) if (v.tag.on) fadeOut (v.tag, fadeSamples (0.005));
        for (auto& v : synthVoices) if (v.tag.on) release (v.tag, &v);
        liveCount = 0;
        heldCount = 0;
    }

    // ------------------------------------------------------------------ events of one chunk

    void push (const Event& e) noexcept
    {
        if (eventCount >= kEvents) { ++dropped; return; }
        // Kept sorted by sample, offs first, then in the order given.
        int i = eventCount++;
        while (i > 0 && (events[i - 1].at > e.at || (events[i - 1].at == e.at && events[i - 1].order > e.order)))
        {
            events[i] = events[i - 1];
            --i;
        }
        events[i] = e;
    }

    int chainSteps() const noexcept
    {
        int total = 0;
        for (int i = 0; i < chainLength; ++i) total += patterns[chain[i]].steps;
        return total;
    }

    // Each step plays once. Swing can be changed while it runs: a step it pulls back past the
    // play position sounds at once, and one already played is not played again.
    void gatherSteps (double position, int n) noexcept
    {
        const int total = chainSteps();
        if (total <= 0) { stepsSynced = false; return; }
        const double swingBeats = (double) swing * kStepBeats * 0.5;
        const auto placed = [&] (long long k)
        {
            return map.place ((double) k * kStepBeats + ((k & 1) ? swingBeats : 0.0));
        };
        if (! stepsSynced)
        {
            nextStep = std::max (0LL, (long long) std::floor (map.toBeat (position) / kStepBeats) - 2);
            while (placed (nextStep) < position) ++nextStep;
            stepsSynced = true;
        }
        for (;; ++nextStep)
        {
            const long long k = nextStep;
            const double at = placed (k);
            if (at >= position + n) break;
            int rest = (int) (k % total), place = 0;
            while (rest >= patterns[chain[place]].steps) rest -= patterns[chain[place++]].steps;
            const Pattern& p = patterns[chain[place]];
            step = rest;
            patternNow = chain[place];
            for (int pad = 0; pad < SAT_INST_PADS; ++pad)
            {
                const float velocity = p.velocity[pad][rest];
                if (velocity <= 0.0f) continue;
                const float chance = p.probability[pad][rest];
                if (chance < 1.0f && hashUnit (seed + pass * 7919u, (std::uint32_t) k, (std::uint32_t) pad) >= chance) continue;
                push ({ (int) std::max (0.0, at - position), 1, true, From::step,
                        type == SAT_INST_PADBANK ? pad : SAT_INST_PAD_NOTE + pad, velocity,
                        (double) (k + 1) * kStepBeats });
            }
        }
    }

    void gatherNotes (double position, int n) noexcept
    {
        if (noteCount == 0) return;
        const double low = map.toBeat (position - 1.0), high = map.toBeat (position + n + 1.0);
        long long firstPass = 0, lastPass = 0;
        if (notesLoop > 0)
        {
            firstPass = std::max (0LL, (long long) std::floor (low / notesLoop));
            lastPass = (long long) std::floor (high / notesLoop);
        }
        for (long long m = firstPass; m <= lastPass; ++m)
        {
            const double base = (double) m * notesLoop;
            const Note* from = std::lower_bound (notes, notes + noteCount, low - base,
                                                 [] (const Note& a, double b) { return a.beat < b; });
            for (const Note* note = from; note < notes + noteCount && note->beat + base <= high; ++note)
            {
                if (notesLoop > 0 && note->beat >= notesLoop) break;
                const double beat = note->beat + base;
                const double at = map.place (beat);
                if (at < position || at >= position + n) continue;
                if (note->probability < 1.0f
                    && hashUnit (seed + pass * 7919u, (std::uint32_t) (note - notes) + (std::uint32_t) m * 4096u,
                                 (std::uint32_t) note->note) >= note->probability)
                    continue;
                push ({ (int) (at - position), 1, true, From::clip, note->note, note->velocity, beat + note->length });
            }
        }
    }

    void gatherOffs (double position, int n) noexcept
    {
        auto one = [&] (const VoiceTag& tag)
        {
            if (! tag.on || tag.released || tag.offBeat < 0) return;
            const double at = map.place (tag.offBeat);
            if (at >= position + n) return;
            push ({ (int) std::max (0.0, at - position), 0, false, tag.from, tag.note, 0.0f, tag.offBeat });
        };
        for (const auto& v : padVoices) if (v.held) one (v.tag);
        for (const auto& v : synthVoices) one (v.tag);
        // Notes held under the sounding one end on time too.
        for (int i = 0; i < heldCount; ++i)
        {
            const Held& h = held[i];
            if (h.offBeat < 0) continue;
            const double at = map.place (h.offBeat);
            if (at < position + n) push ({ (int) std::max (0.0, at - position), 0, false, h.from, h.note, 0.0f, h.offBeat });
        }
    }

    // Note offs of notes that both start and end inside this chunk.
    void gatherShortOffs (double position, int n) noexcept
    {
        int count = 0;
        for (int i = 0; i < eventCount; ++i)
        {
            const Event& e = events[i];
            if (! e.on || e.offBeat < 0) continue;
            const double at = map.place (e.offBeat);
            if (at >= position + n) continue;
            const int when = (int) std::max ((double) e.at + 1, at - position);
            if (when < n) shortOffs[count++] = { when, 0, false, e.from, e.note, 0.0f, e.offBeat };
        }
        for (int i = 0; i < count; ++i) push (shortOffs[i]);
    }

    void gatherLive (double position, int n, bool playing) noexcept
    {
        int kept = 0;
        for (int i = 0; i < liveCount; ++i)
        {
            const LiveEvent e = live[i];
            double at = position;
            if (playing && e.beat >= 0)
            {
                at = map.place (e.beat);
                if (at >= position + n) { live[kept++] = e; continue; }
                if (at < position) { ++late; at = position; }
            }
            // Order 1 for both: a tap (on then off) keeps its order when both fall on one sample.
            push ({ (int) (at - position), 1, e.on, From::live, e.note, e.velocity, -1.0 });
        }
        liveCount = kept;
    }

    // ------------------------------------------------------------------ rendering

    void renderVoices (float* l, float* r, int n) noexcept
    {
        if (n <= 0) return;
        if (type == SAT_INST_PADBANK)
        {
            for (auto& v : padVoices) if (v.tag.on) v.render (l, r, n);
            return;
        }
        float mono[kChunk] = {};
        for (auto& v : synthVoices) if (v.tag.on) v.render (mono, n, synth, (float) sr, tuning);
        for (int i = 0; i < n; ++i) { l[i] += mono[i]; r[i] += mono[i]; }
    }

    void process (float* l, float* r, int frames, double position, bool playing) noexcept
    {
        reduction = 1.0f;
        peak = 0.0f;
        if (expected >= 0 && wasPlaying && (! playing || position != expected))
        {
            releaseSequenced();
            stepsSynced = false;
            if (playing && position < expected) ++pass;
        }
        if (! playing) { step = -1; stepsSynced = false; }
        wasPlaying = playing;

        for (int done = 0; done < frames; done += kChunk)
        {
            const int n = std::min (kChunk, frames - done);
            const double at = playing ? position + done : position;
            eventCount = 0;
            if (playing)
            {
                gatherOffs (at, n);
                if (sequence) gatherSteps (at, n);
                else stepsSynced = false;
                gatherNotes (at, n);
            }
            gatherLive (at, n, playing);
            if (playing) gatherShortOffs (at, n);

            float* left = l + done;
            float* right = r + done;
            std::fill_n (left, n, 0.0f);
            std::fill_n (right, n, 0.0f);
            int pos = 0;
            for (int i = 0; i < eventCount; ++i)
            {
                const Event& e = events[i];
                if (e.at > pos) { renderVoices (left + pos, right + pos, e.at - pos); pos = e.at; }
                if (e.on) noteOn (e.note, e.velocity, e.from, e.offBeat);
                else noteOff (e.note, e.from, e.offBeat);
            }
            renderVoices (left + pos, right + pos, n - pos);

            for (int i = 0; i < n; ++i)
            {
                // the level moves over 5 ms
                if (levelNow < levelGain) levelNow = std::min (levelGain, levelNow + levelStep);
                else if (levelNow > levelGain) levelNow = std::max (levelGain, levelNow - levelStep);
                left[i] *= levelNow;
                right[i] *= levelNow;
            }
            reduction = std::min (reduction, limiter.run (left, right, n, limiterOn));
            for (int i = 0; i < n; ++i)
                peak = std::max (peak, std::max (std::fabs (left[i]), std::fabs (right[i])));
        }
        expected = playing ? position + frames : position;
    }

    // ------------------------------------------------------------------ commands

    void setParam (int id, double value) noexcept
    {
        const float v = (float) value;
        const int i = (int) std::lround (std::clamp (value, -1.0e9, 1.0e9));
        switch (id)
        {
            case SAT_P_LEVEL_DB: levelGain = dbToGain (clampf (v, -60.0f, 12.0f)); if (expected < 0) levelNow = levelGain; break;
            case SAT_P_LIMITER: limiterOn = v >= 0.5f; break;
            case SAT_P_SWING: swing = clampf (v, 0.0f, 1.0f); break;
            case SAT_P_SEQUENCE: sequence = v >= 0.5f; break;
            case SAT_P_SEED: seed = (std::uint32_t) i; break;
            case SAT_P_KEY: key = ((i % 12) + 12) % 12; break;
            case SAT_P_SCALE: scale = std::clamp (i, 0, 12); break;
            case SAT_P_SCALE_LOCK: lock = v >= 0.5f; break;
            case SAT_P_CHORD: chord = std::clamp (i, 0, 3); heldCount = 0; break;
            case SAT_P_PITCHED_PAD: pitchedPad = std::clamp (i, -1, SAT_INST_PADS - 1); break;
            case SAT_P_TUNING_HZ: tuning = clampf (v, 400.0f, 480.0f); break;
            case SAT_P_WAVE1: synth.wave1 = std::clamp (i, 0, 3); break;
            case SAT_P_WAVE2: synth.wave2 = std::clamp (i, 0, 3); break;
            case SAT_P_OSC2_SEMIS: synth.semis2 = clampf (v, -24.0f, 24.0f); break;
            case SAT_P_OSC2_CENTS: synth.cents2 = clampf (v, -100.0f, 100.0f); break;
            case SAT_P_MIX: synth.mix = clampf (v, 0.0f, 1.0f); break;
            case SAT_P_CUTOFF_HZ: synth.cutoff = clampf (v, 20.0f, 20000.0f); break;
            case SAT_P_RESONANCE: synth.resonance = clampf (v, 0.0f, 1.0f); break;
            case SAT_P_ENV_AMOUNT: synth.envAmount = clampf (v, -8.0f, 8.0f); break;
            case SAT_P_KEYTRACK: synth.keytrack = clampf (v, 0.0f, 1.0f); break;
            case SAT_P_AMP_A: synth.ampA = clampf (v, 0.0f, 10.0f); break;
            case SAT_P_AMP_D: synth.ampD = clampf (v, 0.001f, 20.0f); break;
            case SAT_P_AMP_S: synth.ampS = clampf (v, 0.0f, 1.0f); break;
            case SAT_P_AMP_R: synth.ampR = clampf (v, 0.0f, 20.0f); break;
            case SAT_P_FIL_A: synth.filA = clampf (v, 0.0f, 10.0f); break;
            case SAT_P_FIL_D: synth.filD = clampf (v, 0.001f, 20.0f); break;
            case SAT_P_FIL_S: synth.filS = clampf (v, 0.0f, 1.0f); break;
            case SAT_P_FIL_R: synth.filR = clampf (v, 0.0f, 20.0f); break;
            case SAT_P_GLIDE_S: synth.glide = clampf (v, 0.0f, 5.0f); break;
            case SAT_P_MONO: synth.mono = v >= 0.5f; heldCount = 0; break;
            default: break;
        }
        if (id >= SAT_P_AMP_A && id <= SAT_P_FIL_R)
            for (auto& s : synthVoices) if (s.tag.on) s.setTimes (synth, (float) sr);
    }

    void setPadParam (int index, int id, double value) noexcept
    {
        if (index < 0 || index >= SAT_INST_PADS) return;
        Pad& p = pads[index];
        const float v = (float) value;
        switch (id)
        {
            case SAT_PAD_LEVEL_DB: p.levelDb = clampf (v, -60.0f, 12.0f); break;
            case SAT_PAD_PAN: p.pan = clampf (v, -1.0f, 1.0f); break;
            case SAT_PAD_PITCH: p.pitch = clampf (v, -48.0f, 48.0f); break;
            case SAT_PAD_DECAY: p.decay = clampf (v, 0.0f, 1.0f); break;
            case SAT_PAD_CHOKE: p.choke = std::clamp ((int) std::lround (value), 0, 8); break;
            case SAT_PAD_ATTACK_S: p.attack = clampf (v, 0.0f, 5.0f); break;
            case SAT_PAD_RELEASE_S: p.release = clampf (v, 0.0f, 10.0f); break;
            case SAT_PAD_HELD: p.held = v >= 0.5f; break;
            default: break;
        }
    }

    void setStyle (int index, int style) noexcept
    {
        Pattern& p = patterns[index];
        p = Pattern();
        const auto& from = sattari::rhythm::pattern (style);
        for (int lane = 0; lane < sattari::rhythm::kNumLanes; ++lane)
            for (int s = 0; s < sattari::rhythm::kSteps; ++s)
            {
                if (! sattari::rhythm::baseHit (from, lane, s)) continue;
                // The suite's bank is on or off; accents here are ours.
                float velocity = lane == 0 ? 0.95f : lane == 1 ? 0.85f : lane == 2 ? (s % 4 == 0 ? 0.75f : 0.55f) : 0.7f;
                p.velocity[lane][s] = velocity;       // lanes are pads 0..3: Kick, Snare, Hat, Open hat
                p.probability[lane][s] = 1.0f;
            }
    }

    void addNote (int note, double beat, double length, float velocity, float chance) noexcept
    {
        if (noteCount >= SAT_INST_NOTES) { ++dropped; return; }
        Note* end = notes + noteCount;
        Note* at = std::upper_bound (notes, end, beat, [] (double b, const Note& a) { return b < a.beat; });
        std::copy_backward (at, end, end + 1);
        *at = { beat, length, velocity, chance, note };
        ++noteCount;
    }

    void command (int cmd, int a, int b, double x, double y, double z) noexcept
    {
        if (! std::isfinite (x) || ! std::isfinite (y) || ! std::isfinite (z)) return;
        const bool patternOk = a >= 0 && a < SAT_INST_PATTERNS;
        switch (cmd)
        {
            case SAT_I_PARAM: setParam (a, x); break;
            case SAT_I_PAD_PARAM: setPadParam (a, b, x); break;
            case SAT_I_KIT:
                if (type == SAT_INST_PADBANK && prepared && a >= 0 && a < SAT_INST_KITS) loadKit (a);
                break;
            case SAT_I_PAD_SOUND:
                if (type == SAT_INST_PADBANK && prepared && a >= 0 && a < SAT_INST_PADS && b >= 0 && b < SAT_INST_KITS * SAT_INST_PADS)
                    setSound (a, b / SAT_INST_PADS, b % SAT_INST_PADS);
                break;
            case SAT_I_PAD_SAMPLE:
                if (a >= 0 && a < SAT_INST_PADS && b >= 0 && b < SAT_INST_SOURCES && x >= 0 && y >= 0)
                {
                    Pad& p = pads[a];
                    p.source = b;
                    p.first = x;
                    p.end = y;
                    p.decay = 1.0f;
                    p.pan = 0.0f;
                    p.choke = 0;
                }
                break;
            case SAT_I_PRESET:
                if (a >= 0 && a < SAT_INST_PRESETS)
                {
                    synth = kPresets[a].p;
                    heldCount = 0;
                    for (auto& s : synthVoices) if (s.tag.on) s.setTimes (synth, (float) sr);
                }
                break;
            case SAT_I_STEP:
                if (patternOk && b >= 0 && b < SAT_INST_PADS * SAT_INST_STEPS)
                {
                    patterns[a].velocity[b / SAT_INST_STEPS][b % SAT_INST_STEPS] = clampf ((float) x, 0.0f, 1.0f);
                    patterns[a].probability[b / SAT_INST_STEPS][b % SAT_INST_STEPS] = clampf ((float) y, 0.0f, 1.0f);
                }
                break;
            case SAT_I_PATTERN_STEPS:
                if (patternOk) patterns[a].steps = std::clamp ((int) std::lround (x), 1, SAT_INST_STEPS);
                break;
            case SAT_I_PATTERN_CLEAR:
                for (int i = 0; i < SAT_INST_PATTERNS; ++i)
                    if (a == -1 || a == i)
                    {
                        const int steps = patterns[i].steps;
                        patterns[i] = Pattern();
                        patterns[i].steps = steps;
                    }
                break;
            case SAT_I_CHAIN:
                if (a >= 0 && a < SAT_INST_CHAIN && b >= 0 && b < SAT_INST_PATTERNS) chain[a] = b;
                chainLength = std::clamp ((int) std::lround (x), 1, SAT_INST_CHAIN);
                break;
            case SAT_I_STYLE:
                if (patternOk) setStyle (a, b);
                break;
            case SAT_I_NOTES_CLEAR:
                noteCount = 0;
                releaseSequenced();
                break;
            case SAT_I_NOTE:
                if (a >= 0 && a < 128 && x >= 0 && y > 0 && z > 0)
                    addNote (a, x, y, clampf ((float) z, 0.0f, 1.0f), b > 0 ? std::min (1.0f, (float) b / 1000.0f) : 1.0f);
                break;
            case SAT_I_NOTES_LOOP: notesLoop = x > 0.001 ? x : 0.0; break;
            case SAT_I_NOTE_ON:
            case SAT_I_NOTE_OFF:
                if (a < 0 || a > 127) break;
                if (liveCount >= SAT_INST_LIVE) { ++dropped; break; }
                live[liveCount++] = { x, a, clampf ((float) z, 0.0f, 1.0f), cmd == SAT_I_NOTE_ON };
                break;
            case SAT_I_ALL_OFF: allOff(); break;
            case SAT_I_TEMPO_BEGIN: staged.count = 0; staging = true; break;
            case SAT_I_TEMPO_POINT:
                if (staging && staged.count < SAT_INST_TEMPO_POINTS
                    && (staged.count == 0 || x > staged.beat[staged.count - 1]))
                {
                    staged.beat[staged.count] = staged.count == 0 ? 0.0 : x;
                    staged.bpm[staged.count] = std::clamp (y, 20.0, 400.0);
                    ++staged.count;
                }
                break;
            case SAT_I_TEMPO_END:
                if (staging)
                {
                    staging = false;
                    staged.sr = sr;
                    staged.finish();
                    map = staged;
                    expected = -1.0;          // the position is restated by the host; keep held notes
                    stepsSynced = false;
                }
                break;
            case SAT_I_SOURCE_VALID:
                if (a >= 0 && a < SAT_INST_SOURCES) sources[a].valid = std::clamp ((int) x, 0, sources[a].frames);
                break;
            default: break;
        }
    }

    float* sourceAlloc (int slot, int channels, int frames, double rate)
    {
        if (slot < 0 || slot >= SAT_INST_SOURCES || channels < 1 || channels > 2 || frames < 1) return nullptr;
        sourceFree (slot);
        Source& s = sources[slot];
        s.data = new (std::nothrow) float[(size_t) channels * (size_t) frames];
        if (s.data == nullptr) return nullptr;
        std::fill_n (s.data, (size_t) channels * (size_t) frames, 0.0f);
        s.channels = channels;
        s.frames = frames;
        s.valid = 0;
        s.rate = rate >= 4000.0 && rate <= 768000.0 ? rate : sr;
        return s.data;
    }

    void sourceFree (int slot) noexcept
    {
        if (slot < 0 || slot >= SAT_INST_SOURCES) return;
        Source& s = sources[slot];
        if (s.data == nullptr) return;
        for (auto& v : padVoices)
            if (v.left == s.data) v.tag.on = false;   // its memory is going away
        delete[] s.data;
        s = Source();
    }
};

extern "C" {

int sat_inst_abi_version (void) { return 1; }

sat_inst* sat_inst_create (int type)
{
    sat_inst* i = new (std::nothrow) sat_inst();
    if (i != nullptr) i->type = type == SAT_INST_SYNTH ? SAT_INST_SYNTH : SAT_INST_PADBANK;
    return i;
}

int sat_inst_prepare (sat_inst* i, double sampleRate, int /*maxBlock*/)
{
    return i != nullptr && i->prepare (sampleRate) ? 1 : 0;
}

void sat_inst_command (sat_inst* i, int cmd, int a, int b, double x, double y, double z)
{
    if (i != nullptr) i->command (cmd, a, b, x, y, z);
}

void sat_inst_process (sat_inst* i, float* left, float* right, int frames, double position, int playing)
{
    if (left == nullptr || right == nullptr || frames <= 0) return;
    if (i == nullptr || ! i->prepared)
    {
        std::fill_n (left, frames, 0.0f);
        std::fill_n (right, frames, 0.0f);
        return;
    }
    i->process (left, right, frames, position, playing != 0);
}

int sat_inst_latency (const sat_inst* i) { return i != nullptr ? i->limiter.look : 0; }

double sat_inst_get (const sat_inst* i, int reading)
{
    if (i == nullptr) return 0.0;
    switch (reading)
    {
        case SAT_R_STEP: return i->step;
        case SAT_R_PATTERN: return i->patternNow;
        case SAT_R_HITS: return i->hits;
        case SAT_R_VOICES:
        {
            int n = 0;
            for (const auto& v : i->padVoices) n += v.tag.on ? 1 : 0;
            for (const auto& v : i->synthVoices) n += v.tag.on ? 1 : 0;
            return n;
        }
        case SAT_R_STOLEN: return i->stolen;
        case SAT_R_REFUSED: return i->refused;
        case SAT_R_LATE: return i->late;
        case SAT_R_REDUCTION: return i->reduction;
        case SAT_R_PEAK: return i->peak;
        case SAT_R_DROPPED_EVENTS: return i->dropped;
        default: return 0.0;
    }
}

void sat_inst_reset (sat_inst* i) { if (i != nullptr) i->reset(); }
void sat_inst_destroy (sat_inst* i) { delete i; }

float* sat_inst_source_alloc (sat_inst* i, int slot, int channels, int frames, double sourceRate)
{
    return i != nullptr ? i->sourceAlloc (slot, channels, frames, sourceRate) : nullptr;
}
void sat_inst_source_free (sat_inst* i, int slot) { if (i != nullptr) i->sourceFree (slot); }

const float* sat_inst_kit_sound (const sat_inst* i, int kit, int pad, int* frames)
{
    if (i == nullptr || kit < 0 || kit >= SAT_INST_KITS || pad < 0 || pad >= SAT_INST_PADS) return nullptr;
    if (frames != nullptr) *frames = i->kitFrames[kit][pad];
    return i->kitSound[kit][pad];
}

float* sat_inst_buffer_create (int frames)
{
    return frames > 0 ? new (std::nothrow) float[(size_t) frames]() : nullptr;
}
void sat_inst_buffer_destroy (float* b) { delete[] b; }

}
