// Bounded stdin adapter for the pinned upstream Reverb inference runner.
// Models are local verified files. This interface cannot download or clone a voice.
#include <array>
#include <cerrno>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <stdexcept>
#include <string>
#include <vector>
#include <spawn.h>
#include <sys/wait.h>
#include <unistd.h>
#include "runtime.hpp"
#include "server.hpp"

extern char **environ;
extern const char *LICENSES[];

namespace {
struct Options {
    std::filesystem::path model;
    std::filesystem::path output;
    std::string voice = "pl_male_standard";
    bool stdin_text = false;
    bool server = false;
    std::filesystem::path output_dir;
};

Options parse(int argc, char **argv) {
    Options out;
    for (int i = 1; i < argc; ++i) {
        const std::string key = argv[i];
        if (key == "--stdin") { out.stdin_text = true; continue; }
        if (key == "--serve") { out.server = true; continue; }
        if (i + 1 == argc) throw std::runtime_error("Brak wartości argumentu");
        const std::string value = argv[++i];
        if (key == "--model-dir") out.model = value;
        else if (key == "--output") out.output = value;
        else if (key == "--output-dir") out.output_dir = value;
        else if (key == "--language" && value == "pl") {}
        else if (key == "--voice" && (value == "pl_male_standard" || value == "pl_female_standard")) out.voice = value;
        else throw std::runtime_error("Nieobsługiwany argument pomocnika głosu");
    }
    if ((!out.stdin_text && !out.server) || !out.model.is_absolute())
        throw std::runtime_error("Wymagane --stdin i bezwzględny --model-dir");
    if (!out.output.empty() && !out.output.is_absolute())
        throw std::runtime_error("Ścieżka WAV musi być bezwzględna");
    return out;
}

struct TemporaryAudio {
    std::filesystem::path dir;
    ~TemporaryAudio() { if (!dir.empty()) { std::error_code e; std::filesystem::remove_all(dir, e); } }
};

void verify_wav(const std::filesystem::path &path) {
    std::ifstream input(path, std::ios::binary);
    std::array<char, 12> header{};
    input.read(header.data(), header.size());
    if (!input || std::string(header.data(), 4) != "RIFF" ||
        std::string(header.data() + 8, 4) != "WAVE" || std::filesystem::file_size(path) < 1000)
        throw std::runtime_error("Silnik nie utworzył poprawnego nagrania WAV");
}

int play(const std::filesystem::path &file) {
    // Audio playback only: no system speech synthesis or shell interpolation.
    std::string filename = file.string();
    char program[] = "/usr/bin/afplay";
    char *args[] = { program, filename.data(), nullptr };
    pid_t pid = 0;
    if (posix_spawn(&pid, program, nullptr, nullptr, args, environ) != 0)
        throw std::runtime_error("Nie udało się odtworzyć nagrania Reverb");
    int status = 0;
    while (waitpid(pid, &status, 0) < 0) { if (errno != EINTR) return 1; }
    return WIFEXITED(status) ? WEXITSTATUS(status) : 1;
}
}

int main(int argc, char **argv) {
    try {
        if (argc == 2 && std::string(argv[1]) == "--version") {
            std::cout << "desk-reverb-helper 2 (local Reverb, GGUF, Metal)\n";
            return 0;
        }
        if (argc == 2 && std::string(argv[1]) == "--license") {
            for (const char **license = LICENSES; *license; ++license) std::cout << *license << '\n';
            return 0;
        }
        const auto opts = parse(argc, argv);
        if (opts.server) return serve(opts.model, opts.output_dir, opts.voice);
        std::string text;
        char c;
        while (std::cin.get(c)) {
            if (text.size() >= 8000) throw std::runtime_error("Tekst przekracza limit ośmiu tysięcy bajtów");
            if (c == '\0') throw std::runtime_error("Nieprawidłowy tekst");
            text.push_back(c);
        }
        if (text.find_first_not_of(" \t\r\n") == std::string::npos)
            throw std::runtime_error("Brak tekstu do przeczytania");
        const auto backbone = opts.model / "Reverb-TTS-Q8_0.gguf";
        const auto codec = opts.model / "mmproj-Reverb-TTS-F16.gguf";
        for (const auto &file : {backbone, codec}) {
            if (!std::filesystem::is_regular_file(std::filesystem::symlink_status(file)))
                throw std::runtime_error("Brak pełnego modelu Reverb i dekodera audio");
        }
        TemporaryAudio temp;
        auto output = opts.output;
        if (output.empty()) {
            auto pattern = (std::filesystem::temp_directory_path() / "desk-reverb-XXXXXX").string();
            if (!mkdtemp(pattern.data())) throw std::runtime_error("Nie można utworzyć pliku audio");
            temp.dir = pattern;
            output = temp.dir / "speech.wav";
        } else if (std::filesystem::exists(output)) {
            throw std::runtime_error("Plik WAV już istnieje; nie zostanie nadpisany");
        }
        ReverbRuntime runtime(opts.model, opts.voice);
        auto bytes = runtime.render(text, [] { return false; });
        std::ofstream file(output, std::ios::binary);
        file.write(bytes.data(), bytes.size()); file.close();
        verify_wav(output);
        return opts.output.empty() ? play(output) : 0;
    } catch (const std::exception &error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
