/* Tempo, beats and key of a whole song. A port of the desktop app's DSP analysis
 * (PROVENANCE.md). Offline work: run it in a Worker, never on the audio thread. */
#ifndef SATTARI_ANALYSIS_H
#define SATTARI_ANALYSIS_H

#ifdef __cplusplus
extern "C" {
#endif

#define SAT_ANALYSIS_ABI 1

/* Places in the result. The beats follow the header, SAT_AN_HEADER + i. Times are seconds
 * from the start of the audio; a tempo of 0 means none was found; a key of -1 likewise. */
enum
{
    SAT_AN_BPM = 0,        /* the tempo */
    SAT_AN_BPM_SECOND,     /* the next most likely reading: double, half, 3:2 or 2:3; or 0 */
    SAT_AN_FIRST_BEAT,     /* the first beat */
    SAT_AN_DOWNBEAT,       /* the first beat that starts a bar */
    SAT_AN_BEATS_PER_BAR,  /* 3 or 4 */
    SAT_AN_KEY,            /* pitch class, 0 = C */
    SAT_AN_MINOR,          /* 1 for minor */
    SAT_AN_KEY_CONFIDENCE, /* margin of the key over the next one */
    SAT_AN_SECONDS,        /* length of the audio */
    SAT_AN_BEATS,          /* how many beats */
    SAT_AN_BPM_CONFIDENCE, /* how far the tempo is ahead of the second reading, 0 to 1. Do not
                            * show it: on real songs it was lower when the tempo was right. */
    SAT_AN_HEADER
};

int sat_analysis_abi (void);

/* `audio` holds `channels` runs of `frames` samples, one after the other. Writes at most
 * `capacity` values to `out` and returns how many the whole result has; 0 if nothing could
 * be read from the arguments. */
int sat_analysis_run (const float* audio, int channels, int frames, double sampleRate,
                      double* out, int capacity);

#ifdef __cplusplus
}
#endif
#endif
