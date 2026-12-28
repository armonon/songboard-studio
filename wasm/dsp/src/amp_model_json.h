// Put in front of every file of the amp-model build (test/amp_model_objects.sh, -include).
//
// The third-party JSON reader checks "this key exists" with an assert, and the model code's
// release build compiles asserts out: a description with a key missing is then read from
// nowhere. The reader lets a build say what its check does (JSON_ASSERT), so here a failed
// check throws, and amp_model.cpp turns that into "this file is damaged". No vendored file is
// changed.
#pragma once

namespace satamp
{
struct JsonFault
{
};
} // namespace satamp

#define JSON_ASSERT(x)                                                                                                 \
    do                                                                                                                 \
    {                                                                                                                  \
        if (! (x)) throw ::satamp::JsonFault();                                                                        \
    } while (false)
