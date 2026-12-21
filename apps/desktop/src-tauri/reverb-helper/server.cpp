#include "server.hpp"
#include "runtime.hpp"
#include "nlohmann/json.hpp"
#include <atomic>
#include <condition_variable>
#include <deque>
#include <fstream>
#include <iostream>
#include <mutex>
#include <thread>

using json = nlohmann::json;

int serve(const std::filesystem::path &model, const std::filesystem::path &output, const std::string &voice) {
    if (!output.is_absolute() || !std::filesystem::is_directory(std::filesystem::symlink_status(output)))
        throw std::runtime_error("Brak prywatnego katalogu audio");
    struct Request { uint64_t id; uint64_t epoch; std::string text; };
    std::mutex mutex, writing;
    std::condition_variable changed;
    std::deque<Request> requests;
    std::atomic<uint64_t> epoch{0};
    std::atomic<bool> closing{false};
    bool unload = false;
    auto emit = [&](json message) { std::lock_guard lock(writing); std::cout << message.dump() << std::endl; };
    std::thread worker([&] {
        std::unique_ptr<ReverbRuntime> runtime;
        for (;;) {
            Request request;
            {
                std::unique_lock lock(mutex);
                changed.wait(lock, [&] { return closing || unload || !requests.empty(); });
                if (closing) return;
                if (unload && requests.empty()) { runtime.reset(); unload = false; emit({{"id", 0}, {"state", "unloaded"}}); continue; }
                unload = false;
                request = std::move(requests.front()); requests.pop_front();
            }
            auto cancelled = [&] { return closing || epoch != request.epoch; };
            try {
                if (!runtime) runtime = std::make_unique<ReverbRuntime>(model, voice);
                auto bytes = runtime->render(request.text, cancelled);
                if (cancelled() || bytes.empty()) { emit({{"id", request.id}, {"state", "cancelled"}}); continue; }
                const auto path = output / (std::to_string(request.id) + ".wav");
                if (std::filesystem::exists(path)) throw std::runtime_error("Plik audio już istnieje");
                std::ofstream file(path, std::ios::binary);
                file.write(bytes.data(), bytes.size()); file.close();
                if (!file) throw std::runtime_error("Nie udało się zapisać audio Reverb");
                if (cancelled()) { std::filesystem::remove(path); emit({{"id", request.id}, {"state", "cancelled"}}); }
                else emit({{"id", request.id}, {"state", "ready"}, {"file", path.filename().string()}});
            } catch (const std::exception &error) {
                runtime.reset();
                emit({{"id", request.id}, {"state", cancelled() ? "cancelled" : "error"}, {"message", error.what()}});
            }
        }
    });
    int result = 0;
    try {
        // Bound each frame before parsing; no paths, commands or remote URIs in this protocol.
        std::string line; char byte;
        while (std::cin.get(byte)) {
            if (byte != '\n') {
                if (line.size() >= 16384) throw std::runtime_error("Za długa wiadomość pomocnika głosu");
                line.push_back(byte); continue;
            }
            auto message = json::parse(line); line.clear();
            const auto operation = message.at("op").get<std::string>();
            std::lock_guard lock(mutex);
            if (operation == "cancel") { ++epoch; requests.clear(); }
            else if (operation == "unload") { unload = true; }
            else if (operation == "speak") {
                const auto id = message.at("id").get<uint64_t>();
                auto text = message.at("text").get<std::string>();
                if (id == 0 || text.empty() || text.size() > 8000 || text.find('\0') != std::string::npos || requests.size() >= 4)
                    throw std::runtime_error("Nieprawidłowa wiadomość pomocnika głosu");
                requests.push_back({id, epoch.load(), std::move(text)});
            } else throw std::runtime_error("Nieznana wiadomość pomocnika głosu");
            changed.notify_one();
        }
    } catch (const std::exception &error) { std::cerr << error.what() << '\n'; result = 1; }
    closing = true; ++epoch; changed.notify_one(); worker.join();
    return result;
}
