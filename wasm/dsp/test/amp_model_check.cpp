// Native checks of the amp-model effect (rack effect 22). Model files are test input given by
// path on the command line; none is in this repository. Besides them the checks build models of
// the four usual sizes with random weights: those have the right shape and cost, and no sound
// worth the name. Every signal is generated. Nothing was listened to.
//
//   amp_model_check [cost] file.nam [file.nam ...]
#include "amp_signals.h"
#include "fx_api.h"

#include <algorithm>
#include <cctype>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <random>
#include <sstream>
#include <string>
#include <vector>

// ------------------------------------------------------------- allocation counting
// The network code allocates through Eigen (malloc), not operator new, so every malloc and free
// in the process is counted, through the hook macOS's allocator offers to its own tools.
static long gHeapCalls = 0;
static bool gCounting = false;
#ifdef __APPLE__
extern "C" {
typedef void (malloc_logger_t) (uint32_t type, uintptr_t a1, uintptr_t a2, uintptr_t a3, uintptr_t result, uint32_t skip);
extern malloc_logger_t* malloc_logger;
}
static void countHeap (uint32_t, uintptr_t, uintptr_t, uintptr_t, uintptr_t, uint32_t) { if (gCounting) ++gHeapCalls; }
static bool canCount() { malloc_logger = countHeap; return true; }
#else
static bool canCount() { return false; }
#endif

