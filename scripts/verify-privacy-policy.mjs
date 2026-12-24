// The app links to its privacy policy: a build for Google Play needs both pages online and finished.
import { fileURLToPath } from "node:url";
import { PRIVACY_POLICY } from "../apps/mobile/src/privacyPolicy.ts";

const TITLES = { pl: "Polityka prywatności", en: "Privacy policy" };

/** Throws when the page is not a finished policy. A site may answer an unknown address with its first page. */
export function verifyPolicy(lang, page) {
  const text = page.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]*>/g, " ");
  if (!text.toLocaleLowerCase().includes(TITLES[lang].toLocaleLowerCase())) throw new Error(`no "${TITLES[lang]}" on the page`);
  // The drafts mark what is missing with [CAPITAL LETTERS].
  const missing = /\[\p{Lu}{2}[^\]]*\]/u.exec(text);
  if (missing) throw new Error(`still to be filled in: ${missing[0].slice(0, 80)}`);
}

export async function verifyPolicies(urls = PRIVACY_POLICY, get = fetch) {
  for (const [lang, url] of Object.entries(urls)) {
    try {
      if (!url.startsWith("https://")) throw new Error("not an https address");
      const res = await get(url, { signal: AbortSignal.timeout(20_000) });
      if (!res.ok) throw new Error(`the page answers ${res.status}`);
      if (!res.headers.get("content-type")?.startsWith("text/html")) throw new Error("not a web page");
      verifyPolicy(lang, await res.text());
    } catch (e) {
      throw new Error(`Privacy policy (${lang}) ${url}: ${e.message}`);
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await verifyPolicies();
    console.log("The privacy policy is online in both languages");
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
