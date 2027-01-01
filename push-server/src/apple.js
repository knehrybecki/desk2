// Notifications to Apple (APNs). The same rules as `apps/desktop/src-tauri/src/apns.rs`.
import { post } from "./http2.js";
import { NOTICES } from "./notices.js";

const encoder = new TextEncoder();
const base64url = (bytes) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");

/** The signature Apple wants with every request, made with the `.p8` key. */
export async function sign(pem, keyId, teamId, now) {
  const der = Uint8Array.from(atob(pem.replace(/-----[^-]+-----|\s/g, "")), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const part = (value) => base64url(encoder.encode(JSON.stringify(value)));
  const head = `${part({ alg: "ES256", kid: keyId })}.${part({ iss: teamId, iat: now })}`;
  return `${head}.${base64url(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, encoder.encode(head)))}`;
}

// 2197 is Apple's second port for this, meant for networks that treat 443 in their own way.
function address(env, sandbox) {
  // Only the tests set this.
  if (env.TEST_APPLE) return { host: "127.0.0.1", port: Number(env.TEST_APPLE), plain: true };
  return { host: sandbox ? "api.sandbox.push.apple.com" : "api.push.apple.com", port: 2197 };
}

/**
 * Tries Apple's server where the token worked last, then the other one.
 * Answers `{ sandbox }` (the server that took it), `{ gone: true }` or `{ failed: reason }`.
 */
export async function deliver(env, jwt, { token, kind, language, tag, reply, sandbox }, now) {
  const notice = NOTICES[kind];
  const headers = [
    ["authorization", `bearer ${jwt}`],
    ["apns-push-type", "alert"],
    ["apns-topic", env.APNS_TOPIC],
    ["apns-priority", "10"],
    // A newer one takes the place of the older only from the same computer.
    ["apns-collapse-id", tag ? `${notice.group}.${tag}` : notice.group],
    ["apns-expiration", String(now + notice.lives)],
    ["content-type", "application/json"],
  ];
  const body = JSON.stringify({
    // With a tag the phone itself writes the name of the computer over "Desk" (`native/notices` in the app).
    aps: { alert: { title: "Desk", body: notice[language] }, sound: "default", "interruption-level": "time-sensitive", ...(tag && { "mutable-content": 1 }), ...(reply && { category: "desk_message" }) },
    // expo-notifications hands the app only this part.
    body: { kind: "desk_push", ...(tag && { from: tag, what: kind }), reply },
  });
  let wrongKey = false;
  for (const server of [sandbox, !sandbox]) {
    let answer;
    try {
      answer = await post(address(env, server), `/3/device/${token}`, headers, body);
    } catch (e) {
      return { failed: `network: ${e.message}` };
    }
    if (answer.status === 200) return { sandbox: server };
    if (answer.status === 410) return { gone: true };
    let reason = "";
    try { reason = JSON.parse(answer.body).reason; } catch { /* not from Apple's application */ }
    if (reason === "BadEnvironmentKeyIdInToken") wrongKey = true;
    else if (reason !== "BadDeviceToken") return { failed: `${answer.status} ${String(reason).slice(0, 64)}` };
  }
  // A key for one server only says nothing about the token.
  return wrongKey ? { failed: "BadEnvironmentKeyIdInToken" } : { gone: true };
}
