/*
 * Sattari instruments: a 16-pad kit and sampler, and a two-oscillator synth, each with its own
 * step patterns, note list and live-note queue, behind a small C interface. GPLv3.
 *
 * One instance is one instrument on one track. It is stereo and works on the transport's sample
 * position, so it can sit beside the engine's clips:
 *
 *   create / prepare   allocate (the only calls that allocate, with source_alloc)
 *   command            one change (never allocates); the same shape as an engine command
 *   process            render the block that starts at transport sample `position`
 *   latency            the bus limiter's look-ahead, in samples
 *
 * Every step and clip note lands on round(beatToSample(beat)) of the instrument's tempo map,
 * which uses the engine's formula. Nothing depends on where blocks start. A seek or loop wrap
 * needs no call: a position that does not follow the last block releases sequenced notes.
 *
 * Threading: everything on one thread (in the browser the AudioWorklet), except sat_slices_*,
 * which belong to any thread that is not rendering.
 */
#ifndef SATTARI_INST_H
#define SATTARI_INST_H

#ifdef __cplusplus
extern "C" {
#endif

#define SAT_INST_PADS 16
#define SAT_INST_PATTERNS 16
#define SAT_INST_STEPS 64            /* steps in a pattern at most; a step is a sixteenth */
#define SAT_INST_CHAIN 64            /* patterns in a chain at most */
#define SAT_INST_NOTES 2048          /* clip notes at most */
#define SAT_INST_LIVE 256            /* stamped live events waiting at most */
#define SAT_INST_SOURCES 32          /* the user's own audio */
#define SAT_INST_KITS 3
#define SAT_INST_PAD_VOICES 32       /* pad sounds ringing at most */
#define SAT_INST_SYNTH_VOICES 16
#define SAT_INST_TEMPO_POINTS 64
#define SAT_INST_PRESETS 7
#define SAT_INST_PATTERN_STYLES 6
#define SAT_INST_PAD_NOTE 36         /* MIDI note of pad 0; pad n is 36 + n */

enum sat_inst_type { SAT_INST_PADBANK = 0, SAT_INST_SYNTH = 1 };

enum sat_inst_cmd
{
    SAT_I_PARAM = 1,          /* a = sat_inst_param, x = value */
    SAT_I_PAD_PARAM = 2,      /* a = pad, b = sat_pad_param, x = value */
    SAT_I_KIT = 3,            /* a = kit 0..2: all 16 pads back to that kit's sounds */
    SAT_I_PAD_SAMPLE = 4,     /* a = pad, b = source slot, x = first frame, y = end frame (0 = all) */
    SAT_I_PRESET = 5,         /* a = synth preset */
    SAT_I_PAD_SOUND = 6,      /* a = pad, b = kit * 16 + sound: that pad plays another kit sound */

    SAT_I_STEP = 10,          /* a = pattern, b = pad * 64 + step, x = velocity 0..1 (0 = off),
                                 y = probability 0..1 */
    SAT_I_PATTERN_STEPS = 11, /* a = pattern, x = steps 1..64 */
    SAT_I_PATTERN_CLEAR = 12, /* a = pattern (-1 = all) */
    SAT_I_CHAIN = 13,         /* a = place in the chain, b = pattern; x = length of the chain */
    SAT_I_STYLE = 14,         /* a = pattern, b = style: one bar to start from */

    SAT_I_NOTES_CLEAR = 20,
    SAT_I_NOTE = 21,          /* a = MIDI note, x = start beat, y = length in beats, z = velocity,
                                 b = probability in thousandths (0 means always) */
    SAT_I_NOTES_LOOP = 22,    /* x = beats before the notes repeat (0 = once) */

    SAT_I_NOTE_ON = 30,       /* a = MIDI note, x = beat (< 0 = now), z = velocity 0..1 */
    SAT_I_NOTE_OFF = 31,      /* a = MIDI note, x = beat (< 0 = now) */
    SAT_I_ALL_OFF = 32,

    SAT_I_TEMPO_BEGIN = 40,
    SAT_I_TEMPO_POINT = 41,   /* x = beat (rising; the first is moved to 0), y = bpm 20..400 */
    SAT_I_TEMPO_END = 42,

    SAT_I_SOURCE_VALID = 50   /* a = source slot, x = frames that are filled */
};

enum sat_inst_param
{
    SAT_P_LEVEL_DB = 0,       /* bus level before the limiter; default -6 */
    SAT_P_LIMITER = 1,        /* 1 = on (default). Off still delays by the look-ahead. */
    SAT_P_SWING = 2,          /* 0..1, delays every odd step by up to half a step */
    SAT_P_SEQUENCE = 3,       /* 1 = play the step patterns (default 1 on pads, 0 on the synth) */
    SAT_P_SEED = 4,           /* seed of the step probabilities */
    SAT_P_KEY = 5,            /* 0 = C ... 11 = B */
    SAT_P_SCALE = 6,          /* 0 major, 1 minor, 2 chromatic, 3 dorian, 4 phrygian, 5 lydian,
                                 6 mixolydian, 7 locrian, 8 harmonic minor, 9 melodic minor,
                                 10 major pentatonic, 11 minor pentatonic, 12 blues */
    SAT_P_SCALE_LOCK = 7,     /* 1 = notes move to the nearest note of the key */
    SAT_P_CHORD = 8,          /* 0 one note, 1 triad, 2 seventh, 3 root and fifth */
    SAT_P_PITCHED_PAD = 9,    /* pads only: -1 = notes hit pads; 0..15 = notes play that pad's
                                 sound up and down the keyboard (60 = as recorded), held */
    SAT_P_TUNING_HZ = 10,     /* A4, 400..480 */

    /* synth */
    SAT_P_WAVE1 = 20,         /* 0 sine, 1 saw, 2 square, 3 triangle */
    SAT_P_WAVE2 = 21,
    SAT_P_OSC2_SEMIS = 22,    /* -24..24 */
    SAT_P_OSC2_CENTS = 23,    /* -100..100 */
    SAT_P_MIX = 24,           /* 0 = oscillator 1 only, 1 = oscillator 2 only */
    SAT_P_CUTOFF_HZ = 25,
    SAT_P_RESONANCE = 26,     /* 0..1 */
    SAT_P_ENV_AMOUNT = 27,    /* filter envelope, in octaves, -8..8 */
    SAT_P_KEYTRACK = 28,      /* 0..1 */
    SAT_P_AMP_A = 29, SAT_P_AMP_D = 30, SAT_P_AMP_S = 31, SAT_P_AMP_R = 32,     /* s, s, 0..1, s */
    SAT_P_FIL_A = 33, SAT_P_FIL_D = 34, SAT_P_FIL_S = 35, SAT_P_FIL_R = 36,
    SAT_P_GLIDE_S = 37,       /* time constant of the slide from the last note, seconds */
    SAT_P_MONO = 38,          /* 1 = one note at a time (bass) */
    SAT_P_COUNT = 39
};

enum sat_pad_param
{
    SAT_PAD_LEVEL_DB = 0,     /* -60..12 */
    SAT_PAD_PAN = 1,          /* -1..1 */
    SAT_PAD_PITCH = 2,        /* semitones, -48..48, by resampling */
    SAT_PAD_DECAY = 3,        /* 0..1. Kit sound: 0.5 = as made. User sample: 1 = whole. */
    SAT_PAD_CHOKE = 4,        /* 0 none, 1..8: a hit cuts the others of its group */
    SAT_PAD_ATTACK_S = 5,
    SAT_PAD_RELEASE_S = 6,    /* after a note off, when the pad is held */
    SAT_PAD_HELD = 7          /* 0 = plays to the end, 1 = stops at note off */
};

enum sat_inst_reading
{
    SAT_R_STEP = 0,           /* step of its pattern last started, -1 when stopped */
    SAT_R_PATTERN = 1,
    SAT_R_HITS = 2,           /* sequenced and live hits started since reset */
    SAT_R_VOICES = 3,         /* sounding now, the ones fading out included */
    SAT_R_STOLEN = 4,         /* voices faded out to make room */
    SAT_R_REFUSED = 5,        /* notes not started because every spare voice was still fading */
    SAT_R_LATE = 6,           /* stamped live events that arrived after their sample */
    SAT_R_REDUCTION = 7,      /* lowest limiter gain in the last block */
    SAT_R_PEAK = 8,           /* output peak of the last block */
    SAT_R_DROPPED_EVENTS = 9  /* events that did not fit a queue */
};

typedef struct sat_inst sat_inst;

int       sat_inst_abi_version (void);
sat_inst* sat_inst_create (int type);                                 /* NULL: no memory */
int       sat_inst_prepare (sat_inst*, double sample_rate, int max_block);   /* 1 = ok */
void      sat_inst_command (sat_inst*, int cmd, int a, int b, double x, double y, double z);
void      sat_inst_process (sat_inst*, float* left, float* right, int frames, double position, int playing);
int       sat_inst_latency (const sat_inst*);
double    sat_inst_get (const sat_inst*, int reading);
void      sat_inst_reset (sat_inst*);                                 /* silence; keeps settings */
void      sat_inst_destroy (sat_inst*);

/* The user's audio for pads: `channels` (1 or 2) runs of `frames` floats, one after the other,
   recorded at `source_rate`. Allocates. Fill it, then send SAT_I_SOURCE_VALID. */
float*    sat_inst_source_alloc (sat_inst*, int slot, int channels, int frames, double source_rate);
void      sat_inst_source_free (sat_inst*, int slot);

/* The sound made for one kit pad, for drawing and tests: `*frames` mono samples. */
const float* sat_inst_kit_sound (const sat_inst*, int kit, int pad, int* frames);

float*    sat_inst_buffer_create (int frames);                        /* for the browser */
void      sat_inst_buffer_destroy (float*);

/* ------------------------------------------------------------------ chop: slices from onsets */

typedef struct sat_slices sat_slices;

sat_slices* sat_slices_create (double sample_rate);
void        sat_slices_destroy (sat_slices*);
/* Finds the onsets of mono audio. Markers the user added, moved or deleted stay as they left
   them. `sensitivity` 0..1: higher finds more. Returns the number of markers. */
int         sat_slices_detect (sat_slices*, const float* mono, int frames, double sensitivity);
int         sat_slices_sensitivity (sat_slices*, double sensitivity);  /* without detecting again */
void        sat_slices_add (sat_slices*, double frame);
void        sat_slices_move (sat_slices*, double from, double to);
void        sat_slices_remove (sat_slices*, double frame);
int         sat_slices_count (const sat_slices*);
double      sat_slices_at (const sat_slices*, int index);             /* frame of marker `index` */
double      sat_slices_strength (const sat_slices*, int index);       /* 0..1, 0 = placed by hand */

#ifdef __cplusplus
}
#endif
#endif
