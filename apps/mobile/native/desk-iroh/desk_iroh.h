// C ABI of libdesk_iroh.a (see src/lib.rs). All calls block; call off the UI thread.
// Strings returned must be released with desk_iroh_free_string.
#ifndef DESK_IROH_H
#define DESK_IROH_H
#include <stdbool.h>
#ifdef __cplusplus
extern "C" {
#endif
typedef struct DeskIrohClient DeskIrohClient;
#ifdef __ANDROID__
// Once in a process, before desk_iroh_connect. Without it iroh panics and the app ends.
void desk_iroh_android_init(void *java_vm, void *application_context);
#endif
char *desk_iroh_generate_key(void);
char *desk_iroh_public_id(const char *secret_hex, char **err);
DeskIrohClient *desk_iroh_connect(const char *secret_hex, const char *node, const char *relay, const char *addrs, char **err);
char *desk_iroh_request(DeskIrohClient *client, const char *json, char **err);
// Hangs up until the next request, which dials again. False when a request is on its way.
bool desk_iroh_sleep(DeskIrohClient *client);
void desk_iroh_close(DeskIrohClient *client);
// Wake-on-LAN for `mac`, to comma-separated IPv4 addresses. Needs no client.
bool desk_iroh_wake(const char *mac, const char *targets, char **err);
void desk_iroh_free_string(char *s);
#ifdef __cplusplus
}
#endif
#endif
