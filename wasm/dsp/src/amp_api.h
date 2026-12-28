/*
 * Sattari guitar amp and cabinet: a C interface of their own (chat C2), for the checks and for
 * the native-against-WebAssembly comparison. Same shape as the effect rack's (fx_api.h).
 *
 * In the product the two modules are effects 20 and 21 of the rack (fx_api.h). This interface
 * reaches the same two classes without the rest of the rack, so the checks build quickly;
 * test/amp_hook_check.sh shows the two ways give the same samples.
 *
 * Threading: everything except create, prepare, destroy and catalog_json is for the audio
 * thread and never allocates or locks.
 */
#ifndef SATTARI_AMP_API_H
#define SATTARI_AMP_API_H

#ifdef __cplusplus
extern "C" {
#endif

enum sat_amp_type
{
    SAT_AMP_AMP = 1,
    SAT_AMP_CABINET = 2,
    SAT_AMP_TYPE_END
};

/* The numbers proposed for the rack (fx_api.h). Auto Pitch is 14 on chat A2's branch. */
#define SAT_RACK_AMP_PROPOSED 20
#define SAT_RACK_CABINET_PROPOSED 21

typedef struct sat_amp sat_amp;

sat_amp* sat_amp_create (int type);
int      sat_amp_prepare (sat_amp*, double sample_rate, int max_block);   /* 1 = ok */
void     sat_amp_set_param (sat_amp*, int id, double value);
void     sat_amp_set_bypass (sat_amp*, int bypass);
void     sat_amp_process (sat_amp*, const float* in_l, const float* in_r,
                          float* out_l, float* out_r, int frames);
int      sat_amp_latency (const sat_amp*);
void     sat_amp_reset (sat_amp*);
void     sat_amp_destroy (sat_amp*);

/* Both types with their parameters and presets, as JSON in the rack catalogue's shape. */
const char* sat_amp_catalog_json (void);

/* For the checks: 0 turns the amp's antiderivative anti-aliasing off. Not a control. */
void     sat_amp_test_antialias (sat_amp*, int on);
/* For the checks: the cabinet's generated impulse. */
int          sat_amp_cabinet_taps (const sat_amp*);
const float* sat_amp_cabinet_impulse (const sat_amp*, int cabinet);

#ifdef __cplusplus
}
#endif
#endif
