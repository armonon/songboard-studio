/*
 * Sattari effect rack: the C interface to the effect modules (chat A2).
 *
 * Same shape as sattari_dsp.h (create, prepare, set_param, process, latency, reset, destroy,
 * get), but stereo, and one set of functions for every effect type. `sattari_dsp.h` belongs
 * to the coordinator; the proposed change there is in docs/web-daw/status/A2-effects.md.
 *
 *   create        make an instance of one type (allocates; NULL for an unknown type)
 *   prepare       size everything for a sample rate (allocates; call before any process)
 *   set_param     change one control; the change is smoothed (never allocates)
 *   set_bypass    1 = the output is the input delayed by latency; crossfaded
 *   set_transport tempo and position of the next block, for the effects that follow the song
 *   process       stereo audio, any block length; in and out may be the same buffers
 *   latency       delay in samples, fixed between set_param calls
 *   reset         forget all history, keep the settings
 *
 * Threading: everything except create, prepare, destroy and catalog_json is for the audio
 * thread and never allocates or locks.
 *
 * Parameter ids are the index of the parameter in that type's list in the catalogue.
 */
#ifndef SATTARI_FX_API_H
#define SATTARI_FX_API_H

#ifdef __cplusplus
extern "C" {
#endif

enum sat_rack_type
{
    SAT_RACK_EQ = 1,
    SAT_RACK_COMPRESSOR = 2,
    SAT_RACK_GATE = 3,
    SAT_RACK_DEESSER = 4,
    SAT_RACK_ECHO = 5,
    SAT_RACK_REVERB = 6,
    SAT_RACK_SATURATION = 7,
    SAT_RACK_WIDTH = 8,
    SAT_RACK_TRANSIENT = 9,
    SAT_RACK_LIMITER = 10,
    SAT_RACK_LOUDNESS = 11,  /* passes audio through and measures it */
    SAT_RACK_CHORUS = 12,
    SAT_RACK_DOUBLER = 13,
    SAT_RACK_AUTOPITCH = 14,
    /* 15 to 19 are kept for the Mix chat's effects. Saved projects hold these numbers, so none
       is ever changed or used again; a number with no effect behind it cannot be created. */
    SAT_RACK_AMP = 20,        /* guitar amp (amp_amp.h); one channel, 32 samples of latency */
    SAT_RACK_CABINET = 21,    /* its cabinet (amp_cab.h); one channel */
    SAT_RACK_MODEL = 22,      /* a user's own amp model file (amp_model.h); one channel, 32 samples of
                                 latency. Only in a build with SAT_RACK_WITH_MODEL: see below. */
    SAT_RACK_TYPE_END
};

typedef struct sat_rack sat_rack;

sat_rack* sat_rack_create (int type);
int       sat_rack_prepare (sat_rack*, double sample_rate, int max_block);   /* 1 = ok */
void      sat_rack_set_param (sat_rack*, int id, double value);
void      sat_rack_set_bypass (sat_rack*, int bypass);
/* bpm 20..400. beat = song position in quarter notes of the first sample of the next block. */
void      sat_rack_set_transport (sat_rack*, double bpm, double beat, int playing);
void      sat_rack_process (sat_rack*, const float* in_l, const float* in_r,
                            float* out_l, float* out_r, int frames);
int       sat_rack_latency (const sat_rack*);
double    sat_rack_get (const sat_rack*, int reading);
void      sat_rack_reset (sat_rack*);
void      sat_rack_destroy (sat_rack*);

/* Every type with its parameters (name, unit, range, default), readings and presets, as JSON.
   Built on the first call into a static buffer; call it off the audio thread. */
const char* sat_rack_catalog_json (void);

/*
 * A user's own amp model (a ".nam" file), played by a SAT_RACK_MODEL effect.
 *
 * The model code is third-party (vendor/nam) and needs C++ exceptions, so it is only in a build
 * that defines SAT_RACK_WITH_MODEL and links amp_model.cpp and vendor/nam (fx_build_*.sh do).
 * Without it these functions are still here: loading fails with a sentence that says so, and
 * effect 22 cannot be created.
 *
 * Threads. sat_model_load, sat_model_build and sat_model_free parse, allocate and can take
 * long: call them from any thread except the audio thread. sat_rack_set_model and
 * sat_rack_take_model never block or allocate; they too are for a thread other than the audio
 * thread. The effect picks the model up at its next chunk, fades over, and puts the model it
 * had where sat_rack_take_model finds it.
 *
 * A failure returns NULL and writes one plain sentence into `message` (`room` bytes).
 * `prewarm` 1 runs the model on silence here, so it plays from its first sample; 0 leaves that
 * to the effect, which then mutes the model for its warm-up length (sat_model_info 2).
 */
typedef struct sat_model sat_model;

/* A whole file as it was read from disk. */
sat_model* sat_model_load (const char* bytes, int length, double sampleRate, int prewarm, char* message, int room);
/* The file's text with its top-level "weights" taken out, and those weights as numbers. */
sat_model* sat_model_build (const char* head, int headLength, const float* weights, int count, double sampleRate,
                            int prewarm, char* message, int room);
void sat_model_free (sat_model* model);
/* A model keeps a spare, untouched copy of itself, so that a reset leaves nothing of what was
   played before: the effect swaps it in on the audio thread without allocating. A model built
   with prewarm has one; after a reset (or for one built without prewarm) call this to build a
   new one. Reading 5 of effect 22 ("noSpare") is 1 while its model has none; a reset then falls
   back to the third-party reset and a silent warm-up, which does not clear every kind of model.
   Parses and allocates: any thread except the audio thread, one call at a time for a model, and
   not after the model was freed. 1 = it has a spare. */
int sat_model_refresh (sat_model* model, char* message, int room);

enum sat_model_fact
{
    SAT_MODEL_RATE = 0,        /* the sample rate it was made at; -1 when the file does not say */
    SAT_MODEL_ANY_RATE = 1,    /* 1 when it adapts to the session's rate itself */
    SAT_MODEL_WARM = 2,        /* samples of sound it needs behind it */
    SAT_MODEL_WEIGHTS = 3,
    SAT_MODEL_HAS_LOUDNESS = 4,
    SAT_MODEL_LOUDNESS = 5     /* dB, when the file says */
};
double sat_model_info (const sat_model* model, int fact);

/* Gives `model` (or NULL for none) to a SAT_RACK_MODEL effect, which then owns it. Returns 0,
   and takes nothing, if `rack` is not such an effect, or if the model given before has not been
   picked up yet or the one it replaced has not been taken with sat_rack_take_model. */
int sat_rack_set_model (sat_rack* rack, sat_model* model);
/* The model the effect no longer uses, for the caller to free; NULL when there is none. */
sat_model* sat_rack_take_model (sat_rack* rack);

#ifdef __cplusplus
}
#endif
#endif
