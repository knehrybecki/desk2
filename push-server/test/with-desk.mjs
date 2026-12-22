// Desk's own code against this server in the Workers runtime. Slow (builds Rust), so not a part of `npm test`.
import { spawn } from "node:child_process";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import http2 from "node:http2";
import wrangler from "wrangler";

const apple = http2.createServer((req, res) => { req.resume(); res.writeHead(200).end(); });
await new Promise((done) => apple.listen(0, "127.0.0.1", done));
const pem = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" });
const root = new URL("..", import.meta.url).pathname;
const server = wrangler.createTestHarness({
  root,
  workers: [{ configPath: "./wrangler.jsonc", vars: { TEST_APPLE: String(apple.address().port) }, secrets: { APNS_KEY: pem, APNS_KEY_ID: "ABC1234567" } }],
});
const { url } = await server.listen();
const [token, owner, key] = [0, 0, 0].map(() => randomBytes(32).toString("hex"));
await server.fetch("/v1/phone", { method: "POST", body: JSON.stringify({ token, owner, key }) });
const cargo = spawn("cargo", ["test", "--lib", "talks_to_the_server_itself", "--", "--ignored"], {
  cwd: new URL("../../apps/desktop/src-tauri", import.meta.url).pathname, stdio: "inherit",
  env: { ...process.env, PUSH_SERVER: url.origin, PUSH_TOKEN: token, PUSH_KEY: key },
});
const code = await new Promise((done) => cargo.on("exit", done));
await server.close();
apple.close();
process.exit(code ?? 1);
