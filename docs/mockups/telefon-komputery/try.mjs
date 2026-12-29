// node try.mjs <work folder> : presses through the mockup and says where an answer and a message went.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
const pw = createRequire(path.resolve(import.meta.dirname, "../../../packages/front-shots/package.json"))("playwright-core");
const browser = await pw.chromium.launch({ channel: "chrome", headless: true }), html = fs.readFileSync(path.join(process.argv[2], "makieta.html"), "utf8"), wrong = [];
const open = async (id) => {
  const page = await browser.newPage({ viewport: { width: 1100, height: 1300 } });
  await page.setContent(html); await page.waitForFunction(() => app);
  await page.evaluate((scene) => { LOG.length = 0; Object.assign(state, { scene }); show(); }, id);
  await page.waitForFunction(() => LOG.some((l) => l.ready), null, { timeout: 15000 }); await page.waitForTimeout(900);
  return page.frames().find((f) => f !== page.mainFrame());
};
const press = async (f, name, last) => { const all = f.getByRole("button", { name, exact: false }); await (last ? all.last() : all.first()).click({ timeout: 5000 }); await f.waitForTimeout(900); };
const check = (what, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); console.log(ok ? "ok " : "ŹLE", what, ok ? "" : JSON.stringify(got)); if (!ok) wrong.push(what); };
const sent = (f) => f.evaluate(() => [window.__sentTo ?? null, window.__sent ?? []]), text = (f) => f.evaluate(() => document.body.innerText);

// Each way has a page of its own, so they run side by side.
await Promise.all([
  async () => {
    const f = await open("dwa");
    await press(f, "Zezwól", true);
    check("Zezwól na Starcie przy Windowsie idzie na Windowsa", (await sent(f))[0], "pc");
    check("i prośba znika tylko tam", [(await text(f)).includes("Import stanów"), (await text(f)).includes("npm run deploy:preview")], [false, true]);
    await press(f, "Zezwól"); check("Zezwól przy Macu idzie na Maca", (await sent(f))[1].map((x) => x.slice(0, 3)), [["demo", "answer", "koszyk"]]);
  },
  async () => {
    const f = await open("zgoda-drugi"); await press(f, "Otwórz rozmowę");
    check("rozmowa z Windowsa podaje komputer", (await text(f)).includes("Import stanów magazynu\nWindows w domu"), true);
    const field = f.getByRole("textbox").last(); await field.fill("Poczekaj z zapisem."); await press(f, "Wyślij", true);
    check("wiadomość idzie na Windowsa", (await sent(f))[1].at(-1), ["pc", "say", "stany", "Poczekaj z zapisem."]);
  },
  async () => {
    const f = await open("powiadomienia"); await press(f, "Windows w domu");
    await f.waitForTimeout(900); check("powiadomienie z Windowsa otwiera jego prośbę", (await text(f)).includes("pnpm import:stany --zapisz"), true);
  },
  async () => {
    const f = await open("usun"); await press(f, "Rozłącz", true);
    check("po rozłączeniu zostaje sam Mac, bez paska wyboru", [await f.getByRole("button", { name: "Komputer: " }).count(), (await text(f)).includes("npm run deploy:preview")], [0, true]);
  },
  async () => {
    const f = await open("dodaj-zgoda"); await press(f, "Połącz", true);
    check("po dodaniu wybrany jest nowy", await f.getByRole("button", { name: "Komputer: Windows w domu" }).count(), 1);
  },
].map((run) => run()));
await browser.close(); process.exitCode = wrong.length ? 1 : 0;
