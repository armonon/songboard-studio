/* The song player of live mixing (brief E1): the stems of one song from one read position,
   at a changed tempo without changing pitch and at a changed key without changing tempo.

   One player is one song. Two songs are two players; the host adds their outputs.

   Threads: create, prepare, source_alloc, map_set and destroy allocate and belong to a
   thread that may wait. command, process, get and reset allocate nothing.

   Time: a song has its own beats ("song beats", beat 0 is the first downbeat). The beat map
   says where in the file each song beat is. While the song follows, its song beat advances at
   the shared tempo the host passes to process, and the player keeps the sound on the map. */
#ifndef SATTARI_DECK_API_H
#define SATTARI_DECK_API_H
#ifdef __cplusplus
extern "C" {
#endif

typedef struct sat_deck sat_deck;

#define SAT_DECK_ABI 1
#define SAT_DECK_STEMS 4 /* 0 vocals, 1 drums, 2 bass, 3 other */
#define SAT_DECK_WHOLE 4 /* the song before it is split */
#define SAT_DECK_QUANTUM 64 /* settings take effect on this grid of output frames */

/* How the stems meet the stretcher. */
enum {
  SAT_DECK_SUM = 0,   /* one stretcher on the sum of the stems (the desktop's way) */
  SAT_DECK_EACH = 1   /* one stretcher for each stem */
};
/* Which Rubber Band engine. */
enum {
  SAT_DECK_FINER = 0, /* R3, what the desktop plays through */
  SAT_DECK_FASTER = 1, /* R2 */
  SAT_DECK_FINER_SHORT = 2 /* R3 with its short window: cheaper, plainer */
};

enum {
  SAT_DECK_PLAY = 1,        /* a = song beat to start on */
  SAT_DECK_STOP = 2,
  SAT_DECK_JUMP = 3,        /* a = song beat */
  SAT_DECK_FOLLOW = 4,      /* a = 1 follow the shared tempo, 0 the song's own speed */
  SAT_DECK_KEY = 5,         /* a = semitones */
  SAT_DECK_STEM = 6,        /* a = stem, b = 1 in, 0 out */
  SAT_DECK_STEMS_READY = 7, /* the four stems replace the whole song */
  SAT_DECK_GAIN = 8         /* a = gain (level and blend together), 1 = as recorded */
};

enum {
  SAT_DECK_SONG_BEAT = 0,   /* the song beat now heard */
  SAT_DECK_SECONDS = 1,     /* the place in the file now heard, seconds */
  SAT_DECK_PLAYING = 2,
  SAT_DECK_SPEED = 3,       /* file seconds per second of output */
  SAT_DECK_START_DELAY = 4, /* output frames from Play or a jump until the new place is heard */
  SAT_DECK_MEMORY = 5,      /* bytes asked for at prepare */
  SAT_DECK_OFF_MAP = 6,     /* how far the sound is from the map, seconds (+ is late) */
  SAT_DECK_POOL_MISSES = 7  /* times the stretchers had to ask the system for memory */
};

int sat_deck_abi_version(void);
sat_deck* sat_deck_create(void);
/* 1 = ok. max_block is the most frames one process call will ask for. */
int sat_deck_prepare(sat_deck*, double sample_rate, int max_block, int stems_mode, int engine);
/* Room for one stem (or the whole song): interleaved? no: channel after channel, each `frames`
   long. Returns where to write, or 0. Every stem of a song has the same length and rate. */
float* sat_deck_source_alloc(sat_deck*, int which, int channels, int frames, double source_rate);
/* The beat map: count pairs of (song beat, seconds into the file), both rising. bpm is the
   song's tempo, used past the ends. Fewer than 2 points means a straight line from 0. */
int sat_deck_map_set(sat_deck*, const double* beats, const double* seconds, int count, double bpm);
void sat_deck_command(sat_deck*, int command, double a, double b);
/* Adds nothing to left and right: it writes them. shared_bpm is the tempo to follow. */
void sat_deck_process(sat_deck*, float* left, float* right, int frames, double shared_bpm);
double sat_deck_get(sat_deck*, int reading);
int sat_deck_latency(sat_deck*);
void sat_deck_reset(sat_deck*);
void sat_deck_destroy(sat_deck*);
float* sat_deck_buffer_create(int frames);
void sat_deck_buffer_destroy(float*);

#ifdef __cplusplus
}
#endif
#endif
