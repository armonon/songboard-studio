/*
 * Sattari DSP: the small C interface shared by the browser (WebAssembly) and native builds.
 *
 * One shape for every module:
 *   create    make an instance (allocates; returns NULL when out of memory)
 *   prepare   size everything for a sample rate (allocates; call before any process)
 *   set_param change one control (never allocates)
 *   process   run audio (never allocates, never locks)
 *   latency   delay through the module in samples, fixed between set_param calls
 *   reset     forget all history, keep the settings
 *   destroy   free the instance
 *
 * Threading: set_param, process, reset and get must all be called from the same thread, or
 * with the caller making sure they never overlap. In the browser the AudioWorklet does both
 * from its one audio thread, so this holds by construction.
 *
 * The audio is mono float. `process` handles any block length; the browser uses 128.
 */
#ifndef SATTARI_DSP_H
#define SATTARI_DSP_H

#ifdef __cplusplus
extern "C" {
#endif

#define SAT_DSP_ABI_VERSION 1

int sat_dsp_abi_version (void);

/* ------------------------------------------------------------------ live vocal tuner */

typedef struct sat_tuner sat_tuner;

enum sat_tuner_param
{
    SAT_TUNER_KEY = 0,      /* 0 = C ... 11 = B */
    SAT_TUNER_SCALE = 1,    /* 0 major, 1 minor, 2 chromatic, 3 dorian, 4 phrygian, 5 lydian,
                               6 mixolydian, 7 locrian, 8 harmonic minor, 9 melodic minor,
                               10 major pentatonic, 11 minor pentatonic, 12 blues */
    SAT_TUNER_DELAY = 2,    /* 0 = lowest (2 ms shifter), 1 = live (about 10 ms, cleaner).
                               Changing it resets the shifter: expect a short gap, not a fade. */
    SAT_TUNER_FEEL = 3,     /* 0 = firm (the engine's live default), 1 = natural, 2 = hard */
    SAT_TUNER_BYPASS = 4,   /* 1 = no correction: the output is the input, delayed by latency */
    SAT_TUNER_PARAM_COUNT
};

enum sat_tuner_reading
{
    SAT_TUNER_SUNG_MIDI = 0,    /* fractional MIDI note being sung, NaN when nothing is */
    SAT_TUNER_TARGET_MIDI = 1,  /* the note it is being moved to, NaN when none */
    SAT_TUNER_CENTS = 2,        /* correction applied now, in cents */
    SAT_TUNER_SPLICES = 3       /* splices made by the shifter since reset */
};

sat_tuner* sat_tuner_create (void);
int        sat_tuner_prepare (sat_tuner*, double sample_rate, int max_block);  /* 1 = ok */
/* As prepare, but sizes only the delay settings in `modes` (bit 0 = lowest, bit 1 = live).
   Each costs about 1.5 MB. SAT_TUNER_DELAY then ignores a setting that was not prepared. */
int        sat_tuner_prepare_modes (sat_tuner*, double sample_rate, int max_block, int modes);
void       sat_tuner_set_param (sat_tuner*, int id, double value);
void       sat_tuner_process (sat_tuner*, const float* in, float* out, int frames); /* in == out is allowed */
int        sat_tuner_latency (const sat_tuner*);
double     sat_tuner_get (const sat_tuner*, int reading);
void       sat_tuner_reset (sat_tuner*);
void       sat_tuner_destroy (sat_tuner*);

/* ------------------------------------------------------------------ drum kit on the step clock */

typedef struct sat_drums sat_drums;

#define SAT_DRUMS_LANES 8        /* kick, snare, closed hat, open hat, clap, tom, rim, ride */
#define SAT_DRUMS_MAX_STEPS 64

enum sat_drums_param
{
    SAT_DRUMS_BPM = 0,          /* 20..400 */
    SAT_DRUMS_PLAYING = 1,      /* 0 or 1. Starting always begins at step 0. */
    SAT_DRUMS_SWING = 2,        /* 0..1, delays every odd step by up to half a step */
    SAT_DRUMS_STEPS = 3,        /* steps in the loop, 1..64; steps are sixteenth notes */
    SAT_DRUMS_LEVEL = 4,        /* output gain, 0..1 */
    SAT_DRUMS_CLEAR = 5,        /* any value: empty the pattern */
    /* One cell of the pattern: id = SAT_DRUMS_CELL + lane * 64 + step, value = velocity 0..1
       (0 = off). */
    SAT_DRUMS_CELL = 1000
};

enum sat_drums_reading
{
    SAT_DRUMS_STEP = 0,         /* step last started, -1 when stopped */
    SAT_DRUMS_HITS = 1          /* drum hits started since reset */
};

sat_drums* sat_drums_create (void);
int        sat_drums_prepare (sat_drums*, double sample_rate, int max_block);  /* 1 = ok */
void       sat_drums_set_param (sat_drums*, int id, double value);
void       sat_drums_process (sat_drums*, float* out, int frames);   /* overwrites out */
/* The kit on a host timeline (phase 1). The block starts at timeline sample `block_start`
   (a whole number). Inside one tempo segment, beat `anchor_ppq` falls on sample `anchor_sample`
   (may be fractional) and the tempo is `bpm`. Each step is placed at
   round(anchor_sample + (step_beat - anchor_ppq) * samples_per_beat), a number that does not
   depend on where blocks start, and is played by the block whose range holds it. SAT_DRUMS_BPM
   and SAT_DRUMS_PLAYING are ignored here. `playing` 0 lets ringing hits finish and starts none.
   Call sat_drums_locate after a seek or loop wrap. Overwrites out. */
void       sat_drums_process_timeline (sat_drums*, float* out, int frames, double block_start,
                                       double anchor_ppq, double anchor_sample, double bpm,
                                       int playing);
void       sat_drums_locate (sat_drums*);
int        sat_drums_latency (const sat_drums*);                     /* always 0 */
double     sat_drums_get (const sat_drums*, int reading);
void       sat_drums_reset (sat_drums*);
void       sat_drums_destroy (sat_drums*);

/* ------------------------------------------------------------------ buffers for the browser */

/* The page cannot hand its own arrays to WebAssembly, so the worklet asks for buffers here,
   once, before audio starts. Native callers do not need these. */
float* sat_buffer_create (int frames);
void   sat_buffer_destroy (float*);

#ifdef __cplusplus
}
#endif
#endif
