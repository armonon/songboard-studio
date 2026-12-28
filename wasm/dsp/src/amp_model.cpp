// The one file that sees the third-party model code (vendor/nam). Built with exceptions on:
// that code says "this file is bad" by throwing, and every throw is caught here and turned
// into a plain sentence. See amp_model.h for the threads.
#include "amp_model_core.h"

#include <algorithm>
#include <atomic>

#include "NAM/dsp.h"
#include "NAM/get_dsp.h"
#include "NAM/model_config.h"
#include "NAM/convnet.h"
#include "NAM/wavenet/model.h"

#include <cstdio>
#include <cstring>
#include <exception>
#include <memory>
#include <new>
#include <string>
#include <vector>

namespace satamp
{
struct Loaded
{
    std::unique_ptr<nam::DSP> dsp;     // the copy that plays
    std::unique_ptr<nam::DSP> spare;   // an untouched copy for after a reset (amp_model_core.h)
    std::atomic<bool> spareFresh { false };
    nam::dspData data;                 // kept, so an untouched copy can be built again
    double sampleRate = 48000.0;
    bool prewarm = false;
    ModelFacts facts;
};

namespace
{
constexpr int kMostBytes = 64 * 1024 * 1024;   // a file larger than this is not read at all
constexpr int kMostWeights = 8 * 1024 * 1024;

void say (char* message, int room, const std::string& text)
{
    if (message == nullptr || room <= 0) return;
    std::snprintf (message, (size_t) room, "%s", text.c_str());
}

// What the third-party code said, kept short and on one line, for the end of our sentence.
std::string detail (const char* what)
{
    std::string text = what != nullptr ? what : "";
    for (char& c : text)
        if (c == '\n' || c == '\r' || c == '\t') c = ' ';
    while (! text.empty() && text.back() == ' ') text.pop_back();
    if (text.size() > 160) text = text.substr (0, 160) + "...";
    return text;
}

// A file can ask for a network of any size, and the third-party code would try to allocate it.
// This walks the description first and refuses sizes far beyond any real amp model, so a bad
// or hostile file fails with a sentence instead of taking the machine's memory. The limits are
// ours: 256 channels (the usual largest is 16), a reach of about a million samples (the usual
// is about 2,000), 100,000 entries in all.
struct Plausible
{
    long long reach = 0, entries = 0;
    bool ok = true;

    void walk (const nlohmann::json& node, const std::string& key, int depth)
    {
        if (! ok) return;
        if (depth > 24 || ++entries > 100000) { ok = false; return; }
        if (node.is_object())
        {
            for (auto it = node.begin(); it != node.end(); ++it)
                if (it.key() != "weights" && it.key() != "metadata") walk (it.value(), it.key(), depth + 1);
        }
        else if (node.is_array())
        {
            for (const auto& each : node) walk (each, key, depth + 1);
        }
        else if (node.is_number())
        {
            const double value = node.get<double>();
            if (! (value == value) || value > 16777216.0 || value < -16777216.0) { ok = false; return; }
            const bool width = key == "channels" || key == "hidden_size" || key == "head_size" || key == "bottleneck"
                               || key == "out_channels" || key == "in_channels" || key == "input_size"
                               || key == "condition_size" || key == "allowed_channels";
            if (width && value > 256.0) ok = false;
            if (key == "num_layers" && value > 64.0) ok = false;
            if (key == "kernel_size" || key == "kernel_sizes") { if (value > 4096.0) ok = false; }
            if (key == "dilations" || key == "receptive_field")
            {
                reach += (long long) (value > 0.0 ? value : 0.0);
                if (reach > 1048576) ok = false;
            }
        }
    }
};

// ---------------------------------------------------------------------------------------------
// A model file comes from a stranger. The third-party code reads a network's weights straight
// off the list, one after another, and for most kinds only compares the count when it is done
// (the LSTM and ConvNet kinds never do). So before anything is built, the number of weights
// each kind will read is worked out here from its description, the same way that code sizes
// its layers, and a file whose list is shorter or longer is refused. This goes down into the
// models a model can hold (a container's, a chain's, a WaveNet's conditioning model), each with
// its own list. A kind that is not counted here is not built.
// ---------------------------------------------------------------------------------------------
struct Refused
{
    std::string text;
};

[[noreturn]] void damaged()
{
    throw Refused { "This amp model file is damaged: its description does not add up." };
}

[[noreturn]] void tooLarge()
{
    throw Refused { "This amp model is larger than this app can play." };
}

constexpr long long kMostHistory = 16 * 1024 * 1024; // samples of past input all layers keep, in all
constexpr int kMostLayers = 1024;
constexpr int kMostInside = 64; // models inside one model
constexpr int kMostDepth = 4;

struct Tally
{
    long long weights = 0;  // what this model's own list must hold
    long long* all = nullptr;     // every model in the file together
    long long* history = nullptr;
    int* layers = nullptr;

