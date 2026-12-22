// After deployment: does the server reach Apple with a good key? `node push-server/check.mjs https://...`
// Uses a made-up phone, so nobody gets a notification. Apple says that it does not know such a phone.
import { randomBytes } from "node:crypto";

const base = process.argv[2]?.replace(/\/$/, "");
if (!base) throw new Error("Podaj adres serwera.");
const hex = () => randomBytes(32).toString("hex");
const phone = { token: hex(), owner: hex(), key: hex() };
const post = async (path, body) => {
  const res = await fetch(base + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return (await res.json()).code;
};
const registered = await post("/v1/phone", phone);
const sent = registered === "OK" ? await post("/v1/send", { token: phone.token, key: phone.key, kind: "test", language: "pl", sandbox: false }) : registered;
const help = {
  GONE: "Dobrze: serwer łączy się z Apple, a Apple przyjmuje klucz.",
  APPLE: "Źle: brak połączenia z Apple albo Apple odrzuca klucz. Powód: npx wrangler tail (pole reason).",
  SERVER_KEY: "Źle: APNS_KEY nie jest całym plikiem .p8.",
};
console.log(help[sent] ?? `Źle: ${sent}`);
process.exit(sent === "GONE" ? 0 : 1);
