// Synthetic C ABI for testing the JNI boundary, not a network transport.
#include <cstdlib>
#include <cstring>
#include "desk_iroh.h"
struct DeskIrohClient { int unused; };
extern "C" char *desk_iroh_generate_key() { return strdup("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"); }
extern "C" char *desk_iroh_public_id(const char *key, char **error) {
  if (std::strlen(key) != 64) { *error = strdup("bad secret key"); return nullptr; }
  return strdup("fixture-public-id");
}
extern "C" DeskIrohClient *desk_iroh_connect(const char *, const char *, const char *, const char *, char **) {
  return new DeskIrohClient{};
}
extern "C" char *desk_iroh_request(DeskIrohClient *client, const char *json, char **error) {
  if (!client) { *error = strdup("not connected"); return nullptr; }
  return strdup(json);
}
extern "C" bool desk_iroh_wake(const char *, const char *, char **) { return true; }
extern "C" bool desk_iroh_sleep(DeskIrohClient *client) { return client != nullptr; }
extern "C" void desk_iroh_close(DeskIrohClient *client) { delete client; }
extern "C" void desk_iroh_free_string(char *text) { free(text); }