namespace
{
int fails = 0, passes = 0;
void check (bool ok, const char* what)
{
    std::printf ("  %s  %s\n", ok ? "OK  " : "FAIL", what);
    ok ? ++passes : ++fails;
}
template <typename... A>
void checkf (bool ok, const char* format, A... args)
{
    char b[600];
    std::snprintf (b, sizeof b, format, args...);
    check (ok, b);
}

constexpr double kRate = 48000.0;
constexpr int kLatency = 32;
enum { kInput, kOutput, kEven };

std::string readFile (const std::string& path)
{
    std::ifstream in (path, std::ios::binary);
    std::stringstream s;
    s << in.rdbuf();
    return s.str();
}

std::string nameOf (const std::string& path)
{
    const size_t slash = path.find_last_of ('/');
    return slash == std::string::npos ? path : path.substr (slash + 1);
}

sat_model* load (const std::string& text, bool prewarm, std::string* said = nullptr, double rate = kRate)
{
    char message[300] = "untouched";
    sat_model* m = sat_model_load (text.data(), (int) text.size(), rate, prewarm ? 1 : 0, message, (int) sizeof message);
    if (said != nullptr) *said = message;
    return m;
}

// A WaveNet description of the usual shape (two layer arrays, kernel 3) and its weight count.
struct Shape
{
    const char* name;
    int channels[2];
    int head[2];
    std::vector<int> dilations[2];
};

std::vector<Shape> shapes()
{
    const std::vector<int> ten = { 1, 2, 4, 8, 16, 32, 64, 128, 256, 512 };
    const std::vector<int> seven = { 1, 2, 4, 8, 16, 32, 64 };
    const std::vector<int> thirteen = { 128, 256, 512, 1, 2, 4, 8, 16, 32, 64, 128, 256, 512 };
    // Standard is the shape of the example file. The three smaller ones are as recalled from
    // the trainer's settings, not checked against it.
    return {
        { "standard (16 and 8 channels)", { 16, 8 }, { 8, 1 }, { ten, ten } },
        { "lite (12 and 6)", { 12, 6 }, { 6, 1 }, { seven, thirteen } },
        { "feather (8 and 4)", { 8, 4 }, { 4, 1 }, { seven, thirteen } },
        { "nano (4 and 2)", { 4, 2 }, { 2, 1 }, { seven, thirteen } },
    };
}

int weightCount (const Shape& s)
{
    int total = 1; // the head's scale
    for (int a = 0; a < 2; ++a)
    {
        const int in = a == 0 ? 1 : s.channels[0], ch = s.channels[a];
        total += in * ch;                                             // into the array
        total += (int) s.dilations[a].size() * (ch * ch * 3 + ch      // the dilated layer and its bias
                                                + ch                  // the input mixed in
                                                + ch * ch + ch);      // the 1x1 and its bias
        total += ch * s.head[a] + (a == 1 ? s.head[a] : 0);           // out of the array (bias on the last)
    }
    return total;
}

std::string headOf (const Shape& s)
{
    std::string text = "{\"version\":\"0.5.0\",\"architecture\":\"WaveNet\",\"sample_rate\":48000,\"config\":{\"layers\":[";
    for (int a = 0; a < 2; ++a)
    {
        char b[300];
        std::snprintf (b, sizeof b, "%s{\"input_size\":%d,\"condition_size\":1,\"head_size\":%d,\"channels\":%d,\"kernel_size\":3,\"dilations\":[",
                       a ? "," : "", a == 0 ? 1 : s.channels[0], s.head[a], s.channels[a]);
        text += b;
        for (size_t i = 0; i < s.dilations[a].size(); ++i) text += (i ? "," : "") + std::to_string (s.dilations[a][i]);
        text += std::string ("],\"activation\":\"Tanh\",\"gated\":false,\"head_bias\":") + (a == 1 ? "true" : "false") + "}";
    }
    return text + "],\"head\":null,\"head_scale\":0.02}}";
}

std::vector<float> randomWeights (int count, uint32_t seed)
{
    std::mt19937 gen (seed);
    std::uniform_real_distribution<float> any (-0.25f, 0.25f);
    std::vector<float> w ((size_t) count);
    for (float& x : w) x = any (gen);
    w.back() = 0.02f;
    return w;
}

sat_model* buildShape (const Shape& s, bool prewarm, std::string* said = nullptr)
{
    const std::string head = headOf (s);
    const std::vector<float> w = randomWeights (weightCount (s), 7);
    char message[300] = "";
    sat_model* m = sat_model_build (head.data(), (int) head.size(), w.data(), (int) w.size(), kRate, prewarm ? 1 : 0, message, (int) sizeof message);
    if (said != nullptr) *said = message;
    return m;
}

// The effect with a model in it, input through it in blocks of `block`.
std::vector<float> through (sat_model* model, const std::vector<float>& in, int block, double inputDb = 0.0)
{
    sat_rack* fx = sat_rack_create (SAT_RACK_MODEL);
    sat_rack_set_param (fx, kEven, 0);
    sat_rack_set_param (fx, kInput, inputDb);
    sat_rack_prepare (fx, kRate, 4096);
    if (model != nullptr) sat_rack_set_model (fx, model);
    std::vector<float> l (in.size()), r (in.size());
    for (size_t at = 0; at < in.size(); at += (size_t) block)
    {
        const int n = (int) std::min ((size_t) block, in.size() - at);
        sat_rack_process (fx, in.data() + at, in.data() + at, l.data() + at, r.data() + at, n);
    }
    sat_rack_destroy (fx); // frees the model with it
    return l;
}

double peak (const std::vector<float>& x, size_t from = 0, size_t to = SIZE_MAX)
{
    double p = 0;
    for (size_t i = from; i < std::min (to, x.size()); ++i) p = std::max (p, (double) std::abs (x[i]));
    return p;
}

bool finite (const std::vector<float>& x)
{
    for (float v : x)
        if (! std::isfinite (v)) return false;
    return true;
}

// ------------------------------------------------------------- bad files
void badFiles (const std::string& good)
{
    std::printf ("Files that cannot be played: each must fail with a sentence, not a crash\n");
    struct Case { const char* what; std::string text; };
    const size_t w = good.find ("\"weights\"");
    std::string noWeights = good, oldVersion = good, newKind = good, huge = good;
    if (w != std::string::npos) noWeights.replace (w, 9, "\"wights\"");
    const size_t v = good.find ("\"version\"");
    if (v != std::string::npos)
    {
        const size_t q1 = good.find ('"', good.find (':', v)), q2 = good.find ('"', q1 + 1);
        oldVersion.replace (q1 + 1, q2 - q1 - 1, "0.1.0");
    }
    const size_t a = good.find ("\"WaveNet\"");
    if (a != std::string::npos) newKind.replace (a, 9, "\"Transformer\"");
    const size_t c = good.find ("\"channels\": 16");
    if (c != std::string::npos) huge.replace (c, 14, "\"channels\": 200000");
    const std::vector<Case> cases = {
        { "an empty file", "" },
        { "plain text", "this is a letter, not a model" },
        { "a picture's first bytes", std::string ("\x89PNG\r\n\x1a\n\0\0\0\rIHDR", 16) },
        { "JSON that is a list", "[1, 2, 3]" },
        { "JSON with nothing in it", "{}" },
        { "the first half of a real file", good.substr (0, good.size() / 2) },
        { "a real file with no weights", noWeights },
        { "a real file marked version 0.1.0", oldVersion },
        { "a real file of an unknown kind", newKind },
        { "a real file asking for 200,000 channels", huge },
        { "weights that are words", "{\"version\":\"0.5.0\",\"architecture\":\"WaveNet\",\"config\":{},\"weights\":[\"a\",\"b\"]}" },
        { "a description with nothing in it", "{\"version\":\"0.5.0\",\"architecture\":\"WaveNet\",\"config\":{},\"weights\":[0.1]}" },
        { "a version that is a number", "{\"version\":5,\"architecture\":\"WaveNet\",\"config\":{},\"weights\":[]}" },
    };
    for (const Case& each : cases)
    {
        std::string said;
        sat_model* m = load (each.text, false, &said);
        const bool plain = m == nullptr && said.size() > 10 && said.size() < 290 && said.back() != ' '
                           && said.find ('\n') == std::string::npos && said != "untouched";
        checkf (plain, "%s: \"%s\"", each.what, said.c_str());
        if (m != nullptr) sat_model_free (m);
    }
}

// ------------------------------------------------------------- files from a stranger
// 0: refused with a plain sentence. 1: it loaded, and was then played. -1: neither.
int stranger (const std::string& text, std::string* said = nullptr)
{
    std::string why;
    sat_model* m = load (text, false, &why);
    if (said != nullptr) *said = why;
    if (m == nullptr)
        return why.size() > 10 && why.size() < 290 && why.back() != ' ' && why.find ('\n') == std::string::npos && why != "untouched" ? 0 : -1;
    static const std::vector<float> in = ampsig::guitar (kRate, 0.05);
    through (m, in, 128); // frees it
    return 1;
}

// Where each list of weights sits in a file's text (a model inside a model has its own).
struct Span { size_t open, close; int count; };
std::vector<Span> weightLists (const std::string& text)
{
    std::vector<Span> lists;
    for (size_t at = text.find ("\"weights\""); at != std::string::npos; at = text.find ("\"weights\"", at + 1))
    {
        const size_t open = text.find_first_not_of (" \t\r\n:", at + 9);
        if (open == std::string::npos || text[open] != '[') continue;
        const size_t close = text.find (']', open);
        if (close == std::string::npos) continue;
        int count = 0;
        bool any = false;
        for (size_t k = open + 1; k < close; ++k)
        {
            if (text[k] == ',') ++count;
            else if (! std::isspace ((unsigned char) text[k])) any = true;
        }
        lists.push_back ({ open, close, any ? count + 1 : 0 });
    }
    return lists;
}

// The text that is not weights: positions a change can be made at.
std::vector<size_t> descriptionOf (const std::string& text)
{
    const std::vector<Span> lists = weightLists (text);
    std::vector<size_t> at;
    size_t next = 0;
    for (size_t k = 0; k < text.size(); ++k)
    {
        while (next < lists.size() && k > lists[next].close) ++next;
        if (next < lists.size() && k > lists[next].open && k < lists[next].close) continue;
        at.push_back (k);
    }
    return at;
}

// A run under the sanitizers is slow, so the changed files of one model file can be shared out
// over several runs: SAT_STRANGER_PART=k/n takes every n-th changed file, starting at the k-th
// (k from 0). All n runs together are the whole set.
int partAt = 0, partOf = 1, partSeen = 0;
bool notThisPart() { return (partSeen++ % partOf) != partAt; }

// Every list of weights made one shorter, one longer, half as long, and empty: nothing may be
// built from it. (A list that was empty to begin with belongs to a model that holds other
// models and has no weights of its own; what is added to it is never read.)
void wrongWeightCount (const char* name, const std::string& good)
{
    const std::vector<Span> lists = weightLists (good);
    int tried = 0, refused = 0, wrong = 0;
    std::string first;
    for (const Span& list : lists)
    {
        std::vector<std::pair<const char*, std::string>> made;
        std::string more = good;
        more.insert (list.close, list.count > 0 ? ", 0.5" : "0.5");
        made.push_back ({ "one more", more });
        if (list.count > 0)
        {
            std::string fewer = good, none = good, half = good;
            const size_t lastComma = list.count > 1 ? good.rfind (',', list.close) : list.open;
            fewer.erase (lastComma + (list.count > 1 ? 0 : 1), list.close - lastComma - (list.count > 1 ? 0 : 1));
            none.erase (list.open + 1, list.close - list.open - 1);
            made.push_back ({ "one fewer", fewer });
            made.push_back ({ "none", none });
            if (list.count > 3)
            {
                size_t cut = list.open + (list.close - list.open) / 2;
                cut = good.find (',', cut);
                if (cut != std::string::npos && cut < list.close)
                {
                    half.erase (cut, list.close - cut);
                    made.push_back ({ "half", half });
                }
            }
        }
        for (const auto& each : made)
        {
            if (notThisPart()) continue;
            std::string said;
            const int result = stranger (each.second, &said);
            ++tried;
            if (result == 0) ++refused;
            else if (! (result == 1 && list.count == 0))
            {
                if (wrong++ == 0) first = std::string (each.first) + " in a list of " + std::to_string (list.count) + ": \"" + said + "\"";
            }
        }
    }
    checkf (wrong == 0 && (tried > 0 || partOf > 1), "%s: %d lists of weights, made longer, shorter, half and empty: %d files, %d refused%s%s",
            name, (int) lists.size(), tried, refused, wrong ? "; first that was not: " : "", first.c_str());
}

// Numbers in the description changed, and the text garbled and cut short: each file must be
// refused with a sentence or play; under the address sanitizer any read out of bounds stops
// the run.
void garbled (const char* name, const std::string& good)
{
    const std::vector<size_t> at = descriptionOf (good);
    int tried = 0, refused = 0, played = 0, wrong = 0;
    std::string first;
    auto run = [&] (const std::string& text, const std::string& what) {
        if (notThisPart()) return;
        std::string said;
        const int result = stranger (text, &said);
        ++tried;
        if (result == 0) ++refused;
        else if (result == 1) ++played;
        else if (wrong++ == 0) first = what + ": \"" + said + "\"";
    };

    // Each number in the description (up to 60 of them, spread evenly) set to four values.
    std::vector<std::pair<size_t, size_t>> numbers;
    bool inText = false;
    for (size_t n = 0; n < at.size(); ++n)
    {
        const size_t k = at[n];
        const char c = good[k];
        if (c == '"' && (k == 0 || good[k - 1] != '\\')) { inText = ! inText; continue; }
        if (inText) continue;
        if ((std::isdigit ((unsigned char) c) || c == '-') && k > 0 && std::strchr (":[, \n\t", good[k - 1]) != nullptr)
        {
            size_t end = k;
            while (end < good.size() && std::strchr ("0123456789.-+eE", good[end]) != nullptr) ++end;
            numbers.push_back ({ k, end - k });
            while (n + 1 < at.size() && at[n + 1] < end) ++n;
        }
    }
    const size_t step = std::max<size_t> (1, numbers.size() / 60);
    for (size_t n = 0; n < numbers.size(); n += step)
        for (const char* value : { "0", "-1", "3", "1000000" })
        {
            std::string text = good;
            text.replace (numbers[n].first, numbers[n].second, value);
            run (text, std::string ("a number set to ") + value);
        }

    // 150 single changes at random places in the description.
    std::mt19937 gen (20261226u);
    const char letters[] = "0123456789-,[]{}\":.e tnul";
    for (int n = 0; n < 150 && ! at.empty(); ++n)
    {
        std::string text = good;
        const size_t k = at[gen() % at.size()];
        const char c = letters[gen() % (sizeof letters - 1)];
        switch (gen() % 3)
        {
            case 0: text[k] = c; break;
            case 1: text.erase (k, 1); break;
            default: text.insert (k, 1, c); break;
        }
        run (text, "one character changed");
    }
    // Cut short at 16 places.
    for (int n = 1; n <= 16; ++n) run (good.substr (0, good.size() * (size_t) n / 17), "cut short");

    checkf (wrong == 0, "%s: description changed, garbled or cut short: %d files, %d refused, %d played%s%s",
            name, tried, refused, played, wrong ? "; first with no sentence: " : "", first.c_str());
}

std::string numbers (int count, float value = 0.01f)
{
    std::string text = "[";
    for (int i = 0; i < count; ++i) text += (i ? "," : "") + std::to_string (value);
    return text + "]";
}

std::string modelText (const char* kind, const std::string& config, int weights)
{
    return std::string ("{\"version\":\"0.5.0\",\"architecture\":\"") + kind + "\",\"sample_rate\":48000,\"config\":" + config
           + ",\"weights\":" + numbers (weights) + "}";
}

// The kinds the example files do not hold, written here: the right count plays, any other is
// refused. Then descriptions no real model has.
void madeUp()
{
    std::printf ("Kinds written here, and descriptions no real model has\n");
    const std::string linear = "{\"receptive_field\":8,\"bias\":true}";
    const std::string conv = "{\"channels\":4,\"dilations\":[1,2,4],\"batchnorm\":false,\"activation\":\"Tanh\"}";
    const std::string convNorm = "{\"channels\":4,\"dilations\":[1,2,4],\"batchnorm\":true,\"activation\":\"Tanh\"}";
    const std::string lstm = "{\"num_layers\":2,\"input_size\":1,\"hidden_size\":3}";
    const std::string chain = "{\"models\":[" + modelText ("Linear", linear, 9) + "," + modelText ("Linear", linear, 9) + "]}";
    const std::string chainShort = "{\"models\":[" + modelText ("Linear", linear, 9) + "," + modelText ("Linear", linear, 8) + "]}";
    struct Kind { const char* name; const char* kind; std::string config; int needs; };
    const std::vector<Kind> kinds = {
        { "Linear", "Linear", linear, 9 },
        { "ConvNet", "ConvNet", conv, 89 },
        { "ConvNet with batch norm", "ConvNet", convNorm, 128 },
        { "LSTM, two layers", "LSTM", lstm, 4 * 3 * 4 + 18 + 4 * 3 * 6 + 18 + 4 },
    };
    for (const Kind& k : kinds)
    {
        std::string said;
        const int right = stranger (modelText (k.kind, k.config, k.needs), &said);
        checkf (right == 1, "%s with its %d weights plays%s%s", k.name, k.needs, right == 1 ? "" : ": ", right == 1 ? "" : said.c_str());
        for (int count : { k.needs - 1, k.needs + 1, 0, k.needs / 2, k.needs * 3 })
        {
            const int result = stranger (modelText (k.kind, k.config, count), &said);
            checkf (result == 0, "%s with %d weights: \"%s\"", k.name, count, said.c_str());
        }
    }
    {
        std::string said;
        const int right = stranger (modelText ("Sequential", chain, 0), &said);
        checkf (right == 1, "a chain of two models plays%s%s", right == 1 ? "" : ": ", right == 1 ? "" : said.c_str());
        checkf (stranger (modelText ("Sequential", chainShort, 0), &said) == 0, "a chain whose second model is one weight short: \"%s\"", said.c_str());
        checkf (stranger (modelText ("Sequential", chain, 3), &said) == 0, "a chain with weights of its own: \"%s\"", said.c_str());
    }

    const Shape standard = shapes()[0];
    const std::string head = headOf (standard);
    const int count = weightCount (standard);
    auto with = [&] (const std::string& from, const std::string& to) {
        std::string text = head;
        const size_t at = text.find (from);
        if (at != std::string::npos) text.replace (at, from.size(), to);
        text.insert (text.size() - 1, ",\"weights\":" + numbers (count));
        return text;
    };
    std::string manyLayers = "[1";
    for (int i = 0; i < 5000; ++i) manyLayers += ",1";
    std::string deep = modelText ("Linear", linear, 9);
    for (int i = 0; i < 10; ++i) deep = modelText ("Sequential", "{\"models\":[" + deep + "]}", 0);
    std::string many = "{\"models\":[";
    for (int i = 0; i < 100; ++i) many += (i ? "," : "") + modelText ("Linear", linear, 9);
    many += "]}";
    struct Odd { const char* what; std::string text; };
    const std::vector<Odd> odd = {
        { "a layer with no taps", with ("\"kernel_size\":3", "\"kernel_size\":0") },
        { "a layer with 100,000 taps", with ("\"kernel_size\":3", "\"kernel_size\":100000") },
        { "no channels", with ("\"channels\":16", "\"channels\":0") },
        { "minus four channels", with ("\"channels\":16", "\"channels\":-4") },
        { "groups of nothing", with ("\"kernel_size\":3", "\"kernel_size\":3,\"groups_input\":0") },
        { "groups that do not divide the channels", with ("\"kernel_size\":3", "\"kernel_size\":3,\"groups_input\":5") },
        { "a step back in time (dilation -3)", with ("\"dilations\":[1,", "\"dilations\":[-3,") },
        { "5,001 layers", with ("\"dilations\":[1", "\"dilations\":" + manyLayers) },
        { "a reach of 2 million samples", with ("\"dilations\":[1,", "\"dilations\":[2000000,") },
        { "no output scale", with ("\"head_scale\":0.02", "\"head_size_\":1") },
        { "layers that are a number", with ("\"layers\":[", "\"layers\":7,\"was\":[") },
        { "layers that are numbers", with ("\"layers\":[", "\"layers\":[1,2],\"was\":[") },
        { "an activation nobody knows", with ("\"activation\":\"Tanh\"", "\"activation\":\"Wobble\"") },
        { "a head that is a word", with ("\"head\":null", "\"head\":\"yes\"") },
        { "an LSTM of a million layers", modelText ("LSTM", "{\"num_layers\":1000000,\"input_size\":1,\"hidden_size\":3}", 70) },
        { "an LSTM 100,000 wide", modelText ("LSTM", "{\"num_layers\":1,\"input_size\":1,\"hidden_size\":100000}", 70) },
        { "an LSTM with no layers", modelText ("LSTM", "{\"num_layers\":0,\"input_size\":1,\"hidden_size\":3}", 4) },
        { "a ConvNet with no layers", modelText ("ConvNet", "{\"channels\":4,\"dilations\":[],\"batchnorm\":false,\"activation\":\"Tanh\"}", 5) },
        { "a ConvNet with groups of nothing", modelText ("ConvNet", "{\"channels\":4,\"dilations\":[1],\"batchnorm\":false,\"activation\":\"Tanh\",\"groups\":0}", 17) },
        { "a Linear reaching 100 million samples", modelText ("Linear", "{\"receptive_field\":100000000,\"bias\":false}", 8) },
        { "a Linear reaching nowhere", modelText ("Linear", "{\"receptive_field\":0,\"bias\":false}", 0) },
        { "models ten deep", deep },
        { "a chain of 100 models", modelText ("Sequential", many, 0) },
        { "a chain of nothing", modelText ("Sequential", "{\"models\":[]}", 0) },
        { "a container of nothing", modelText ("SlimmableContainer", "{\"submodels\":[]}", 0) },
        { "a container of numbers", modelText ("SlimmableContainer", "{\"submodels\":[1,2]}", 0) },
        { "a conditioning model that is a number", with ("\"head\":null", "\"head\":null,\"condition_dsp\":5") },
        { "a conditioning model one weight short", with ("\"head\":null", "\"head\":null,\"condition_dsp\":" + modelText ("Linear", linear, 8)) },
    };
    for (const Odd& each : odd)
    {
        std::string said;
        const int result = stranger (each.text, &said);
        checkf (result == 0, "%s: \"%s\"", each.what, said.c_str());
    }
}

// ------------------------------------------------------------- one model
void oneModel (const char* name, const std::string& text, const Shape* shape)
{
    std::printf ("%s\n", name);
    auto make = [&] (bool prewarm, std::string* said = nullptr) {
        return shape != nullptr ? buildShape (*shape, prewarm, said) : load (text, prewarm, said);
    };
    std::string said;
    sat_model* first = make (true, &said);
    checkf (first != nullptr, "loads%s%s", said.empty() ? "" : ": ", said.c_str());
    if (first == nullptr) return;
    const int warm = (int) sat_model_info (first, SAT_MODEL_WARM);
    std::printf ("     weights %d, made at %.0f Hz%s, needs %d samples behind it (%.1f ms), loudness %s%.1f dB\n",
                 (int) sat_model_info (first, SAT_MODEL_WEIGHTS), sat_model_info (first, SAT_MODEL_RATE),
                 sat_model_info (first, SAT_MODEL_ANY_RATE) > 0 ? " (any rate)" : "", warm, 1000.0 * warm / kRate,
                 sat_model_info (first, SAT_MODEL_HAS_LOUDNESS) > 0 ? "" : "not stated, ", sat_model_info (first, SAT_MODEL_LOUDNESS));

    const std::vector<float> in = ampsig::guitar (kRate, 3.0);
    const std::vector<float> reference = through (first, in, 128);
    check (finite (reference), "the output is finite");
    checkf (peak (reference) > 1e-5, "the output is not silent (peak %.4f)", peak (reference));

    // The same at any block size.
    bool equal = true;
    for (int block : { 1, 64, 333, 512, 4096 })
        equal = equal && through (make (true), in, block) == reference;
    check (equal, "blocks of 1, 64, 333, 512, 4096 equal blocks of 128, sample for sample");

    // The effect adds nothing of its own: a second build gives the same samples (the loader and
    // the network are deterministic), and more input level changes the sound (it is not linear).
    check (through (make (true), in, 128) == reference, "a second build of the same model gives the same samples");
    {
        const std::vector<float> hot = through (make (true), in, 128, 12.0);
        double differ = 0;
        for (size_t i = 0; i < hot.size(); ++i) differ = std::max (differ, (double) std::abs (hot[i] - 3.981f * reference[i]));
        std::printf ("     Input +12 dB against the output times 3.98: largest difference %.4f (0 would be a plain gain)\n", differ);
    }

    // Latency: bypassed, the input 32 samples later, bit for bit.
    {
        sat_rack* fx = sat_rack_create (SAT_RACK_MODEL);
        sat_rack_prepare (fx, kRate, 512);
        sat_rack_set_model (fx, make (true));
        sat_rack_set_bypass (fx, 1);
        std::vector<float> l (in.size()), r (in.size());
        sat_rack_process (fx, in.data(), in.data(), l.data(), r.data(), (int) in.size());
        bool same = sat_rack_latency (fx) == kLatency;
        for (size_t i = kLatency; i < in.size() && same; ++i) same = l[i] == in[i - kLatency];
        check (same, "reports 32 samples; bypassed, the output is the input 32 samples later, bit for bit");
        sat_rack_destroy (fx);
    }

    // No heap use while playing, with the controls moving.
    {
        sat_rack* fx = sat_rack_create (SAT_RACK_MODEL);
        sat_rack_prepare (fx, kRate, 128);
        sat_rack_set_model (fx, make (true));
        std::vector<float> l (128), r (128);
        const bool counting = canCount();
        gHeapCalls = 0;
        gCounting = true;
        for (int b = 0; b < 1500; ++b)
        {
            if (b % 50 == 0) sat_rack_set_param (fx, b % 100 == 0 ? kInput : kOutput, (b / 50) % 7 - 3);
            if (b == 700) sat_rack_set_bypass (fx, 1);
            if (b == 900) sat_rack_set_bypass (fx, 0);
            if (b == 1100) sat_rack_reset (fx);
            sat_rack_process (fx, in.data() + (b % 900) * 128, in.data() + (b % 900) * 128, l.data(), r.data(), 128);
        }
        gCounting = false;
        if (counting) checkf (gHeapCalls == 0, "no malloc or free in 1,500 blocks with controls moving, bypass and reset (counted %ld)", gHeapCalls);
        else std::printf ("     heap use while playing: not counted on this system\n");
        sat_rack_destroy (fx);
    }

    double differ = 0; // a model warmed here against one warmed at loading
    // Built without prewarm: silent for the warm-up length, then it comes in; afterwards the
    // same samples as the prewarmed one (exact for a network with a fixed reach).
    {
        const std::vector<float> cold = through (make (false), in, 128);
        const size_t quietUntil = (size_t) kLatency + (size_t) ((warm + 31) / 32 * 32);
        const double before = peak (cold, 0, quietUntil);
        const size_t settled = quietUntil + (size_t) (0.012 * kRate) + 64;
        differ = 0;
        for (size_t i = settled; i < cold.size(); ++i) differ = std::max (differ, (double) std::abs (cold[i] - reference[i]));
        checkf (before == 0.0, "without prewarm it is silent for its warm-up (%zu samples, %.1f ms)", quietUntil, 1000.0 * quietUntil / kRate);
        std::printf ("     after warm-up and the 10 ms fade it differs from the prewarmed one by at most %.2e\n", differ);
    }

    // Reset: nothing of what was played before may stay in the model. With its spare copy the
    // model is exactly as when it was built, so the output must equal a fresh instance's, sample
    // for sample, for every kind of model. Then the same again after a new spare is asked for.
    // Last, a reset with no spare left: the fall-back, measured and printed.
    {
        sat_rack* fx = sat_rack_create (SAT_RACK_MODEL);
        sat_rack_set_param (fx, kEven, 0);
        sat_rack_prepare (fx, kRate, 128);
        sat_model* model = make (true);
        sat_rack_set_model (fx, model);
        std::vector<float> l (in.size()), r (in.size());
        const auto playThenReset = [&] {
            sat_rack_process (fx, in.data(), in.data(), l.data(), r.data(), (int) in.size() / 2);
            sat_rack_reset (fx);
            sat_rack_process (fx, in.data(), in.data(), l.data(), r.data(), (int) in.size());
        };
        const std::vector<float> fresh = through (make (true), in, 128);
        const bool hadSpare = sat_rack_get (fx, 5) == 0.0;
        playThenReset();
        check (hadSpare && l == fresh, "after a reset the output equals a fresh instance, sample for sample");
        const bool asks = sat_rack_get (fx, 5) == 1.0;
        char why[200] = "";
        const bool again = sat_model_refresh (model, why, (int) sizeof why) == 1;
        playThenReset();
        checkf (asks && again && l == fresh, "it says its spare is used; with a new one a second reset equals a fresh instance too%s%s", why[0] ? ": " : "", why);
        playThenReset(); // no spare this time
        const std::vector<float> cold = through (make (false), in, 128);
        double most = 0;
        for (size_t k = 0; k < l.size(); ++k) most = std::max (most, (double) std::abs (l[k] - cold[k]));
        std::printf ("     a reset with no spare left (the third-party reset, then a silent warm-up): %s a fresh instance warming up (largest difference %.2e)\n",
                     l == cold ? "equals" : "DIFFERS from", most);
        sat_rack_destroy (fx);
    }

    // Changing model while playing, and taking it away.
    {
        sat_rack* fx = sat_rack_create (SAT_RACK_MODEL);
        sat_rack_set_param (fx, kEven, 0);
        sat_rack_prepare (fx, kRate, 128);
        sat_model* a = make (true);
        sat_model* b = make (true);
        sat_rack_set_model (fx, a);
        const std::vector<float> tone = ampsig::sine (kRate, 3.0, 220.0, 0.2f);
        std::vector<float> l (tone.size()), r (tone.size());
        bool tookSecond = false, refusedThird = false, gotOld = false, gotSecond = false;
        for (size_t at = 0; at + 128 <= tone.size(); at += 128)
        {
            const size_t block = at / 128;
            if (block == 300)
            {
                tookSecond = sat_rack_set_model (fx, b) == 1;
                refusedThird = sat_rack_set_model (fx, nullptr) == 0; // the one before is not picked up yet
            }
            if (block == 500)
            {
                sat_model* old = sat_rack_take_model (fx);
                gotOld = old == a;
                sat_model_free (old);
                sat_rack_set_model (fx, nullptr);
            }
            if (block == 700)
            {
                sat_model* old = sat_rack_take_model (fx);
                gotSecond = old == b;
                sat_model_free (old);
            }
            sat_rack_process (fx, tone.data() + at, tone.data() + at, l.data() + at, r.data() + at, 128);
        }
        check (tookSecond && refusedThird, "a second model is taken; a third is refused until the second is in place");
        check (gotOld && gotSecond, "each model that is replaced comes back to be freed");
        // The limit is tied to the note itself: no step while the models change may be more than
        // half again the largest step of the note through the first model (or of 0.03, for a
        // model so quiet that its steps are below that).
        double steady = 0, change = 0;
        for (size_t i = 200 * 128; i < 290 * 128; ++i) steady = std::max (steady, (double) std::abs (l[i] - l[i - 1]));
        for (size_t i = 300 * 128; i < 760 * 128; ++i) change = std::max (change, (double) std::abs (l[i] - l[i - 1]));
        checkf (finite (l) && change <= std::max (steady, 0.03) * 1.5,
                "changing and removing the model on a 220 Hz tone: largest sample step %.4f (the note's own %.4f)", change, steady);
        bool passing = sat_rack_get (fx, 0) == 0.0;
        for (size_t i = 760 * 128; i + 128 <= tone.size() && passing; ++i) passing = l[i] == tone[i - kLatency];
        check (passing, "with the model taken away the input passes, 32 samples later");
        sat_rack_destroy (fx);
    }
}

void splitEqualsWhole (const std::string& text)
{
    const size_t w = text.find ("\"weights\"");
    const size_t open = text.find ('[', w), close = text.find (']', open);
    std::vector<float> weights;
    const char* at = text.c_str() + open + 1;
    while (at < text.c_str() + close)
    {
        char* end = nullptr;
        const float value = std::strtof (at, &end);
        if (end == at) break;
        weights.push_back (value);
        at = end;
        while (*at == ',' || *at == ' ' || *at == '\n') ++at;
    }
    std::string head = text;
    head.replace (open, close - open + 1, "[]");
    char message[300] = "";
    sat_model* split = sat_model_build (head.data(), (int) head.size(), weights.data(), (int) weights.size(), kRate, 1, message, (int) sizeof message);
    sat_model* whole = load (text, true);
    const std::vector<float> in = ampsig::guitar (kRate, 2.0);
    checkf (split != nullptr && whole != nullptr && through (split, in, 128) == through (whole, in, 128),
            "the file in two parts (text without weights, %zu weights as numbers) gives the same samples as the whole file%s%s",
            weights.size(), message[0] ? ": " : "", message);
}

void cost (const char* name, sat_model* model, double* buildMs)
{
    using clock = std::chrono::steady_clock;
    if (model == nullptr) { std::printf ("     %-34s did not load\n", name); return; }
    sat_rack* fx = sat_rack_create (SAT_RACK_MODEL);
    sat_rack_prepare (fx, kRate, 128);
    sat_rack_set_model (fx, model);
    const std::vector<float> in = ampsig::guitar (kRate, 8.0);
    std::vector<float> l (128), r (128);
    std::vector<double> best (in.size() / 128, 1e9);
    for (int pass = 0; pass < 3; ++pass)
    {
        sat_rack_reset (fx);
        for (size_t b = 0; b < best.size(); ++b)
        {
            const auto t0 = clock::now();
            sat_rack_process (fx, in.data() + b * 128, in.data() + b * 128, l.data(), r.data(), 128);
            best[b] = std::min (best[b], std::chrono::duration<double, std::micro> (clock::now() - t0).count());
        }
    }
    std::sort (best.begin(), best.end());
    const double p50 = best[best.size() / 2], p99 = best[best.size() * 99 / 100], block = 128e6 / kRate;
    std::printf ("     %-34s p50 %7.1f us (%4.1f%%)  p99 %7.1f us (%4.1f%%)  max %7.1f us   build %.1f ms\n", name, p50, 100 * p50 / block,
                 p99, 100 * p99 / block, best.back(), buildMs != nullptr ? *buildMs : 0.0);
    sat_rack_destroy (fx);
}
} // namespace

