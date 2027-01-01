// Passes generic notifications from Desk on computers to the Desk app on iPhones.
//
// A phone registers its Apple token here with a secret of its own (`owner`) and with a key for each of
// its computers. It gives that key to the computer over their paired connection. Only who has a key can
// send to the phone, and every registration ends the keys that it does not name. An older app has one key.
//
// It also takes reports of AI answers from the phone app and keeps them for 90 days for the owner of Desk.
import { DurableObject } from "cloudflare:workers";
import { deliver, sign } from "./apple.js";
import { NOTICES } from "./notices.js";

const PER_MINUTE = 30;
const PER_DAY = 500;
const DAY = 86400;
/** A phone unused for this long is forgotten. */
const FORGET = 180 * DAY;
/** Apple refuses a signature older than an hour and one renewed more often than every 20 minutes. */
const SIGNATURE_LIVES = 50 * 60;
const MAX_BODY = 2048;
/** The text of a report: at most 4000 characters of an answer, 500 of the user and a few lines around them. */
const MAX_REPORT = 6000;
const MAX_REPORT_BODY = 32 * 1024;
/** From one address, so that one sender cannot take the place of the others. */
const REPORTS_PER_ORIGIN = 50;
/** From everyone: it only keeps the storage from filling up. */
const REPORTS_PER_DAY = 2000;
/** The privacy policy of the app promises this. */
const KEEP_REPORT = 90 * DAY;
const REPORTS_PAGE = 200;

const seconds = () => Math.floor(Date.now() / 1000);
const secret = (v) => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
const appleToken = (v) => typeof v === "string" && /^[0-9a-f]{32,256}$/.test(v);
/** The same limit as `MAX_HOSTS` in the app. */
const MAX_COMPUTERS = 10;
/** A tag is random and means something only to the phone that made it. A name of a computer does not fit in here. */
const computers = (v) => Array.isArray(v) && v.length <= MAX_COMPUTERS && v.every((one) => secret(one?.key) && typeof one.tag === "string" && /^[0-9a-f]{16}$/.test(one.tag))
  && new Set(v.map((one) => one.key)).size === v.length && new Set(v.map((one) => one.tag)).size === v.length;
async function digest(text) {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** One phone, named by the digest of its token. Neither the token nor the secrets are kept, only digests. */
export class Phone extends DurableObject {
  /**
   * `key: null` takes the right to send back. `keys`: one `{ key, tag }` for each computer of a phone that has several;
   * then only they count. False when another phone holds this token.
   */
  async register(owner, key, keys = null) {
    const now = seconds();
    const old = await this.ctx.storage.get("phone");
    if (old && old.owner !== owner) return false;
    // An older app names one key and no list: whatever a newer one left behind ends with it. `key` is kept beside the
    // list only for the version of this server before it, in case somebody has to go back.
    const next = { key, keys: keys ?? [] };
    const same = old && old.key === next.key && JSON.stringify(old.keys ?? []) === JSON.stringify(next.keys);
    if (same && now - old.used < DAY) return true;
    await this.ctx.storage.put("phone", { minute: 0, inMinute: 0, day: 0, inDay: 0, ...old, owner, ...next, used: now });
    await this.ctx.storage.setAlarm((now + FORGET) * 1000);
    return true;
  }

  /** Counts one notification. `right` is "ok", "stranger" or "limit"; `tag` is what the phone calls this computer. */
  async spend(key) {
    const phone = await this.ctx.storage.get("phone");
    const listed = phone?.keys?.find((one) => one.key === key);
    if (phone?.keys?.length ? !listed : !phone?.key || phone.key !== key) return { right: "stranger" };
    const now = seconds();
    const [minute, day] = [Math.floor(now / 60), Math.floor(now / DAY)];
    const inMinute = phone.minute === minute ? phone.inMinute : 0;
    const inDay = phone.day === day ? phone.inDay : 0;
    if (inMinute >= PER_MINUTE || inDay >= PER_DAY) return { right: "limit" };
    if (now - phone.used >= DAY) await this.ctx.storage.setAlarm((now + FORGET) * 1000);
    const used = now - phone.used >= DAY ? now : phone.used;
    await this.ctx.storage.put("phone", { ...phone, used, minute, day, inMinute: inMinute + 1, inDay: inDay + 1 });
    return { right: "ok", tag: listed?.tag };
  }

  async forget() {
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }

  async alarm() {
    await this.forget();
  }
}

/** The one place that signs: Apple refuses a sender whose signatures change too often. */
export class Signer extends DurableObject {
  #signing = null;

  signature() {
    this.#signing ??= this.#sign().finally(() => { this.#signing = null; });
    return this.#signing;
  }

  async #sign() {
    const { APNS_KEY, APNS_KEY_ID, APNS_TEAM_ID } = this.env;
    const from = await digest(`${APNS_TEAM_ID}|${APNS_KEY_ID}|${APNS_KEY}`);
    const now = seconds();
    const old = await this.ctx.storage.get("signature");
    if (old && old.from === from && now < old.until) return { jwt: old.jwt, until: old.until };
    const jwt = await sign(APNS_KEY, APNS_KEY_ID.trim(), APNS_TEAM_ID, now);
    const fresh = { from, jwt, until: now + SIGNATURE_LIVES };
    await this.ctx.storage.put("signature", fresh);
    return { jwt, until: fresh.until };
  }
}

