#pragma once
// Shared types for the premier tuning engine. Every phase builds against this file.
// Change it only through the coordinating session. Pure C++17, no JUCE.
// Pitch is fractional MIDI everywhere (69.0 = A at the reference pitch). Never round it to a semitone.
#include <cstdint>
#include <limits>

namespace sattari::premier
{
constexpr double kNone = std::numeric_limits<double>::quiet_NaN();

/// One reading of the singer, every hop (at most 256 samples at 48 kHz).
struct PitchFrame
{
    int64_t sample = 0;       // centre of the reading, in input samples
    double  midi = kNone;     // kNone while unvoiced
    float   confidence = 0;   // 0..1
    float   voicing = 0;      // 0 = consonant or breath, 1 = clear sung tone; soft in between
    float   level = 0;        // RMS
};

/// A pitch the style allows, near a sung pitch.
struct Target
{
    double midi = kNone;
    double gapBelowCents = 100, gapAboveCents = 100;  // distance to the neighbouring targets
    double toleranceCents = 0;                        // leave errors smaller than this alone
    float  strength = 1;                              // firmness from the note's role
    int    unit = 0, degree = 0;
};

/// Implemented by the style model. Must be safe on the audio thread: no locks, no allocation.
struct TargetSource
{
    virtual ~TargetSource() = default;
    /// direction: -1 falling, +1 rising, 0 unknown.
    virtual Target nearest (double midi, int direction, int unit) const noexcept = 0;
};

enum class Reason : uint8_t { none, inTune, settledOffCentre, betweenTargets, ornament, slide, unsure, maybeWrongNote, userEdit };

/// What to do at one moment. correctionCents is what the sound engine applies.
struct Decision
{
    double correctionCents = 0;
    double centreMidi = kNone;
    Target target;
    float  confidence = 0;
    Reason reason = Reason::none;
    Target suggestion;        // set only with maybeWrongNote. Never applied by itself.
};

/// Implemented by each sound engine. The output is always the singer's own audio.
struct Shifter
{
    virtual ~Shifter() = default;
    virtual void prepare (double sampleRate, int maxBlock, int channels) = 0;   // may allocate
    virtual void reset() noexcept = 0;
    virtual int  latencySamples() const noexcept = 0;                           // fixed after prepare
    /// ratio, voicing and period have one value per sample. period is in samples, 0 if unknown.
    /// ratio 1 throughout from reset must give the exact delayed input. In-place use is allowed.
    // ratio, voicing and period describe the INPUT sample in[i]; the shifter delays them with the audio.
    virtual void process (const float* const* in, float* const* out, int numSamples,
                          const double* ratio, const float* voicing, const double* period) noexcept = 0;
};
}
