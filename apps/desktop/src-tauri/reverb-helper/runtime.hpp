#pragma once
#include <filesystem>
#include <functional>
#include <memory>
#include <string>
#include <vector>

// Reuses the pinned upstream TTS pipeline; keeps model/codec allocations warm.
class ReverbRuntime {
    struct State;
    std::unique_ptr<State> state;
public:
    ReverbRuntime(const std::filesystem::path &directory, const std::string &voice);
    ~ReverbRuntime();
    std::vector<char> render(const std::string &text, const std::function<bool()> &cancelled);
};