    void add (long long n)
    {
        if (n < 0) damaged();
        weights += n;
        *all += n;
        if (*all > kMostWeights) tooLarge();
    }
    void keeps (long long samples)
    {
        if (samples < 0) damaged();
        *history += samples;
        if (*history > kMostHistory) tooLarge();
    }
    void layer()
    {
        if (++*layers > kMostLayers) tooLarge();
    }
};

// As Conv1x1 and Conv1D size themselves (taps 1 for the first): one weight per channel and tap
// when every channel is its own group, else a block per group; then a bias per output.
void conv (Tally& t, long long in, long long out, long long taps, bool bias, long long groups)
{
    if (in < 1 || out < 1 || taps < 1 || groups < 1) damaged();
    if (in > 4096 || out > 4096 || taps > 4096) tooLarge();
    if (in % groups != 0 || out % groups != 0) damaged();
    t.add (groups == in && in == out ? in * taps : (out / groups) * (in / groups) * groups * taps);
    if (bias) t.add (out);
}

// FiLM: a 1x1 from the conditioning to one scale (and one shift) per channel, with bias.
void film (Tally& t, const nam::wavenet::_FiLMParams& p, long long condition, long long dim)
{
    if (p.active) conv (t, condition, (p.shift ? 2 : 1) * dim, 1, true, p.groups);
}

void countModel (const nlohmann::json& model, const long long* given, int depth, Tally& outer);

void countLstm (const nlohmann::json& c, Tally& t)
{
    const long long layers = c.value ("num_layers", 0LL), in = c.value ("input_size", 0LL);
    const long long h = c.value ("hidden_size", 0LL), outs = c.value ("out_channels", 1LL);
    if (layers < 1 || in < 1 || h < 1 || outs < 1) damaged();
    if (layers > 64 || in > 256 || h > 4096 || outs > 256) tooLarge();
    for (long long i = 0; i < layers; ++i)
    {
        t.layer();
        t.add (4 * h * ((i == 0 ? in : h) + h) + 4 * h + 2 * h);
    }
    t.add (outs * h + outs);
}

void countConvNet (const nlohmann::json& config, Tally& t)
{
    const nam::convnet::ConvNetConfig c = nam::convnet::parse_config_json (config);
    if (c.dilations.empty()) damaged(); // the third-party code takes the largest of them
    for (size_t i = 0; i < c.dilations.size(); ++i)
    {
        t.layer();
        if (c.dilations[i] < 1) damaged();
        conv (t, i == 0 ? c.in_channels : c.channels, c.channels, 2, ! c.batchnorm, c.groups);
        if (c.batchnorm) t.add (4LL * c.channels + 1);
        t.keeps ((long long) c.dilations[i] * c.channels);
    }
    if (c.out_channels < 1) damaged();
    t.add ((long long) c.out_channels * c.channels + c.out_channels);
}

void countLinear (const nlohmann::json& c, Tally& t)
{
    const long long reach = c.at ("receptive_field").get<long long>();
    const bool bias = c.at ("bias").get<bool>();
    const long long in = c.value ("in_channels", 1LL), out = c.value ("out_channels", 1LL);
    if (reach < 1 || in < 1 || out < 1) damaged();
    if (in != out && in != 1 && out != 1) damaged();
    const long long kernels = in == out ? 1 : std::max (in, out);
    t.add (reach * kernels + (bias ? (in == out ? 1 : out) : 0));
    t.keeps (reach * std::max (in, out));
}

bool slimmable (const nlohmann::json& config)
{
    const auto layers = config.find ("layers");
    if (layers == config.end() || ! layers->is_array()) return false;
    for (const auto& each : *layers)
    {
        if (! each.is_object()) damaged();
        const auto slim = each.find ("slimmable");
        if (slim != each.end() && slim->is_object() && slim->value ("method", std::string()) == "slice_channels_uniform")
            return true;
    }
    return false;
}

// The three ways the third-party code builds a WaveNet (plain, its fixed-shape fast path, and
// the kind that can be made narrower) all read the same list in the same order, so one count
// serves them: it follows LayerArray, Layer and Head in wavenet/model.cpp and detail.h.
void countWaveNet (const nlohmann::json& config, double fileRate, int depth, Tally& t)
{
    if (! config.is_object()) damaged();
    const bool slim = slimmable (config);
    const nlohmann::json& model = slim && config.contains ("model") ? config["model"] : config;
    if (! model.is_object()) damaged();
    const auto layers = model.find ("layers");
    if (layers == model.end() || ! layers->is_array() || layers->empty()) damaged();
    for (const auto& each : *layers)
        if (! each.is_object()) damaged();

    // The conditioning model has its own list, and the parser below builds it: counted first.
    const auto inside = model.find ("condition_dsp");
    if (inside != model.end() && ! inside->is_null()) countModel (*inside, nullptr, depth + 1, t);

    const nam::wavenet::WaveNetConfig wc = nam::wavenet::parse_config_json (model, fileRate);
    for (const auto& p : wc.layer_array_params)
    {
        conv (t, p.input_size, p.channels, 1, false, 1);
        if (p.bottleneck < 1 || p.condition_size < 1 || p.head_size < 1 || p.head_dilation < 1) damaged();
        for (size_t l = 0; l < p.dilations.size(); ++l)
        {
            t.layer();
            const long long taps = p.kernel_sizes[l], inner = p.bottleneck;
            const long long wide = p.gating_modes[l] != nam::wavenet::GatingMode::NONE ? 2 * inner : inner;
            if (p.dilations[l] < 1 || taps < 1) damaged();
            t.keeps ((taps - 1) * p.dilations[l] * p.channels);
            conv (t, p.channels, wide, taps, true, p.groups_input);
            conv (t, p.condition_size, wide, 1, false, p.groups_input_mixin);
            if (p.layer1x1_params.active) conv (t, inner, p.channels, 1, true, p.layer1x1_params.groups);
            if (p.head1x1_params.active)
                conv (t, inner, p.head1x1_params.out_channels, 1, true, p.head1x1_params.groups);
            film (t, p.conv_pre_film_params, p.condition_size, p.channels);
            film (t, p.conv_post_film_params, p.condition_size, wide);
            film (t, p.input_mixin_pre_film_params, p.condition_size, p.condition_size);
            film (t, p.input_mixin_post_film_params, p.condition_size, wide);
            film (t, p.activation_pre_film_params, p.condition_size, wide);
            film (t, p.activation_post_film_params, p.condition_size, inner);
            if (p.layer1x1_params.active) film (t, p._layer1x1_post_film_params, p.condition_size, p.channels);
            if (p.head1x1_params.active)
                film (t, p.head1x1_post_film_params, p.condition_size, p.head1x1_params.out_channels);
        }
        const long long headIn = p.head1x1_params.active ? p.head1x1_params.out_channels : p.bottleneck;
        t.keeps ((long long) (p.head_kernel_size - 1) * p.head_dilation * headIn);
        conv (t, headIn, p.head_size, p.head_kernel_size, p.head_bias, 1);
    }
    if (wc.with_head)
    {
        if (! wc.head_params.has_value()) damaged();
        const auto& head = *wc.head_params;
        long long in = head.in_channels;
        for (size_t i = 0; i < head.kernel_sizes.size(); ++i)
        {
            t.layer();
            const long long out = i + 1 == head.kernel_sizes.size() ? head.out_channels : head.channels;
            conv (t, in, out, head.kernel_sizes[i], true, 1);
            t.keeps ((long long) head.kernel_sizes[i] * in);
            in = out;
        }
    }
    t.add (1); // the last value on the list is the output scale
}

void countInside (const nlohmann::json& list, int depth, Tally& t)
{
    if (! list.is_array() || list.empty()) damaged();
    if (list.size() > (size_t) kMostInside) tooLarge();
}

// One whole model: its kind, its description, its list. `given` is the length of the list for
// the outermost model (handed over apart from the text); a model inside carries its own.
void countModel (const nlohmann::json& model, const long long* given, int depth, Tally& outer)
{
    if (depth > kMostDepth) tooLarge();
    if (! model.is_object()) damaged();
    for (const char* key : { "version", "architecture", "config" })
        if (model.find (key) == model.end()) damaged();
    if (! model["architecture"].is_string() || ! model["version"].is_string()) damaged();
    const std::string kind = model["architecture"].get<std::string>();
    const nlohmann::json& config = model["config"];
    if (! config.is_object()) damaged();

    long long has = 0;
    if (given != nullptr)
        has = *given;
    else
    {
        const auto list = model.find ("weights");
        if (list == model.end() || ! list->is_array()) damaged();
        if (list->size() > (size_t) kMostWeights) tooLarge();
        for (const auto& each : *list)
            if (! each.is_number()) damaged();
        has = (long long) list->size();
    }

    Tally t;
    t.all = outer.all;
    t.history = outer.history;
    t.layers = outer.layers;

    if (kind == "LSTM")
        countLstm (config, t);
    else if (kind == "ConvNet")
        countConvNet (config, t);
    else if (kind == "Linear")
        countLinear (config, t);
    else if (kind == "WaveNet")
    {
        const auto rate = model.find ("sample_rate");
        countWaveNet (config, rate != model.end() ? rate->get<double>() : -1.0, depth, t);
    }
    else if (kind == "SlimmableContainer")
    {
        // Has no weights of its own; what is on its list is never read.
        const auto inside = config.find ("submodels");
        if (inside == config.end()) damaged();
        countInside (*inside, depth, t);
        for (const auto& each : *inside)
        {
            if (! each.is_object() || each.find ("model") == each.end()) damaged();
            countModel (each["model"], nullptr, depth + 1, t);
        }
        return;
    }
    else if (kind == "Sequential")
    {
        const auto inside = config.find ("models");
        if (inside == config.end()) damaged();
        countInside (*inside, depth, t);
        for (const auto& each : *inside) countModel (each, nullptr, depth + 1, t);
        if (has != 0) damaged();
        return;
    }
    else
        throw Refused { "This kind of amp model is not supported (" + detail (kind.c_str()) + ")." };

    if (t.weights != has)
        throw Refused { "This amp model file is damaged: it has " + std::to_string (has) + " weights where its description needs "
                        + std::to_string (t.weights) + "." };
}

// A network from the kept description. Throws what the third-party code throws.
std::unique_ptr<nam::DSP> raw (const nam::dspData& kept)
{
    nam::dspData data = kept; // the third-party code may take the weights out of what it is given
    nam::DspLoadOptions options;
    options.prewarm = false; // never inside the constructor; done in ready() when asked for
    return nam::get_dsp (data, options);
}

// Every copy of a model starts from here, so two of them play the same samples.
void ready (nam::DSP& dsp, double sampleRate, bool prewarm)
{
    dsp.SetPrewarmOnReset (false);
    dsp.Reset (sampleRate, kModelChunk);
    if (prewarm) dsp.prewarm();
    // One chunk of silence, so a model that cannot run fails here and not while playing.
    // A model built without prewarm is warmed with silence by the effect anyway.
    float in[kModelChunk] = {}, out[kModelChunk] = {};
    float* ins[1] = { in };
    float* outs[1] = { out };
    dsp.process (ins, outs, kModelChunk);
}

// Throws what the third-party code throws; the callers catch.
Loaded* make (const nlohmann::json& file, std::vector<float>&& weights, double sampleRate, bool prewarm,
              char* message, int room)
{
    if (! file.is_object())
    {
        say (message, room, "This is not an amp model file.");
        return nullptr;
    }
    for (const char* key : { "version", "architecture", "config" })
        if (file.find (key) == file.end())
        {
            say (message, room, std::string ("This is not an amp model file: it has no \"") + key + "\".");
            return nullptr;
        }
    if (! file["version"].is_string() || ! file["architecture"].is_string())
    {
        say (message, room, "This is not an amp model file: its version or kind is not text.");
        return nullptr;
    }
    const std::string version = file["version"].get<std::string>();
    const std::string kind = file["architecture"].get<std::string>();
    bool versionReadable = true;
    try
    {
        versionReadable = nam::is_version_supported (version) != nam::Supported::NO;
    }
    catch (const std::exception&)
    {
        versionReadable = false;
    }
    if (! versionReadable)
    {
        say (message, room, "This amp model was made for a version this app cannot play (" + detail (version.c_str()) + ").");
        return nullptr;
    }
    if (! nam::ConfigParserRegistry::instance().has (kind))
    {
        say (message, room, "This kind of amp model is not supported (" + detail (kind.c_str()) + ").");
        return nullptr;
    }

    Plausible size;
    size.walk (file["config"], "config", 0);
    if (! size.ok)
    {
        say (message, room, "This amp model is larger than this app can play.");
        return nullptr;
    }

    // Nothing is built from a list of the wrong length (see countModel above).
    {
        long long all = 0, history = 0;
        int layers = 0;
        Tally whole;
        whole.all = &all;
        whole.history = &history;
        whole.layers = &layers;
        const long long given = (long long) weights.size();
        countModel (file, &given, 0, whole);
    }

    nam::dspData data;
    data.version = version;
    data.architecture = kind;
    data.config = file["config"];
    data.metadata = file.value ("metadata", nlohmann::json());
    data.weights = std::move (weights);
    data.expected_sample_rate = nam::get_sample_rate_from_nam_file (file);
    const int count = (int) data.weights.size();

    std::unique_ptr<Loaded> loaded (new Loaded());
    loaded->data = std::move (data);
    loaded->sampleRate = sampleRate;
    loaded->prewarm = prewarm;

    std::unique_ptr<nam::DSP> dsp = raw (loaded->data);
    if (dsp == nullptr)
    {
        say (message, room, "This amp model could not be loaded.");
        return nullptr;
    }
    if (dsp->NumInputChannels() != 1 || dsp->NumOutputChannels() != 1)
    {
        say (message, room, "This amp model has " + std::to_string (dsp->NumInputChannels()) + " inputs and "
                                + std::to_string (dsp->NumOutputChannels()) + " outputs. Only models with one of each can be played.");
        return nullptr;
    }
    ready (*dsp, sampleRate, prewarm);

    loaded->facts.modelRate = dsp->GetExpectedSampleRate();
    loaded->facts.anyRate = dsp->SupportsArbitrarySampleRate();
    loaded->facts.warmSamples = std::max (0, dsp->GetPrewarmSamples());
    loaded->facts.weights = count;
    loaded->facts.hasLoudness = dsp->HasLoudness();
    loaded->facts.loudnessDb = loaded->facts.hasLoudness ? dsp->GetLoudness() : 0.0;
    loaded->facts.warmed = prewarm;
    loaded->dsp = std::move (dsp);

    // Built with prewarm on means built with time to spare: the untouched copy is made now.
    if (prewarm)
    {
        loaded->spare = raw (loaded->data);
        if (loaded->spare != nullptr)
        {
            ready (*loaded->spare, sampleRate, prewarm);
            loaded->spareFresh.store (true, std::memory_order_release);
        }
    }
    return loaded.release();
}

template <typename Build>
Loaded* guarded (char* message, int room, Build&& build)
{
    say (message, room, "");
    try
    {
        return build();
    }
    catch (const Refused& refused)
    {
        say (message, room, refused.text);
    }
    catch (const JsonFault&)
    {
        say (message, room, "This amp model file is damaged: one of its values is missing or is not what it should be.");
    }
    catch (const nlohmann::json::parse_error&)
    {
        say (message, room, "This is not an amp model file: it could not be read.");
    }
    catch (const nlohmann::json::exception& e)
    {
        // The reader's own wording is for programmers; the person gets a plain sentence.
        (void) e;
        say (message, room, "This amp model file is damaged: one of its values is missing or is not what it should be.");
    }
    catch (const std::bad_alloc&)
    {
        say (message, room, "This amp model is too big to load.");
    }
    catch (const std::exception& e)
    {
        // The third-party code's own wording is for programmers; the person gets a plain sentence.
        (void) e;
        say (message, room, "This amp model cannot be played: its description asks for something this app does not have.");
    }
    catch (...)
    {
        say (message, room, "This amp model could not be loaded.");
    }
    return nullptr;
}
} // namespace

Loaded* modelLoad (const char* bytes, int length, double sampleRate, bool prewarm, char* message, int room)
{
    return guarded (message, room, [&]() -> Loaded* {
        if (bytes == nullptr || length <= 0)
        {
            say (message, room, "This file is empty.");
            return nullptr;
        }
        if (length > kMostBytes)
        {
            say (message, room, "This file is too big to be an amp model.");
            return nullptr;
        }
        const nlohmann::json file = nlohmann::json::parse (bytes, bytes + length);
        if (! file.is_object() || file.find ("weights") == file.end() || ! file["weights"].is_array())
        {
            say (message, room, "This is not an amp model file: it has no \"weights\".");
            return nullptr;
        }
        if ((int) file["weights"].size() > kMostWeights)
        {
            say (message, room, "This amp model is too big to load.");
            return nullptr;
        }
        std::vector<float> weights = file["weights"].get<std::vector<float>>();
        return make (file, std::move (weights), sampleRate, prewarm, message, room);
    });
}

Loaded* modelBuild (const char* head, int headLength, const float* weights, int count, double sampleRate,
                    bool prewarm, char* message, int room)
{
    return guarded (message, room, [&]() -> Loaded* {
        if (head == nullptr || headLength <= 0 || count < 0 || (count > 0 && weights == nullptr))
        {
            say (message, room, "This file is empty.");
            return nullptr;
        }
        if (headLength > kMostBytes || count > kMostWeights)
        {
            say (message, room, "This amp model is too big to load.");
            return nullptr;
        }
        const nlohmann::json file = nlohmann::json::parse (head, head + headLength);
        std::vector<float> copy (weights, weights + count);
        return make (file, std::move (copy), sampleRate, prewarm, message, room);
    });
}

void modelFree (Loaded* model)
{
    delete model;
}

const ModelFacts& modelFacts (const Loaded* model) noexcept
{
    static const ModelFacts none;
    return model != nullptr ? model->facts : none;
}

bool modelRun (Loaded* model, const float* in, float* out, int n) noexcept
{
    try
    {
        float* ins[1] = { const_cast<float*> (in) };
        float* outs[1] = { out };
        model->dsp->process (ins, outs, n);
        return true;
    }
    catch (...)
    {
        std::memset (out, 0, sizeof (float) * (size_t) n);
        return false;
    }
}

bool modelTakeSpare (Loaded* model) noexcept
{
    if (! model->spareFresh.load (std::memory_order_acquire)) return false;
    model->dsp.swap (model->spare); // two pointers change places; nothing is allocated or freed
    model->spareFresh.store (false, std::memory_order_release);
    return true;
}

bool modelHasSpare (const Loaded* model) noexcept
{
    return model != nullptr && model->spareFresh.load (std::memory_order_acquire);
}

bool modelRefresh (Loaded* model, char* message, int room)
{
    say (message, room, "");
    if (model == nullptr) return false;
    // While the flag is down the audio thread does not touch `spare`, so it is ours to replace.
    if (model->spareFresh.load (std::memory_order_acquire)) return true;
    try
    {
        std::unique_ptr<nam::DSP> made = raw (model->data);
        if (made != nullptr)
        {
            ready (*made, model->sampleRate, model->prewarm);
            model->spare = std::move (made); // frees the copy that was played
            model->spareFresh.store (true, std::memory_order_release);
            return true;
        }
    }
    catch (...)
    {
    }
    say (message, room, "This amp model could not be made ready again.");
    return false;
}

bool modelClear (Loaded* model) noexcept
{
    try
    {
        model->dsp->Reset (model->sampleRate, kModelChunk);
        float in[kModelChunk] = {}, out[kModelChunk] = {};
        float* ins[1] = { in };
        float* outs[1] = { out };
        model->dsp->process (ins, outs, kModelChunk);
        return true;
    }
    catch (...)
    {
        return false;
    }
}
} // namespace satamp
