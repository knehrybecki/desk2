// Turns docs/play-store/privacy-policy.*.md into the pages that the phone app links to.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** The controller's name and address of contact are published, but do not belong in this public repository. */
export const controllerFile = () => process.env.DESK_POLICY_CONTROLLER || path.join(os.homedir(), ".desk-release", "policy-controller.json");

export function readController(file = controllerFile()) {
  let found;
  try {
    found = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    throw new Error(`The privacy policy needs its controller, {"name": "...", "email": "..."}, in ${file}: ${e.message}`);
  }
  const { name, email } = found;
  if (typeof name !== "string" || !name.trim()) throw new Error(`No "name" of the controller in ${file}`);
  if (typeof email !== "string" || !/^[\w.+-]+@[\w-]+(\.[\w-]+)+$/.test(email)) throw new Error(`No proper "email" of the controller in ${file}`);
  return { name: name.trim(), email };
}

/** The text without gaps. A gap is written in the documents with [CAPITAL LETTERS]. */
export function fill(text, { name, email }) {
  const filled = text
    .replace(/\[(NAZWA ADMINISTRATORA|NAME OF THE CONTROLLER)\]/g, () => name)
    .replace(/\[(E-MAIL KONTAKTOWY|CONTACT E-MAIL)\]/g, () => email);
  const gap = /\[\p{Lu}{2}[^\]]*\]/u.exec(filled);
  if (gap) throw new Error(`The privacy policy still has a gap: ${gap[0]}`);
  return filled;
}

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
const inline = (s) => esc(s)
  .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
  .replace(/`(.+?)`/g, "<code>$1</code>")
  .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, (m) => `<a href="mailto:${m}">${m}</a>`)
  // A one-letter word does not end a line in Polish.
  .replace(/(?<=^|[\s(])([aiouwzAIOUWZ]) /g, "$1\u00a0");

/** Only what the policy uses: headings, lists, paragraphs, bold and code. Anything else stops the build. */
export function render(text) {
  return text.trim().split(/\n{2,}/).map((block) => {
    const lines = block.split("\n");
    const heading = /^(#{1,2}) (.+)$/.exec(block);
    if (heading) return `<h${heading[1].length}>${inline(heading[2])}</h${heading[1].length}>`;
    for (const [tag, mark] of [["ul", /^- /], ["ol", /^\d+\. /]])
      if (lines.every((l) => mark.test(l))) return `<${tag}>\n${lines.map((l) => `<li>${inline(l.replace(mark, ""))}</li>`).join("\n")}\n</${tag}>`;
    if (lines.some((l) => /^(#|>|\||- |\d+\. |```)/.test(l))) throw new Error(`The privacy policy has a block that the page cannot show: ${block.slice(0, 80)}`);
    return `<p>${lines.map(inline).join("<br>\n")}</p>`;
  }).join("\n");
}
