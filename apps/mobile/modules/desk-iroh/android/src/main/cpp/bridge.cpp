#include <jni.h>
#include <cstdint>
#include <cstring>
#include <memory>
#include <stdexcept>
#include <string>
#include "desk_iroh.h"

namespace {
using OwnedString = std::unique_ptr<char, decltype(&desk_iroh_free_string)>;
constexpr jsize MAX_BYTES = 1024 * 1024;

std::string bytes(JNIEnv *env, jbyteArray input) {
  if (!input) throw std::invalid_argument("missing argument");
  const auto size = env->GetArrayLength(input);
  if (size > MAX_BYTES) throw std::invalid_argument("request too large");
  std::string result(static_cast<size_t>(size), '\0');
  if (size) env->GetByteArrayRegion(input, 0, size, reinterpret_cast<jbyte *>(result.data()));
  if (env->ExceptionCheck()) throw std::runtime_error("could not read request");
  if (result.find('\0') != std::string::npos) throw std::invalid_argument("NUL in argument");
  return result;
}

void fail(JNIEnv *env, const char *reason) {
  if (env->ExceptionCheck()) return;
  auto type = env->FindClass("java/lang/IllegalStateException");
  if (type) env->ThrowNew(type, reason);
}

jbyteArray output(JNIEnv *env, char *value, char *error) {
  OwnedString result(value, desk_iroh_free_string), err(error, desk_iroh_free_string);
  if (!result) { fail(env, err ? err.get() : "native transport error"); return nullptr; }
  const auto size = std::strlen(result.get());
  if (size > static_cast<size_t>(MAX_BYTES)) { fail(env, "response too large"); return nullptr; }
  auto out = env->NewByteArray(static_cast<jsize>(size));
  if (out) env->SetByteArrayRegion(out, 0, static_cast<jsize>(size), reinterpret_cast<const jbyte *>(result.get()));
  return out;
}
}

extern "C" JNIEXPORT void JNICALL
Java_expo_modules_deskiroh_NativeBridge_install(JNIEnv *env, jobject, jobject context) {
  JavaVM *vm = nullptr;
  if (env->GetJavaVM(&vm) != JNI_OK) { fail(env, "no JavaVM"); return; }
  // Never released: iroh keeps using the context until the process ends.
  auto global = env->NewGlobalRef(context);
  if (!global) { fail(env, "no application context"); return; }
  desk_iroh_android_init(vm, global);
}

extern "C" JNIEXPORT jbyteArray JNICALL
Java_expo_modules_deskiroh_NativeBridge_generateSecretKey(JNIEnv *env, jobject) {
  return output(env, desk_iroh_generate_key(), nullptr);
}

extern "C" JNIEXPORT jbyteArray JNICALL
Java_expo_modules_deskiroh_NativeBridge_publicId(JNIEnv *env, jobject, jbyteArray secret) {
  try {
    auto key = bytes(env, secret);
    char *error = nullptr;
    auto result = desk_iroh_public_id(key.c_str(), &error);
    return output(env, result, error);
  } catch (const std::exception &e) { fail(env, e.what()); return nullptr; }
}

extern "C" JNIEXPORT jlong JNICALL
Java_expo_modules_deskiroh_NativeBridge_connect(JNIEnv *env, jobject, jbyteArray secret, jbyteArray node,
                                              jbyteArray relay, jbyteArray addrs) {
  try {
    auto key = bytes(env, secret), peer = bytes(env, node), direct = bytes(env, addrs);
    auto relayUrl = relay ? bytes(env, relay) : std::string();
    char *error = nullptr;
    auto client = desk_iroh_connect(key.c_str(), peer.c_str(), relay ? relayUrl.c_str() : nullptr, direct.c_str(), &error);
    OwnedString err(error, desk_iroh_free_string);
    if (!client) { fail(env, err ? err.get() : "connect failed"); return 0; }
    return static_cast<jlong>(reinterpret_cast<intptr_t>(client));
  } catch (const std::exception &e) { fail(env, e.what()); return 0; }
}

extern "C" JNIEXPORT jbyteArray JNICALL
Java_expo_modules_deskiroh_NativeBridge_request(JNIEnv *env, jobject, jlong pointer, jbyteArray json) {
  try {
    auto request = bytes(env, json);
    char *error = nullptr;
    auto result = desk_iroh_request(reinterpret_cast<DeskIrohClient *>(static_cast<intptr_t>(pointer)), request.c_str(), &error);
    return output(env, result, error);
  } catch (const std::exception &e) { fail(env, e.what()); return nullptr; }
}

extern "C" JNIEXPORT void JNICALL
Java_expo_modules_deskiroh_NativeBridge_wake(JNIEnv *env, jobject, jbyteArray mac, jbyteArray targets) {
  try {
    auto address = bytes(env, mac), hosts = bytes(env, targets);
    char *error = nullptr;
    const bool sent = desk_iroh_wake(address.c_str(), hosts.c_str(), &error);
    OwnedString err(error, desk_iroh_free_string);
    if (!sent) fail(env, err ? err.get() : "wake failed");
  } catch (const std::exception &e) { fail(env, e.what()); }
}

extern "C" JNIEXPORT jboolean JNICALL
Java_expo_modules_deskiroh_NativeBridge_sleep(JNIEnv *, jobject, jlong pointer) {
  return desk_iroh_sleep(reinterpret_cast<DeskIrohClient *>(static_cast<intptr_t>(pointer))) ? JNI_TRUE : JNI_FALSE;
}

extern "C" JNIEXPORT void JNICALL
Java_expo_modules_deskiroh_NativeBridge_close(JNIEnv *, jobject, jlong pointer) {
  desk_iroh_close(reinterpret_cast<DeskIrohClient *>(static_cast<intptr_t>(pointer)));
}
