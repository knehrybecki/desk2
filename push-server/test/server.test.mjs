// The whole server in the Workers runtime, with a pretend Apple on this computer and a key made here.
import assert from "node:assert/strict";
import { createHash, createVerify, generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import http2 from "node:http2";
import { after, before, beforeEach, test } from "node:test";
import wrangler from "wrangler";
import { NOTICES } from "../src/notices.js";

const root = new URL("..", import.meta.url).pathname;
const pair = generateKeyPairSync("ec", { namedCurve: "P-256" });
const pem = pair.privateKey.export({ type: "pkcs8", format: "pem" });
const hex = () => randomBytes(32).toString("hex");
const sha = (v) => createHash("sha256").update(v).digest("hex");
const reportsKey = hex();

const seen = [];
let reply = () => [200, ""];
const apple = http2.createServer();
apple.on("stream", (stream, headers) => {
  stream.on("error", () => {});
  let body = "";
  stream.on("data", (d) => (body += d));
  stream.on("end", () => {
    seen.push({ headers, body: JSON.parse(body) });
    const answer = reply(seen.length, headers);
    if (!answer) return stream.close(http2.constants.NGHTTP2_INTERNAL_ERROR);
    const [status, text, more = {}] = answer;
    if (more.goodbye !== undefined) stream.session.goaway(0, more.goodbye);
    // "~" gets longer in the code of HPACK, so these headers need a second frame.
    if (more.long) return stream.respond({ ":status": status, "apns-id": "~".repeat(20000) }, { endStream: true });
    stream.respond({ ":status": status, "apns-id": "x".repeat(200) });
    stream.end(text);
  });
});

let server, options, ip = 0;
before(async () => {
  await new Promise((done) => apple.listen(0, "127.0.0.1", done));
  options = (secrets, port = apple.address().port) => ({
    root,
    workers: [{ configPath: "./wrangler.jsonc", vars: { TEST_APPLE: String(port) }, secrets: { APNS_KEY: pem, APNS_KEY_ID: "ABC1234567", REPORTS_KEY: reportsKey, ...secrets } }],
  });
  server = wrangler.createTestHarness(options());
  await server.listen();
});
after(async () => {
  await server?.close();
  apple.close();
});
beforeEach(() => {
  seen.length = 0;
  reply = () => [200, ""];
  ip += 1;
});

const post = async (path, body, from = `10.0.0.${ip}`) => {
  const res = await server.fetch(path, { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": from }, body: typeof body === "string" ? body : JSON.stringify(body) });
  return { status: res.status, ...(await res.json()) };
};
const phone = async () => {
  const p = { token: hex(), owner: hex(), key: hex() };
  assert.equal((await post("/v1/phone", p)).status, 200);
  return p;
};
const send = (p, more = {}) => post("/v1/send", { token: p.token, key: p.key, kind: "finished", language: "pl", sandbox: false, ...more });

test("a paired computer reaches its phone with a generic text and a valid signature", async () => {
  const p = await phone();
  assert.deepEqual(await send(p, { text: "tajny projekt", kind: "approval", language: "en" }), { status: 200, code: "OK", sandbox: false });
  const { headers, body } = seen[0];
  assert.equal(headers[":path"], `/3/device/${p.token}`);
  assert.equal(headers["apns-topic"], "app.desk2.mobile");
  assert.equal(headers["apns-collapse-id"], "desk-approval");
  assert.ok(Math.abs(Number(headers["apns-expiration"]) - Date.now() / 1000 - 86400) < 30);
  assert.deepEqual(body, {
    aps: { alert: { title: "Desk", body: NOTICES.approval.en }, sound: "default", "interruption-level": "time-sensitive" },
    body: { kind: "desk_push" },
  });
  const [head, claims, signature] = headers.authorization.replace("bearer ", "").split(".");
  assert.deepEqual(JSON.parse(Buffer.from(head, "base64url")), { alg: "ES256", kid: "ABC1234567" });
  assert.equal(JSON.parse(Buffer.from(claims, "base64url")).iss, "A2DCXJLSYL");
  const check = createVerify("SHA256").update(`${head}.${claims}`);
  assert.ok(check.verify({ key: pair.publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url")));
  // Apple refuses signatures that change often: everyone gets the same one.
  await Promise.all([send(p), send(await phone())]);
  assert.equal(new Set(seen.map((s) => s.headers.authorization)).size, 1);
});

test("nobody else can send, and a new computer or switching off ends the old right", async () => {
  const p = await phone();
  assert.equal((await send({ ...p, key: hex() })).code, "NOT_PAIRED");
  assert.equal((await send({ token: hex(), key: p.key })).code, "NOT_PAIRED");
  // Someone who learned the token, for example the computer itself, cannot take the phone over.
  assert.equal((await post("/v1/phone", { ...p, owner: hex() })).code, "OTHER_PHONE");
  const next = { ...p, key: hex() };
  await post("/v1/phone", next);
  assert.equal((await send(p)).code, "NOT_PAIRED");
  assert.equal((await send(next)).status, 200);
  await post("/v1/phone", { ...p, key: null });
  assert.equal((await send(next)).code, "NOT_PAIRED");
  assert.equal(seen.length, 1);
});

test("several computers send to one phone, each under its own tag, and leaving one ends only its right", async () => {
  const [mac, pc] = [{ key: hex(), tag: "a".repeat(16) }, { key: hex(), tag: "b".repeat(16) }];
  const p = { token: hex(), owner: hex(), key: mac.key };
  assert.deepEqual(await post("/v1/phone", { ...p, keys: [mac, pc] }), { status: 200, code: "OK", keys: 2 });
  // An older Desk sends exactly what it always sent.
  for (const one of [mac, pc]) assert.equal((await send({ ...p, key: one.key }, { kind: "approval" })).status, 200);
  assert.deepEqual(seen.map((s) => s.headers["apns-collapse-id"]), [`desk-approval.${mac.tag}`, `desk-approval.${pc.tag}`]);
  assert.deepEqual(seen[1].body, {
    aps: { alert: { title: "Desk", body: NOTICES.approval.pl }, sound: "default", "interruption-level": "time-sensitive", "mutable-content": 1 },
    body: { kind: "desk_push", from: pc.tag, what: "approval" },
  });
  const ref = hex().slice(0, 32);
  for (const kind of ["finished", "botReply", "approval"]) {
    await send({ ...p, key: pc.key }, { kind, reply: ref, tag: mac.tag });
    const { aps, body } = seen.at(-1).body;
    assert.equal(aps.category, kind === "approval" ? undefined : "desk_message");
    assert.equal(body.reply, kind === "approval" ? undefined : ref);
    assert.equal(body.from, pc.tag);
  }
  await send(p, { reply: "talk:private" });
  assert.equal(seen.at(-1).body.body.reply, undefined);
  await post("/v1/phone", { ...p, keys: [mac] });
  assert.equal((await send({ ...p, key: pc.key })).code, "NOT_PAIRED");
  assert.equal((await send(p)).status, 200);
  await post("/v1/phone", { ...p, key: null, keys: [] });
  assert.equal((await send(p)).code, "NOT_PAIRED");
});

test("an older app after a newer one keeps one computer, with the notification it knows", async () => {
  const [mac, pc] = [{ key: hex(), tag: "a".repeat(16) }, { key: hex(), tag: "b".repeat(16) }];
  const p = { token: hex(), owner: hex(), key: mac.key };
  await post("/v1/phone", { ...p, keys: [mac, pc] });
  assert.deepEqual(await post("/v1/phone", p), { status: 200, code: "OK" });
  assert.equal((await send({ ...p, key: pc.key })).code, "NOT_PAIRED");
  assert.equal((await send(p)).status, 200);
  assert.equal(seen[0].headers["apns-collapse-id"], "desk-finished");
  assert.deepEqual(seen[0].body.body, { kind: "desk_push" });
});

test("a tag cannot carry a name, and the list has an end", async () => {
  const p = { token: hex(), owner: hex(), key: null };
  const one = (more = {}) => ({ key: hex(), tag: hex().slice(0, 16), ...more });
  const twice = one();
  for (const keys of ["x", [null], [one({ tag: "Mac w biurze" })], [one({ key: "x" })], [twice, twice], Array.from({ length: 11 }, () => one())]) {
    assert.equal((await post("/v1/phone", { ...p, keys })).code, "BAD_REQUEST");
  }
  // The longest token and ten computers still fit into one request.
  assert.equal((await post("/v1/phone", { token: hex().repeat(4), owner: hex(), key: hex(), keys: Array.from({ length: 10 }, () => one()) })).keys, 10);
});

test("a phone gets at most 30 a minute and 500 a day", async () => {
  // Not across the change of a minute.
  const left = 60000 - (Date.now() % 60000);
  if (left < 15000) await new Promise((done) => setTimeout(done, left + 100));
  const p = await phone();
  const all = await Promise.all(Array.from({ length: 35 }, () => send(p)));
  assert.equal(all.filter((r) => r.status === 200).length, 30);
  assert.equal(all.filter((r) => r.code === "LIMIT").length, 5);
  assert.equal(seen.length, 30);
  assert.equal((await send(await phone())).status, 200, "another phone is not held up");
});

test("many requests from one address are stopped before any phone is asked", async () => {
  const ask = async (from) => (await post("/v1/phone", { token: hex(), owner: hex(), key: hex() }, from)).code;
  // One home has a whole /64 of IPv6 addresses, written in more than one way.
  await Promise.all([["10.1.0.1", "10.1.0.1", "10.1.0.2"], ["2001:db8:0:7::1", "2001:0db8:0000:0007:9:9:9:9", "2001:db8:0:8::1"]].map(async ([one, same, other]) => {
    const codes = await Promise.all(Array.from({ length: 65 }, () => ask(one)));
    assert.equal(codes.filter((c) => c === "OK").length, 60);
    assert.equal(codes.filter((c) => c === "LIMIT").length, 5);
    assert.equal(await ask(same), "LIMIT");
    assert.equal(await ask(other), "OK");
  }));
});

test("understands an answer with a goodbye and one with long headers", async () => {
  const p = await phone();
  reply = () => [200, "", { goodbye: 1 }];
  assert.equal((await send(p)).code, "OK");
  reply = () => [200, "", { long: true }];
  assert.equal((await send(p)).code, "OK");
});

test("finds the Apple server of the token and forgets a phone Apple no longer knows", async () => {
  const p = await phone();
  reply = (n) => (n === 1 ? [400, '{"reason":"BadDeviceToken"}'] : [200, ""]);
  assert.equal((await send(p)).sandbox, true);
  reply = () => [410, '{"reason":"Unregistered"}'];
  assert.equal((await send(p)).code, "GONE");
  assert.equal((await send(p)).code, "NOT_PAIRED");
  await post("/v1/phone", p);
  reply = () => [400, '{"reason":"BadDeviceToken"}'];
  assert.equal((await send(p)).code, "GONE");
});

test("trouble on Apple's side keeps the phone", async () => {
  const p = await phone();
  for (const trouble of [[403, '{"reason":"InvalidProviderToken"}'], [503, "<html>"], [429, '{"reason":"TooManyRequests"}'], null]) {
    reply = () => trouble;
    assert.equal((await send(p)).code, "APPLE");
  }
  // A key for one server only: the phone must stay registered.
  reply = (n, h) => (seen.length % 2 ? [400, '{"reason":"BadDeviceToken"}'] : [403, '{"reason":"BadEnvironmentKeyIdInToken"}']);
  assert.equal((await send(p)).code, "APPLE");
  reply = () => [200, ""];
  assert.equal((await send(p)).status, 200);
});

test("refuses what it does not understand", async () => {
  const p = await phone();
  for (const more of [{ kind: "constructor" }, { kind: "x" }, { language: "de" }, { token: "../x" }, { key: "" }]) {
    assert.equal((await send(p, more)).code, "BAD_REQUEST");
  }
  for (const body of ["{", "null", "[]", JSON.stringify({ ...p, pad: "x".repeat(3000) })]) {
    assert.equal((await post("/v1/phone", body)).code, "BAD_REQUEST");
  }
  assert.equal((await server.fetch("/v1/send")).status, 405);
  assert.equal((await server.fetch("/")).status, 404);
  assert.equal(seen.length, 0);
});

test("keeps digests only, and an unused phone goes away by itself", async () => {
  const p = await phone();
  await send(p);
  const { PHONES } = await server.getWorker().getEnv();
  const stored = PHONES.getByName(sha(p.token));
  assert.equal((await stored.spend(p.key)).right, "stranger");
  assert.equal((await stored.spend(sha(p.key))).right, "ok");
  await stored.forget(); // what the alarm does
  assert.equal((await send(p)).code, "NOT_PAIRED");
  assert.ok(!JSON.stringify(server.getLogs()).includes(p.token));
});

test("says when its own key is wrong", async () => {
  await server.update(options({ APNS_KEY: "not a key" }));
  const p = await phone();
  assert.equal((await send(p)).code, "SERVER_KEY");
  assert.ok(!JSON.stringify(server.getLogs()).includes("not a key"));
  await server.update(options());
});

// Another address for each call: only one test here is about the limit of an address.
let stranger = 0;
const report = (body) => post("/v1/report", body, `10.9.${(stranger += 1) >> 8}.${stranger & 255}`);
const readAll = (more = {}) => post("/v1/reports", { key: reportsKey, ...more }, `10.9.${(stranger += 1) >> 8}.${stranger & 255}`);
const store = async () => (await server.getWorker().getEnv()).REPORTS.getByName("all");

test("keeps a report as it was sent, once, and shows it only to the owner of the key", async () => {
  const id = randomUUID();
  const text = `Zgłoszenie odpowiedzi AI w Desk\nPowód: Inny powód\nTreść odpowiedzi:\n${"ż".repeat(4000)}`;
  assert.deepEqual(await report({ id, text, phone: "x", ip: "y" }), { status: 200, code: "OK" });
  // The answer got lost and the phone sent it again, in the meantime corrected.
  assert.equal((await report({ id: id.toUpperCase(), text: `${text}!` })).code, "OK");
  await report({ id: randomUUID(), text: "second" });
  const { reports } = await readAll();
  assert.deepEqual(reports.map((r) => r.text), ["second", `${text}!`]);
  assert.deepEqual(Object.keys(reports[0]).sort(), ["at", "n", "text"]);
  assert.deepEqual((await readAll({ before: reports[0].n })).reports.map((r) => r.text), [`${text}!`]);
  assert.deepEqual((await readAll({ before: reports[1].n })).reports, []);
  assert.deepEqual(await readAll({ key: hex() }), { status: 403, code: "WRONG_KEY" });
  for (const key of ["", undefined, reportsKey.slice(1), [reportsKey]]) assert.equal((await readAll({ key })).code, "BAD_REQUEST");
  assert.equal((await server.fetch("/v1/reports")).status, 405);
  const logs = JSON.stringify(server.getLogs());
  for (const hidden of ["second", "żżż", reportsKey]) assert.ok(!logs.includes(hidden));
});

test("refuses a report that is empty, too long or without its number", async () => {
  const id = randomUUID();
  for (const body of [{ id }, { text: "x" }, { id: "1", text: "x" }, { id, text: " \n" }, { id, text: 7 }, { id, text: "x".repeat(6001) }, { id, text: "x", pad: "x".repeat(33000) }, "{", "null"]) {
    assert.equal((await report(body)).code, "BAD_REQUEST");
  }
});

test("one address sends at most 10 reports a minute and 50 a day, and does not take the place of others", async () => {
  // Not across the change of a minute.
  const left = 60000 - (Date.now() % 60000);
  if (left < 10000) await new Promise((done) => setTimeout(done, left + 100));
  const codes = await Promise.all(Array.from({ length: 12 }, () => post("/v1/report", { id: randomUUID(), text: "x" }, "10.8.0.1")));
  assert.equal(codes.filter((r) => r.code === "OK").length, 10);
  assert.equal(codes.filter((r) => r.code === "LIMIT").length, 2);
  const reports = await store();
  const id = randomUUID();
  await reports.add(id, "x", "10.7.0.1");
  const more = await Promise.all(Array.from({ length: 60 }, () => reports.add(randomUUID(), "x", "10.7.0.1")));
  assert.equal(more.filter(Boolean).length, 49, "also when they come at once");
  assert.equal((await post("/v1/report", { id: randomUUID(), text: "x" }, "10.7.0.1")).code, "LIMIT");
  assert.equal((await post("/v1/report", { id, text: "again" }, "10.7.0.1")).code, "OK", "one that is already here can be sent again");
  assert.equal((await report({ id: randomUUID(), text: "x" })).code, "OK", "another address is not held up");
});

test("all addresses together send at most 2000 a day", async () => {
  const reports = await store();
  await report({ id: randomUUID(), text: "x" });
  await reports.counted(1998);
  const last = await Promise.all(Array.from({ length: 5 }, () => report({ id: randomUUID(), text: "x" })));
  assert.deepEqual(last.map((r) => r.code).sort(), ["LIMIT", "LIMIT", "LIMIT", "OK", "OK"]);
  await reports.clean(Math.floor(Date.now() / 1000) + 86400); // the next day
  assert.equal((await report({ id: randomUUID(), text: "x" })).code, "OK");
});

test("the owner reads all pages, each report once", async () => {
  const reports = await store();
  const before = [];
  const read = async (into) => {
    for (let from; ;) {
      const page = (await readAll({ before: from })).reports;
      if (!page.length) return into;
      into.push(...page.map((r) => r.n));
      from = page.at(-1).n;
    }
  };
  await read(before);
  await Promise.all(Array.from({ length: 230 }, (_, n) => reports.add(randomUUID(), "x", `reader-${n}`)));
  const all = await read([]);
  assert.equal(all.length, before.length + 230);
  assert.equal(new Set(all).size, all.length);
});

test("a report goes away by itself after 90 days, and the counters of addresses after a day", async () => {
  const reports = await store();
  const day = 86400, now = Math.floor(Date.now() / 1000);
  assert.ok((await reports.counted()) > 0);
  await reports.clean(now + day);
  assert.equal(await reports.counted(), 0);
  await reports.clean(now + 89 * day);
  assert.ok((await readAll()).reports.length > 0);
  await reports.clean(now + 90 * day + 60); // what the alarm does
  assert.deepEqual((await readAll()).reports, []);
  assert.equal((await report({ id: randomUUID(), text: "x" })).code, "OK");
});

test("nobody reads the reports while the server has no good key for them", async () => {
  await server.update(options({ REPORTS_KEY: "short" }));
  assert.equal((await readAll({ key: "short" })).code, "SERVER_KEY");
  await server.update(options());
});

test("its texts are the ones Desk uses", () => {
  const rust = readFileSync(new URL("../../apps/desktop/src-tauri/src/remote_delivery.rs", import.meta.url), "utf8");
  for (const n of Object.values(NOTICES)) for (const text of [n.pl, n.en, n.group]) assert.ok(rust.includes(`"${text}"`), text);
});
