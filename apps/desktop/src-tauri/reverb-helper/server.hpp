#pragma once
#include <filesystem>
#include <string>
int serve(const std::filesystem::path &model, const std::filesystem::path &output, const std::string &voice);