/** Reports of AI answers from the phone app: the text that the user saw and sent, and nothing about who sent it. */
export class Reports extends DurableObject {
  #sql = this.ctx.storage.sql;

  constructor(ctx, env) {
    super(ctx, env);
    this.#sql.exec("CREATE TABLE IF NOT EXISTS report (n INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, at INTEGER NOT NULL, text TEXT NOT NULL)");
    this.#sql.exec("CREATE INDEX IF NOT EXISTS report_at ON report (at)");
    // How many reports each address sent today, apart from the reports. Only digests with a salt of the day, gone after it.
    this.#sql.exec("CREATE TABLE IF NOT EXISTS today (day INTEGER PRIMARY KEY, salt TEXT NOT NULL, sent INTEGER NOT NULL DEFAULT 0)");
    this.#sql.exec("CREATE TABLE IF NOT EXISTS origin (who TEXT PRIMARY KEY, sent INTEGER NOT NULL)");
  }

  /** The same `id` again is the same report, sent once more because its answer got lost. False: too many today. */
  async add(id, text, from) {
    const now = seconds();
    // The only wait before the end: what is counted below cannot change halfway.
    const who = await digest(`${this.#salt(Math.floor(now / DAY))}|${from}`);
    const known = this.#sql.exec("SELECT n FROM report WHERE id = ?", id).toArray().length > 0;
    if (!known) {
      const sent = this.#sql.exec("SELECT sent FROM origin WHERE who = ?", who).toArray()[0]?.sent ?? 0;
      if (sent >= REPORTS_PER_ORIGIN) return false;
      if (this.#sql.exec("UPDATE today SET sent = sent + 1 WHERE sent < ?", REPORTS_PER_DAY).rowsWritten === 0) {
        console.error(JSON.stringify({ event: "reports_full" }));
        return false;
      }
      this.#sql.exec("INSERT INTO origin (who, sent) VALUES (?, 1) ON CONFLICT (who) DO UPDATE SET sent = sent + 1", who);
    }
    this.#sql.exec("INSERT INTO report (id, at, text) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET text = excluded.text", id, now, text);
    await this.#wake();
    return true;
  }

  #salt(day) {
    const [today] = this.#sql.exec("SELECT salt FROM today WHERE day = ?", day).toArray();
    if (today) return today.salt;
    this.#forgetOrigins();
    const salt = crypto.randomUUID();
    this.#sql.exec("INSERT INTO today (day, salt) VALUES (?, ?)", day, salt);
    return salt;
  }

  #forgetOrigins() {
    this.#sql.exec("DELETE FROM today");
    this.#sql.exec("DELETE FROM origin");
  }

  /** At the end of the day of the counters, or when the oldest report is due, whichever comes first. */
  async #wake() {
    const { day } = this.#sql.exec("SELECT max(day) AS day FROM today").one();
    const { oldest } = this.#sql.exec("SELECT min(at) AS oldest FROM report").one();
    const due = [day === null ? Infinity : (day + 1) * DAY, oldest === null ? Infinity : oldest + KEEP_REPORT];
    if (Number.isFinite(Math.min(...due))) await this.ctx.storage.setAlarm(Math.min(...due) * 1000);
  }

  /** The newest first, a page at a time. */
  list(before) {
    return this.#sql.exec("SELECT n, at, text FROM report WHERE n < ? ORDER BY n DESC LIMIT ?", before, REPORTS_PAGE).toArray();
  }

  async alarm() {
    await this.clean(seconds());
  }

  async clean(now) {
    this.#sql.exec("DELETE FROM report WHERE at <= ?", now - KEEP_REPORT);
    if (this.#sql.exec("SELECT day FROM today WHERE day < ?", Math.floor(now / DAY)).toArray().length) this.#forgetOrigins();
    await this.#wake();
  }

  /** For the tests: how many addresses are counted now, and a day that already had `sent` reports. */
  counted(sent) {
    if (sent !== undefined) this.#sql.exec("UPDATE today SET sent = ?", sent);
    return this.#sql.exec("SELECT count(*) AS n FROM origin").one().n;
  }
}

const answer = (status, code, more) => Response.json({ code, ...more }, { status, headers: { "cache-control": "no-store" } });

