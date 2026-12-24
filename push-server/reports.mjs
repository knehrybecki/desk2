// Shows the reports of AI answers, for the owner of the server: `node push-server/reports.mjs https://... key-file`
// The key is read from a file, so it stays out of the history of the terminal.
import { readFileSync } from "node:fs";

const [base, file] = process.argv.slice(2);
if (!base || !file) throw new Error("Podaj adres serwera i plik z kluczem REPORTS_KEY.");
const key = readFileSync(file, "utf8").trim();
// Strangers write these texts: without control characters they cannot play tricks on the terminal.
const plain = (text) => text.replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, " ");

let count = 0;
for (let before; ;) {
  const res = await fetch(`${base.replace(/\/$/, "")}/v1/reports`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key, before }) });
  const { code, reports } = await res.json();
  if (code !== "OK") {
    console.error({ WRONG_KEY: "Zły klucz.", BAD_REQUEST: "Klucz w pliku ma mieć 64 znaki 0-9 a-f.", SERVER_KEY: "Na serwerze brakuje dobrego REPORTS_KEY.", LIMIT: "Za dużo zapytań, spróbuj za minutę." }[code] ?? `Błąd: ${code}`);
    process.exit(1);
  }
  if (!reports.length) break;
  for (const r of reports) console.log(`\n=== ${new Date(r.at * 1000).toLocaleString("pl-PL")}, nr ${r.n}\n${plain(r.text)}`);
  count += reports.length;
  before = reports.at(-1).n;
}
console.log(`\nZgłoszeń: ${count}. Każde znika po 90 dniach.`);
