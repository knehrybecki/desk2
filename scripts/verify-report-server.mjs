// The app reports AI answers to the server of Desk: a build for Google Play needs a server that already takes them.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** An empty report is refused by a server that knows reports, so nothing is kept. An older one does not know the address. */
export async function verifyReportServer(url, post = fetch) {
  if (!url) throw new Error("Reports: packages/protocol/push-server.json has no address");
  const res = await post(`${url}/v1/report`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}", signal: AbortSignal.timeout(20_000) });
  const { code } = await res.json().catch(() => ({}));
  if (res.status !== 400 || code !== "BAD_REQUEST") throw new Error(`Reports: ${url} does not take them yet (${res.status} ${code ?? ""}). Deploy push-server first.`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await verifyReportServer(JSON.parse(readFileSync(new URL("../packages/protocol/push-server.json", import.meta.url), "utf8")).url);
    console.log("The server takes reports of AI answers");
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