/** Who the limit counts. One IPv6 connection has a whole /64 of addresses, so it is counted as one. */
function origin(ip) {
  if (!ip?.includes(":") || ip.includes(".")) return ip ?? "unknown";
  const [left, right] = ip.split("::").map((side) => (side ? side.split(":") : []));
  const all = right ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right] : left;
  return all.slice(0, 4).map((part) => parseInt(part, 16).toString(16)).join(":");
}

async function read(request, max) {
  const size = Number(request.headers.get("content-length"));
  if (!(size > 0 && size <= max)) return null;
  try {
    const value = await request.json();
    return value && typeof value === "object" ? value : null;
  } catch {
    return null;
  }
}

async function register(env, body) {
  const { token, owner, key, keys } = body;
  if (!appleToken(token) || !secret(owner) || !(key === null || secret(key))) return answer(400, "BAD_REQUEST");
  // An older app sends no `keys`. A newer one sends both, for a server that does not know them yet.
  if (keys !== undefined && !computers(keys)) return answer(400, "BAD_REQUEST");
  const phone = env.PHONES.getByName(await digest(token));
  const several = keys && (await Promise.all(keys.map(async (one) => ({ key: await digest(one.key), tag: one.tag }))));
  const taken = await phone.register(await digest(owner), key && (await digest(key)), several);
  if (!taken) return answer(403, "OTHER_PHONE");
  // The phone learns from the number that all its computers may send, not only the one in `key`.
  return answer(200, "OK", keys && { keys: keys.length });
}

async function send(env, body) {
  const { token, key, kind, language, sandbox } = body;
  if (!appleToken(token) || !secret(key) || !Object.hasOwn(NOTICES, kind) || !["pl", "en"].includes(language)) return answer(400, "BAD_REQUEST");
  const phone = env.PHONES.getByName(await digest(token));
  const { right, tag } = await phone.spend(await digest(key));
  if (right === "stranger") return answer(403, "NOT_PAIRED");
  if (right === "limit") return answer(429, "LIMIT");
  let signature;
  try {
    signature = await env.SIGNER.getByName("apple").signature();
  } catch (e) {
    // The message of a wrong key says nothing about the key itself.
    console.error(JSON.stringify({ event: "sign_failed", error: e.name }));
    return answer(503, "SERVER_KEY");
  }
  // Only a random reference, never a chat id. The tag always comes from the registered sending key.
  const reply = tag && (kind === "finished" || kind === "botReply") && typeof body.reply === "string" && /^[0-9a-f]{32}$/.test(body.reply)
    ? body.reply : undefined;
  const sent = await deliver(env, signature.jwt, { token, kind, language, tag, reply, sandbox: sandbox === true }, seconds());
  if (sent.gone) {
    await phone.forget();
    return answer(410, "GONE");
  }
  if (sent.failed) {
    console.error(JSON.stringify({ event: "apple_failed", reason: sent.failed }));
    return answer(502, "APPLE");
  }
  return answer(200, "OK", { sandbox: sent.sandbox });
}

const reports = (env) => env.REPORTS.getByName("all");

async function report(env, { id, text }, from) {
  const good = typeof id === "string" && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id) && typeof text === "string" && text.trim() && text.length <= MAX_REPORT;
  if (!good) return answer(400, "BAD_REQUEST");
  return (await reports(env).add(id.toLowerCase(), text, from)) ? answer(200, "OK") : answer(429, "LIMIT");
}

/** For the owner of the server only: `reports.mjs`. */
async function readReports(env, { key, before = Number.MAX_SAFE_INTEGER }) {
  const own = env.REPORTS_KEY?.trim();
  if (!secret(own)) return answer(503, "SERVER_KEY");
  if (!secret(key) || !Number.isSafeInteger(before)) return answer(400, "BAD_REQUEST");
  // Digests: how long the comparison takes says nothing about the key.
  if ((await digest(key)) !== (await digest(own))) return answer(403, "WRONG_KEY");
  return answer(200, "OK", { reports: await reports(env).list(before) });
}

const ROUTES = {
  "/v1/phone": [register, "REGISTER_LIMIT", MAX_BODY],
  "/v1/send": [send, "SEND_LIMIT", MAX_BODY],
  "/v1/report": [report, "REPORT_LIMIT", MAX_REPORT_BODY],
  "/v1/reports": [readReports, "REPORT_LIMIT", MAX_BODY],
};

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (!Object.hasOwn(ROUTES, path)) return answer(404, "NOT_FOUND");
    if (request.method !== "POST") return answer(405, "METHOD");
    const [run, limit, max] = ROUTES[path];
    try {
      const from = origin(request.headers.get("cf-connecting-ip"));
      const { success } = await env[limit].limit({ key: from });
      if (!success) return answer(429, "LIMIT");
      const body = await read(request, max);
      return body ? await run(env, body, from) : answer(400, "BAD_REQUEST");
    } catch (e) {
      console.error(JSON.stringify({ event: "error", path, error: String(e).slice(0, 200) }));
      return answer(500, "ERROR");
    }
  },
};
