// Adapted from llama.cpp tools/tts/tts.cpp at the pinned revision.
// Copyright (c) 2023-2026 The ggml authors. MIT; see THIRD_PARTY_NOTICES.md.
#include "runtime.hpp"
#include "arg.h"
#include "chat.h"
#include "common.h"
#include "sampling.h"
#include "log.h"
#include "llama.h"
#include "mtmd.h"
#include "mtmd-helper.h"
#include <mutex>
#include <stdexcept>

struct ReverbRuntime::State {
    common_params params;
    common_init_result_ptr backbone;
    mtmd::context_ptr codec;
    mtmd::bitmap_ptr speaker;
    common_chat_templates_ptr templates;
};

ReverbRuntime::ReverbRuntime(const std::filesystem::path &directory, const std::string &voice) : state(new State) {
    for (const auto &name : { "Reverb-TTS-Q8_0.gguf", "mmproj-Reverb-TTS-F16.gguf" }) {
        if (!std::filesystem::is_regular_file(std::filesystem::symlink_status(directory / name)))
            throw std::runtime_error("Brak pełnego modelu Reverb i dekodera audio");
    }
    static std::once_flag initialized;
    std::call_once(initialized, [] { common_init(); llama_backend_init(); mtmd_helper_log_set(common_log_default_callback, nullptr); });
    std::vector<std::string> arguments = { "desk-reverb", "-m", (directory / "Reverb-TTS-Q8_0.gguf").string(),
        "--mmproj", (directory / "mmproj-Reverb-TTS-F16.gguf").string(), "--tts-lang", "pl", "--tts-voice", voice,
        "-t", "4", "-ngl", "99", "-n", "1500", "--seed", "42" };
    std::vector<char *> argv;
    for (auto &arg : arguments) argv.push_back(arg.data());
    if (!common_params_parse(static_cast<int>(argv.size()), argv.data(), state->params, LLAMA_EXAMPLE_TTS))
        throw std::runtime_error("Nieprawidłowa konfiguracja lokalnego Reverb");
    state->params.embedding = true;
    state->backbone = common_init_from_params(state->params);
    auto model = state->backbone->model();
    if (!model || !state->backbone->context()) throw std::runtime_error("Nie udało się wczytać modelu Reverb");
    auto config = mtmd_context_params_default();
    config.use_gpu = true;
    config.n_threads = 4;
    state->codec.reset(mtmd_init_from_file(state->params.mmproj.path.c_str(), model, config));
    if (!state->codec || mtmd_gen_audio_get_info(state->codec.get()).type == MTMD_GEN_AUDIO_TYPE_NONE)
        throw std::runtime_error("Nie udało się wczytać dekodera audio Reverb");
    state->speaker.reset(mtmd_gen_audio_get_voice(state->codec.get(), voice.c_str()));
    if (!state->speaker) throw std::runtime_error("Brak wybranego polskiego głosu Reverb");
    state->templates = common_chat_templates_init(model, "");
}

ReverbRuntime::~ReverbRuntime() = default;

std::vector<char> ReverbRuntime::render(const std::string &text, const std::function<bool()> &cancelled) {
    auto context = state->backbone->context();
    auto sampler = state->backbone->sampler(0);
    llama_memory_clear(llama_get_memory(context), true);
    common_sampler_reset(sampler);
    std::string prompt = common_chat_get_tts_prompt(state->templates.get(), text, "pl", state->params.tts_voice,
        [&](const std::string &word) { char out[512]; return mtmd_gen_audio_g2p(state->codec.get(), word.c_str(), out, sizeof(out)) > 0 ? std::string(out) : std::string(); });
    if (prompt.empty()) prompt = text;
    mtmd_helper::gen_audio generator;
    generator.init(context, state->codec.get());
    if (!generator.valid()) throw std::runtime_error("Nie udało się przygotować generowania głosu");
    auto input = mtmd_helper_gen_audio_inp_default();
    input.prompt = prompt.c_str(); input.prompt_len = prompt.size(); input.lang = "pl";
    input.speaker_ref = state->speaker.get(); input.seed = 42;
    if (cancelled()) return {};
    if (generator.set_input(&input) != 0) throw std::runtime_error("Nie udało się przygotować tekstu Reverb");
    for (;;) {
        if (cancelled()) return {};
        auto result = generator.step_prompt(llama_n_batch(context));
        if (result < 0) throw std::runtime_error("Reverb nie odczytał tekstu");
        if (result == 0) break;
    }
    auto sample = [&]() { auto token = common_sampler_sample(sampler, context, -1); common_sampler_accept(sampler, token, true); return token; };
    auto token = sample();
    const float *hidden = llama_get_embeddings_ith(context, -1);
    bool stop = false;
    for (int frames = 0; !stop && frames < generator.max_frames(1500); ++frames) {
        if (cancelled()) return {};
        const float *next = nullptr;
        if (generator.step_gen(token, hidden, &next, &stop) != 0) throw std::runtime_error("Reverb przerwał generowanie audio");
        if (!next) break;
        hidden = next; token = sample();
    }
    if (cancelled()) return {};
    int32_t rate = 0; const char *data = nullptr; size_t length = 0;
    if (generator.get_output(&rate, &data, &length) != 0 || !data || length < 1000 || length > 64 * 1024 * 1024)
        throw std::runtime_error("Reverb nie utworzył poprawnego nagrania");
    if (cancelled()) return {};
    return { data, data + length };
}
