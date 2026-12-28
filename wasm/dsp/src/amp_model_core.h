// What amp_model.cpp offers the rack: a built amp model as an opaque thing. No third-party
// type and no rack type appears here, so both sides can include it. See amp_model.h.
#pragma once


namespace satamp
{
struct Loaded; // a built model; opaque here

struct ModelFacts
{
    double modelRate = -1.0;   // the sample rate the model was made at; -1 when the file does not say
    bool anyRate = false;      // the model adapts to the session's rate by itself
    int warmSamples = 0;       // how much sound it needs behind it
    int weights = 0;
    bool hasLoudness = false;
    double loudnessDb = 0.0;   // how loud its output is on typical playing, when the file says
    bool warmed = false;       // built with prewarm on
};

constexpr int kModelChunk = 32;

// A whole ".nam" file. Returns nullptr and a plain sentence in `message` when it cannot be played.
Loaded* modelLoad (const char* bytes, int length, double sampleRate, bool prewarm, char* message, int room);
// The same from the file's text without its top-level "weights", and those weights as numbers.
Loaded* modelBuild (const char* head, int headLength, const float* weights, int count, double sampleRate,
                    bool prewarm, char* message, int room);
void modelFree (Loaded*);
const ModelFacts& modelFacts (const Loaded*) noexcept;
// Audio thread. n <= kModelChunk. Returns false, with `out` silent, if the model failed.
bool modelRun (Loaded*, const float* in, float* out, int n) noexcept;

// A reset must leave nothing of what was played before, and the third-party code has no call
// that clears every kind of model. So a model can hold a spare: a second, untouched copy of
// itself, built off the audio thread. A model built with prewarm on has one from the start.
//
// modelTakeSpare: audio thread, no allocation. Puts the spare in place of the played copy;
//   false when there is no fresh spare.
// modelRefresh: any thread but the audio thread, one caller at a time. Builds a fresh spare
//   when the model has none (after modelTakeSpare, or for a model built without prewarm).
// modelClear: audio thread. The next best thing without a spare: the third-party reset, which
//   empties the buffers of the usual kind of model but not every kind's memory.
bool modelTakeSpare (Loaded*) noexcept;
bool modelHasSpare (const Loaded*) noexcept;
bool modelRefresh (Loaded*, char* message, int room);
bool modelClear (Loaded*) noexcept;
} // namespace satamp
