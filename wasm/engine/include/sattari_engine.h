/*
 * Sattari engine: the real-time mixer of the web DAW (phase 1), behind a small C interface.
 * The same code runs natively and as WebAssembly in one AudioWorklet.
 *
 *   create    allocate everything (the only call that allocates, with source_alloc)
 *   push      queue one command for a given engine frame (lock-free, one producer thread)
 *   process   render stereo audio (never allocates, never locks, never fails)
 *   mirror    the engine's state as an array of doubles, rewritten at the end of every process
 *   source_*  PCM that clips play from
 *
 * Threading: `process` on the audio thread. `push` from one other thread (or from the audio
 * thread between process calls). `source_alloc` and `source_free` must not run during
 * `process`; a filled source is made playable with SAT_CMD_SOURCE_VALID, through the queue.
 *
 * Design: docs/web-daw/PHASE1.md.
 */
#ifndef SATTARI_ENGINE_H
#define SATTARI_ENGINE_H

#ifdef __cplusplus
extern "C" {
#endif

#define SAT_ENGINE_ABI_VERSION 1
#define SAT_ENGINE_MAX_TRACKS 32
#define SAT_ENGINE_RETURNS 2
#define SAT_ENGINE_SLOTS 8             /* insert slots on every track and return */
#define SAT_ENGINE_MAX_CLIPS 2048
#define SAT_ENGINE_MAX_SOURCES 128
#define SAT_ENGINE_MAX_TEMPO_POINTS 64
#define SAT_ENGINE_QUEUE 4096          /* commands waiting at most */
#define SAT_ENGINE_MAX_COMP 4096       /* delay compensation per path, samples */
#define SAT_ENGINE_ECHO_FRAMES 32768   /* longest echo or test delay, samples */
#define SAT_ENGINE_LIMITER_LATENCY 64
#define SAT_ENGINE_MAX_ENVELOPES 4096  /* breakpoint curves held at once */
#define SAT_ENGINE_CHUNK 32768         /* frames in one window of a chunked source */
#define SAT_ENGINE_GHOSTS 64           /* edited clips that can be fading out at once */
#define SAT_ENGINE_EDIT_FADE 0.008     /* seconds: the crossfade of an edit made while playing */
#define SAT_ENGINE_MAX_RACKS 256       /* effects of the rack held at once */
#define SAT_ENGINE_MASTER_CHAIN 34     /* inserts on the sum of everything, before the master gain */
#define SAT_ENGINE_INSTRUMENTS 4       /* 0 = pads, 1..3 = synths (wasm/dsp/src/inst_api.h) */

/* A "chain" is a track (0 .. tracks-1) or a return (SAT_ENGINE_MAX_TRACKS + 0 or 1). */

enum sat_cmd
{
    SAT_CMD_PLAY = 1,            /* x = samples of pre-roll: from stopped, the engine first runs that
                                    much of what is before the position, unheard (a = blocks of it
                                    per process call, 0 = 4), so echo and reverb tails are there.
                                    SAT_M_PLAYING reads 2 meanwhile. */
    SAT_CMD_STOP = 2,
    SAT_CMD_SEEK = 3,            /* x = position in beats */
    SAT_CMD_LOOP = 4,            /* a = on (0/1), x = start beat, y = end beat */
    SAT_CMD_TEMPO_BEGIN = 5,     /* start a new tempo map (nothing changes until END) */
    SAT_CMD_TEMPO_POINT = 6,     /* x = beat (rising; the first is moved to 0), y = bpm 20..400 */
    SAT_CMD_TEMPO_END = 7,       /* swap the new map in; the position in beats is kept */
    SAT_CMD_SIGNATURE = 8,       /* a = beats in a bar, b = note value of a beat. c = 0: for the
                                    whole song; c = 1: a change at quarter note x (rising) */

    SAT_CMD_TRACK_PARAM = 10,    /* a = chain, b = sat_track_param, x = value */
    SAT_CMD_INSERT_SET = 11,     /* a = chain, b = slot, c = sat_fx */
    SAT_CMD_INSERT_PARAM = 12,   /* a = chain, b = slot, c = parameter of that effect, x = value */

    SAT_CMD_CLIP_SET = 20,       /* a = clip, b = track, c = source,
                                    x = start beat, y = first source frame, z = length in frames */
    SAT_CMD_CLIP_GAIN = 21,      /* a = clip, x = gain (linear) */
    SAT_CMD_CLIP_CLEAR = 22,     /* a = clip */
    SAT_CMD_CLIP_EDIT = 23,      /* a = clip. Push before changing a clip's place or sound: while
                                    playing, what the clip played until now fades out and what it
                                    plays from now on fades in (SAT_ENGINE_EDIT_FADE) */
    SAT_CMD_CLIP_RATE = 24,      /* a = clip, x = source frames per output frame (0.01 .. 64) */
    SAT_CMD_CLIP_PAN = 25,       /* a = clip, x = -1 .. 1: the Web Audio stereo panner's law.
                                    A clip that never gets this command is not panned at all */
    SAT_CMD_CLIP_ENV = 26,       /* a = clip, b = sat_clip_lane, c = envelope or -1. Positions in
                                    the envelope are output samples from the clip's start */

    SAT_CMD_TRACK_ENV = 27,      /* a = track, b = sat_track_lane, c = envelope or -1; positions are
                                    transport samples. The gain lane multiplies the fader */
    SAT_CMD_INSERT_ENV = 28,     /* a = chain, b = slot, c = envelope or -1, x = parameter; positions are
                                    transport samples. Read at the start of every rendered piece */

    SAT_CMD_SOURCE_VALID = 30,   /* a = source, x = frames that are filled and may be played */

    SAT_CMD_DRUM_PARAM = 40,     /* a = sat_drums_param id (pattern cells, swing, steps, level), x = value */

    SAT_CMD_MASTER_PARAM = 50,   /* a = sat_master_param, x = value */

    /* Recording. The input is what sat_engine_process_in is given. */
    SAT_CMD_ARM = 70,            /* a = track (-1 none), b = input channels (1 or 2),
                                    c = monitoring: 0 off, 1 through the track's effects,
                                    2 direct (the track's level only, after the limiter) */
    SAT_CMD_CLICK = 71,          /* a = the metronome on while playing (0/1), x = its level 0..1.
                                    It goes to the output only, on the signature's beats, as late
                                    as the music is; a count-in always clicks. */
    SAT_CMD_RECORD = 72,         /* x = the beat the take opens on, y = frames from the
                                    transport to the input (the measured round trip), z = count-in
                                    in quarter notes. Stopped with z > 0: counts in, then plays
                                    from x. Stopped with z = 0: plays from x at once. Playing: the
                                    take opens when the transport reaches x (punch in; seek back
                                    first for a pre-roll). The take's first sample is the input
                                    that arrives y frames after the transport is on x. */
    SAT_CMD_RECORD_STOP = 73,    /* x = the beat the take ends on, or < 0 for now. STOP and SEEK
                                    end a take too. */

    SAT_CMD_INST = 60            /* a = instrument, b = sat_inst_cmd,
                                    c = (its a + 1) * 4096 + its b, x y z as they are.
                                    Tempo commands are not needed: the engine passes its map on. */
};

enum sat_track_param
{
    SAT_TRACK_GAIN_DB = 0,       /* -120 .. +24 */
    SAT_TRACK_PAN = 1,           /* -1 left .. +1 right; tracks only */
    SAT_TRACK_MUTE = 2,
    SAT_TRACK_SOLO = 3,          /* tracks only */
    SAT_TRACK_SEND_1 = 4,        /* 0..1, after the fader; tracks only */
    SAT_TRACK_SEND_2 = 5,
    SAT_TRACK_SOURCE = 6,        /* 0 = clips, 1 = the drum kit (one track at a time),
                                    2 + i = instrument i (one track at a time) */
    SAT_TRACK_GAIN = 7,          /* the fader as a linear gain, 0 .. 16 */
    SAT_TRACK_BALANCE = 8        /* -1..1: turns the far side down (cosine), the near side stays */
};

enum sat_clip_lane
{
    SAT_LANE_FADE_IN = 0,        /* linear gains; the three are multiplied */
    SAT_LANE_FADE_OUT = 1,
    SAT_LANE_VOLUME = 2,
    SAT_LANE_PAN = 3,            /* replaces SAT_CMD_CLIP_PAN's value */
    SAT_LANE_CUTOFF = 4,         /* Hz: a low-pass on the clip, as a Web Audio "lowpass" with Q 0 dB */
    SAT_CLIP_LANES = 5
};

enum sat_track_lane
{
    SAT_TRACK_LANE_GAIN = 0,     /* linear */
    SAT_TRACK_LANE_PAN = 1,      /* Web Audio stereo panner's law, after the inserts */
    SAT_TRACK_LANES = 2
};

enum sat_master_param
{
    SAT_MASTER_GAIN_DB = 0,
    SAT_MASTER_CEILING_DB = 1,   /* -24 .. 0, default -1 */
    SAT_MASTER_LIMITER = 2       /* 1 = on (default). Off still delays by the look-ahead. */
};

enum sat_fx
{
    SAT_FX_NONE = 0,
    SAT_FX_GAIN = 1,             /* 0: gain in dB */
    SAT_FX_EQ = 2,               /* 0: kind (0 bell, 1 low shelf, 2 high shelf, 3 high-pass, 4 low-pass)
                                    1: frequency Hz, 2: gain dB, 3: Q */
    SAT_FX_ECHO = 3,             /* 0: time in samples, 1: feedback 0..0.95, 2: mix 0..1,
                                    3: level of the input in the output, 0..1 (default 1),
                                    4: extra samples in the feedback path only, 0..1024 (the
                                    browser's own delay loop adds one 128-sample block) */
    SAT_FX_LATENCY = 4,          /* 0: samples. Delays the signal and reports it. For tests. */
    SAT_FX_TUNER = 5,            /* parameters are sat_tuner_param; from the tuner pool */
    SAT_FX_RACK = 6,             /* an effect of the rack (wasm/dsp/src/fx_api.h). INSERT_SET:
                                    x = its handle. INSERT_PARAM: c = parameter, or
                                    SAT_FX_PARAM_BYPASS */
    SAT_FX_SHAPE = 7             /* the old studio's Heat: tanh(clamp(drive x)) / tanh(1), then a
                                    gain. 0: drive (linear), 1: output (linear), 2: mix 0..1.
                                    No oversampling. */
};

#define SAT_FX_PARAM_BYPASS (-1)

/* Places in the mirror (doubles). */
enum sat_mirror
{
    SAT_M_SEQ = 0,               /* goes up by one every process call */
    SAT_M_FRAME = 1,             /* engine frames rendered */
    SAT_M_POS_SAMPLES = 2,       /* transport position of the next sample to render */
    SAT_M_POS_BEATS = 3,
    SAT_M_PLAYING = 4,
    SAT_M_BPM = 5,               /* tempo at the position */
    SAT_M_LATENCY = 6,           /* samples from the transport position to the output */
    SAT_M_DROPPED_BLOCKS = 7,    /* clip renders that met audio that was not ready */
    SAT_M_DROPPED_FRAMES = 8,    /* frames of silence played instead */
    SAT_M_QUEUE_FULL = 9,        /* pushes refused because the queue was full */
    SAT_M_LATE_COMMANDS = 10,    /* commands that arrived after their frame */
    SAT_M_COMMANDS = 11,         /* commands applied */
    SAT_M_MASTER_PEAK_L = 12,
    SAT_M_MASTER_PEAK_R = 13,
    SAT_M_MASTER_RMS = 14,
    SAT_M_LIMITER_GAIN = 15,     /* lowest limiter gain since the last process call's start */
    SAT_M_SIG_NUM = 16,
    SAT_M_SIG_DEN = 17,
    SAT_M_LOOP_ON = 18,
    SAT_M_DRUM_STEP = 19,
    SAT_M_DRUM_HITS = 20,
    SAT_M_COMP_CLAMPED = 21,     /* paths whose compensation is over SAT_ENGINE_MAX_COMP */
    SAT_M_LOOP_WRAPS = 22,
    SAT_M_FX_REFUSED = 23,       /* inserts refused because a pool was empty */
    SAT_M_INPUT_PEAK = 24,
    SAT_M_REC_STATE = 25,        /* 0 off, 1 counting in, 2 waiting for its beat, 3 recording */
    SAT_M_REC_FRAMES = 26,       /* frames of the present or last take written */
    SAT_M_REC_LOST = 27,         /* frames lost because the take was not read in time */
    SAT_M_COUNT_IN = 28,         /* frames of the count-in still to go */
    SAT_M_TAKE = 29,             /* takes started since the engine was made */
    SAT_M_BAR = 30,              /* the bar at the position, from 1 */
    SAT_M_BAR_BEAT = 31,         /* the quarter note that bar began on */
    SAT_M_CHAINS = 32,           /* then, per chain (34 of them): peak, RMS */
    SAT_M_SIZE = 32 + 2 * (SAT_ENGINE_MAX_TRACKS + SAT_ENGINE_RETURNS)
};

typedef struct sat_engine sat_engine;

int sat_engine_abi_version (void);

/* NULL when out of memory or the numbers are out of range.
   tracks 1..32; tuner_pool and echo_pool: how many tuners and echo buffers exist. */
sat_engine* sat_engine_create (double sample_rate, int max_block, int tracks, int tuner_pool, int echo_pool);
void        sat_engine_destroy (sat_engine*);

/* frame: the engine frame the command applies at (0 = as soon as possible). 1 = queued, 0 = full. */
int  sat_engine_push (sat_engine*, double frame, int type, int a, int b, int c, double x, double y, double z);

void sat_engine_process (sat_engine*, float* left, float* right, int frames);
/* The same, with `frames` of input (right may be NULL: the left is used for both). */
void sat_engine_process_in (sat_engine*, const float* in_left, const float* in_right, float* left,
                            float* right, int frames);

/* The take. Call record_prepare once, not during `process`: it allocates a ring of `seconds`
   that the take waits in until it is read. record_read moves up to `max` frames out, the left
   channel to out[0 ..] and the right to out[max ..] (equal for a mono input), and returns how
   many. record_marks copies the take frames at which the loop went round. */
int sat_engine_record_prepare (sat_engine*, double seconds);        /* 1 = ok */
int sat_engine_record_read (sat_engine*, float* out, int max);
int sat_engine_record_marks (const sat_engine*, double* out, int max);

const double* sat_engine_mirror (const sat_engine*);
int           sat_engine_mirror_size (void);
int           sat_engine_latency (const sat_engine*);
double        sat_engine_memory_bytes (const sat_engine*);   /* allocated by create and source_alloc */

/* PCM for clips: `channels` (1 or 2) runs of `frames` floats, one after the other, at the
   engine's sample rate. Returns the first sample, or NULL. Fill it, then push SOURCE_VALID. */
float* sat_engine_source_alloc (sat_engine*, int slot, int channels, int frames);
float* sat_engine_source_data (sat_engine*, int slot);
void   sat_engine_source_free (sat_engine*, int slot);   /* either kind of source */

/* Effects of the rack. Making one allocates, so these are not for during `process`: create,
   set its starting values with rack_param, then prepare, then put its handle in a slot with
   INSERT_SET. Free one only when no slot holds it (a freed effect is taken out of its slot). */
int    sat_engine_rack_create (sat_engine*, int handle, int type);   /* type = sat_rack_type; 1 = ok */
void   sat_engine_rack_param (sat_engine*, int handle, int id, double value);
int    sat_engine_rack_prepare (sat_engine*, int handle);           /* 1 = ok */
/* A player's own amp model for an effect 22, only in the build with the models
   (SAT_RACK_WITH_MODEL). head: the file's text without its weights. Not in process: it parses
   and allocates. 1 = given; 0 = refused, with a sentence in message; -1 = the effect is still
   changing over from the last one, try again in 150 ms. head NULL takes the model away. */
int    sat_engine_rack_model (sat_engine*, int handle, const char* head, int headLength,
                              const float* weights, int count, char* message, int room);
/* Builds the model's spare copy again when a reset (every Play) has used it. Not in process:
   call it when nothing is playing. */
void   sat_engine_rack_model_spare (sat_engine*, int handle);
void   sat_engine_rack_free (sat_engine*, int handle);
/* sat_rack_get of one effect: its meters, for a screen. 0 for an empty handle. */
double sat_engine_rack_get (const sat_engine*, int handle, int index);

/* Windows for long audio. A chunked source has a length but holds only the chunks of
   SAT_ENGINE_CHUNK frames that the host has filled, at any sample rate (a clip's rate does the
   conversion). Chunks come from one pool limited by sat_engine_audio_budget; dropped chunks are
   reused, so a long session does not fragment memory. A frame whose chunk is not ready plays as
   silence and is counted, like an unfilled frame of a whole source.
   These calls must not run during `process` (the worklet makes them between blocks). */
int    sat_engine_source_open (sat_engine*, int slot, int channels, double frames);      /* 1 = ok */
void   sat_engine_audio_budget (sat_engine*, double bytes);                              /* default 160 MiB */
float* sat_engine_source_chunk (sat_engine*, int slot, int index);  /* channels x CHUNK floats, or NULL */
void   sat_engine_source_chunk_ready (sat_engine*, int slot, int index);
void   sat_engine_source_chunk_drop (sat_engine*, int slot, int index);
double sat_engine_audio_bytes (const sat_engine*);                   /* held by chunks in use */

/* Breakpoint curves: `count` (position, value) pairs with rising positions, straight lines
   between them, the first and last values held outside. NULL when out of room. Fill it before
   the command that attaches it; do not free one that is still attached. Not during `process`. */
double* sat_engine_env_alloc (sat_engine*, int slot, int count);
void    sat_engine_env_free (sat_engine*, int slot);

/* Audio for an instrument's pads (sat_inst_source_alloc). Not during process. Fill it, then
   push SAT_CMD_INST with SAT_I_SOURCE_VALID. */
float* sat_engine_inst_source_alloc (sat_engine*, int instrument, int slot, int channels, int frames, double source_rate);
void   sat_engine_inst_source_free (sat_engine*, int instrument, int slot);

#ifdef __cplusplus
}
#endif
#endif