int main (int argc, char** argv)
{
    // A run that is cut off still shows how far it got.
    std::setvbuf (stdout, nullptr, _IOLBF, 0);
    std::printf ("Amp-model effect, native checks. Model files are local test input; signals are generated; nothing was listened to.\n");
    // render <head.json> <weights.f32> <in.f32> <out.f32> [block]: for the comparison with WebAssembly.
    if (argc >= 6 && std::string (argv[1]) == "render")
    {
        const std::string head = readFile (argv[2]), rawWeights = readFile (argv[3]), rawIn = readFile (argv[4]);
        std::vector<float> weights (rawWeights.size() / 4), in (rawIn.size() / 4);
        std::memcpy (weights.data(), rawWeights.data(), weights.size() * 4);
        std::memcpy (in.data(), rawIn.data(), in.size() * 4);
        char message[300] = "";
        sat_model* model = sat_model_build (head.data(), (int) head.size(), weights.data(), (int) weights.size(), kRate, 1, message, (int) sizeof message);
        if (model == nullptr) { std::fprintf (stderr, "%s\n", message); return 2; }
        const std::vector<float> out = through (model, in, argc >= 7 ? std::atoi (argv[6]) : 128);
        std::ofstream file (argv[5], std::ios::binary);
        file.write ((const char*) out.data(), (std::streamsize) (out.size() * 4));
        return 0;
    }
    bool costOnly = false, strangers = false;
    std::vector<std::string> files;
    for (int i = 1; i < argc; ++i)
    {
        if (std::string (argv[i]) == "cost") costOnly = true;
        else if (std::string (argv[i]) == "strangers") strangers = true;
        else files.push_back (argv[i]);
    }
    using clock = std::chrono::steady_clock;
    const auto ms = [] (clock::time_point t0) { return std::chrono::duration<double, std::milli> (clock::now() - t0).count(); };

    if (costOnly)
    {
        std::printf ("Block times at 48000 Hz, 128 frames (a block lasts 2667 us), generated plucked strings, fastest of 3 passes per block.\n"
                     "\"build\" is the time to build the model without prewarm (what is left for the audio side in a browser).\n");
        for (const Shape& s : shapes())
        {
            auto t0 = clock::now();
            sat_model* cold = buildShape (s, false);
            double took = ms (t0);
            sat_model_free (cold);
            cost ((std::string ("random weights, ") + s.name).c_str(), buildShape (s, true), &took);
        }
        for (const std::string& path : files)
        {
            const std::string text = readFile (path);
            auto t0 = clock::now();
            sat_model* cold = load (text, false);
            double took = ms (t0);
            if (cold != nullptr) sat_model_free (cold);
            cost (nameOf (path).c_str(), load (text, true), &took);
        }
        return 0;
    }

    // With no model the effect is a plain delay of 32 samples.
    {
        std::printf ("No model loaded\n");
        const std::vector<float> in = ampsig::guitar (kRate, 1.0);
        const std::vector<float> out = through (nullptr, in, 128);
        bool same = true;
        for (size_t i = kLatency; i < in.size() && same; ++i) same = out[i] == in[i - kLatency];
        check (same, "the input passes, 32 samples later, bit for bit");
        sat_rack* other = sat_rack_create (SAT_RACK_GATE);
        check (sat_rack_set_model (other, nullptr) == 0 && sat_rack_take_model (other) == nullptr, "another effect refuses a model");
        sat_rack_destroy (other);
    }

    std::string standard;
    for (const std::string& path : files)
        if (path.find ("a1_standard") != std::string::npos) standard = readFile (path);
    if (standard.empty() && ! files.empty()) standard = readFile (files[0]);
    if (! standard.empty())
    {
        badFiles (standard);
        if (! strangers) splitEqualsWhole (standard);
    }
    else std::printf ("No model file was given: the bad-file cases that start from a real file were not run.\n");

    // Files from a stranger: nothing is built from a list of the wrong length or from a
    // description no model has. `strangers` runs only this part (it is what the build with the
    // address sanitizer is for).
    if (const char* part = std::getenv ("SAT_STRANGER_PART"))
        if (std::sscanf (part, "%d/%d", &partAt, &partOf) != 2 || partOf < 1 || partAt < 0 || partAt >= partOf)
        {
            std::printf ("SAT_STRANGER_PART must be k/n with k from 0 to n - 1\n");
            return 2;
        }
    madeUp();
    std::printf ("Each file with its lists of weights changed, then with its description changed");
    if (partOf > 1) std::printf (" (part %d of %d: every %d-th changed file)", partAt + 1, partOf, partOf);
    std::printf ("\n");
    std::fflush (stdout);
    for (const std::string& path : files)
    {
        const std::string text = readFile (path);
        wrongWeightCount (nameOf (path).c_str(), text);
        garbled (nameOf (path).c_str(), text);
    }
    if (strangers)
    {
        std::printf ("%s: %d passed, %d failed\n", fails ? "FAIL" : "PASS", passes, fails);
        return fails ? 1 : 0;
    }

    for (const Shape& s : shapes()) oneModel ((std::string ("Random weights, ") + s.name).c_str(), "", &s);
    for (const std::string& path : files) oneModel (nameOf (path).c_str(), readFile (path), nullptr);

    std::printf ("%s: %d passed, %d failed\n", fails ? "FAIL" : "PASS", passes, fails);
    return fails ? 1 : 0;
}
