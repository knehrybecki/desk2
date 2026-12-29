// node shots.mjs <work folder> [regex of scenes] [phones] [looks] [letters] [languages] : opens makieta.html under the rules
// of an artifact in a Chrome without a window and draws the phone in every state. Says what did not work: a button that was
// not found, an error, a target too small for a finger, a text cut off at the side. One sheet per set, `sheet-….png`.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { createRequire } from "node:module";
const pw = createRequire(path.resolve(import.meta.dirname, "../../../packages/front-shots/package.json"))("playwright-core");
const [work, rx = ".", phones = "android", looks = "obsidian", letters = "1", langs = "pl"] = process.argv.slice(2), html = fs.readFileSync(path.join(work, "makieta.html"));
const out = path.join(work, "foto"); fs.mkdirSync(out, { recursive: true });
const csp = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'; object-src 'none'; manifest-src 'none'; form-action 'none'; base-uri 'none'; sandbox allow-scripts";
const server = http.createServer((_, r) => { r.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-security-policy": csp }); r.end(html); }).listen(0, "127.0.0.1");
await new Promise((r) => server.once("listening", r));
const at = `http://127.0.0.1:${server.address().port}/`, browser = await pw.chromium.launch({ channel: "chrome", headless: true }), bad = [];
const first = await browser.newPage(); await first.goto(at);
const ids = (await first.evaluate(() => SCENES.map((s) => s.id))).filter((id) => new RegExp(rx).test(id)); await first.close();
const sets = phones.split(",").flatMap((phone) => looks.split(",").flatMap((look) => letters.split(",").flatMap((big) => langs.split(",").map((lang) => ({ phone, look, letters: big, lang })))));
const jobs = sets.flatMap((set) => ids.map((scene) => ({ ...set, scene }))), name = (j) => [j.scene, j.phone, j.look, j.letters, j.lang].join(".");
const total = jobs.length;
await Promise.all([1, 2, 3, 4].map(async () => {
  const page = await browser.newPage({ viewport: { width: 1100, height: 1300 }, deviceScaleFactor: 1.5 }), said = [];
  page.on("console", (m) => { if (m.type() === "error" && !/focus-without-user/.test(m.text())) said.push(m.text().slice(0, 160)); }); page.on("pageerror", (e) => said.push("! " + String(e).slice(0, 200)));
  await page.goto(at); await page.waitForFunction(() => app);
  for (let job; (job = jobs.shift());) {
    said.length = 0;
    await page.evaluate((j) => { LOG.length = 0; Object.assign(state, j); show(); }, job);
    const ok = await page.waitForFunction(() => LOG.some((l) => l.ready), null, { timeout: 15000 }).then(() => true, () => false);
    const log = await page.evaluate(() => LOG.flatMap((l) => [...(l.missed ?? []).map((m) => "brak: " + m), ...(l.error ? [l.error] : [])]));
    const frame = page.frames().find((f) => f !== page.mainFrame());
    const seen = frame ? await frame.evaluate((min) => {
      const wrong = [];
      for (const el of document.querySelectorAll("[data-press]")) {
        const r = el.getBoundingClientRect(); if (!r.width || r.bottom < 0 || r.top > innerHeight) continue;
        const [t, x, b, l] = (el.dataset.slop ?? "0 0 0 0").split(" ").map(Number), label = (el.getAttribute("aria-label") || el.innerText || "").slice(0, 40);
        if (label && (r.height + t + b < min - 0.5 || r.width + l + x < min - 0.5)) wrong.push(`małe pole ${Math.round(r.width)}×${Math.round(r.height)}: ${label}`);
        const row = el.closest("div[style*='overflow-x'], [class*='r-overflowX']"); if (!row && (r.right > innerWidth + 1 || r.left < -1)) wrong.push("wystaje: " + label);
      }
      return wrong;
    }, job.phone.startsWith("iphone") ? 44 : 48) : ["bez ramki"];
    if (!ok || log.length || said.length || seen.length) bad.push(`${name(job)}: ${[ok ? "" : "nie doszło", ...log, ...said, ...new Set(seen)].filter(Boolean).slice(0, 5).join(" | ")}`);
    await page.waitForTimeout(900); // "Allow" answers a finger only a moment after its card has come
    await page.locator(".glass").screenshot({ path: path.join(out, name(job) + ".png") });
  }
  await page.close();
}));
for (const set of sets) {
  const files = ids.map((scene) => name({ ...set, scene }));
  const page = await browser.newPage({ viewport: { width: Math.min(files.length, 6) * 330, height: 700 } });
  await page.setContent(`<body style="margin:0;background:#666;display:flex;flex-wrap:wrap;gap:10px;font:12px system-ui;color:#fff">${files.map((n) => `<figure style="margin:0;width:320px">${n}<img style="width:100%;display:block" src="data:image/png;base64,${fs.readFileSync(path.join(out, n + ".png")).toString("base64")}"></figure>`).join("")}`);
  await page.screenshot({ path: path.join(work, `sheet-${name({ ...set, scene: "" }).slice(1)}.png`), fullPage: true }); await page.close();
}
await browser.close(); server.close();
console.log(bad.length ? "UWAGI\n" + bad.join("\n") : `wszystkie ${total} zdjęć bez uwag`);
