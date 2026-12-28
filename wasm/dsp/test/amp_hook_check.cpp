#include "fx_api.h"
#include "amp_api.h"
#include "amp_signals.h"
#include <cstdio>
#include <cstring>
#include <vector>
int main()
{
    const char* json = sat_rack_catalog_json();
    const size_t len = std::strlen (json);
    std::printf ("catalogue: %zu bytes, ends with %s, has amp %d, cabinet %d\n", len, json + len - 3,
                 std::strstr (json, "\"type\":20,\"id\":\"amp\"") != nullptr, std::strstr (json, "\"type\":21,\"id\":\"cabinet\"") != nullptr);
    const std::vector<float> in = ampsig::guitar (48000, 3.0);
    int bad = 0;
    for (int pair = 0; pair < 2; ++pair)
    {
        sat_rack* a = sat_rack_create (pair == 0 ? SAT_RACK_AMP : SAT_RACK_CABINET);
        sat_amp* b = sat_amp_create (pair == 0 ? SAT_AMP_AMP : SAT_AMP_CABINET);
        sat_rack_prepare (a, 48000, 512); sat_amp_prepare (b, 48000, 512);
        sat_rack_set_param (a, 0, 2); sat_amp_set_param (b, 0, 2);
        sat_rack_set_param (a, 1, pair == 0 ? 7 : 0.6); sat_amp_set_param (b, 1, pair == 0 ? 7 : 0.6);
        std::vector<float> l1 (in.size()), r1 (in.size()), l2 (in.size()), r2 (in.size());
        for (size_t at = 0; at + 97 <= in.size(); at += 97)
        {
            sat_rack_set_transport (a, 120, 0, 1);
            sat_rack_process (a, in.data() + at, in.data() + at, l1.data() + at, r1.data() + at, 97);
            sat_amp_process (b, in.data() + at, in.data() + at, l2.data() + at, r2.data() + at, 97);
        }
        size_t wrong = 0; double energy = 0;
        for (size_t i = 0; i < in.size(); ++i) { wrong += l1[i] != l2[i] || r1[i] != r2[i]; energy += l1[i] * l1[i]; }
        std::printf ("%s through the rack against the module alone: %zu different samples, energy %.1f, latency %d / %d\n", pair == 0 ? "amp" : "cabinet", wrong, energy, sat_rack_latency (a), sat_amp_latency (b));
        bad += wrong != 0 || sat_rack_latency (a) != sat_amp_latency (b);
        sat_rack_destroy (a); sat_amp_destroy (b);
    }
    return bad;
}
