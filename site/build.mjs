// Builds the download page into site/dist: node site/build.mjs (needs a signed-in gh)
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { RELEASES, pick } from "./releases.mjs";
import strings from "./strings.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.join(here, "dist");
const origin = "https://hejdesk.pages.dev";
const repo = "https://github.com/knehrybecki/desk2";
/** Where people join the iPhone test: the public link of TestFlight. While it is empty, the page says that it opens soon. */
const testflight = "";
if (testflight && !/^https:\/\/testflight\.apple\.com\/join\/\w+$/.test(testflight)) throw new Error(`Not a public TestFlight link: ${testflight}`);
/** Today's files, shown until GitHub answers the visitor, or when it does not. */
const files = pick(JSON.parse(execFileSync("gh", ["api", RELEASES], { encoding: "utf8", maxBuffer: 1 << 26 })));
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");

/** Each word on its own, so that the film can say them one by one. */
const words = (text) => text.split(" ").map((w) => `<span>${esc(w)}</span>`).join(" ");
/** The iPhone has no file to download: testers join at Apple. */
const action = (system, t) =>
  system !== "ios" ? `<a href="${repo}/releases">${t.download}</a>`
  : testflight ? `<a href="${testflight}">${t.join}</a>`
  : `<span class="soon">${t.joinSoon}</span>`;

const page = (lang, t) => `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(t.title)}</title>
<meta name="description" content="${esc(t.description)}">
<meta name="theme-color" content="#08090B">
<meta property="og:type" content="website">
<meta property="og:title" content="${esc(t.title)}">
<meta property="og:description" content="${esc(t.description)}">
<meta property="og:url" content="${origin}${t.path}">
<meta property="og:image" content="${origin}/assets/share-${lang}.jpg">
<meta name="twitter:card" content="summary_large_image">
<link rel="canonical" href="${origin}${t.path}">
<link rel="alternate" hreflang="${lang}" href="${origin}${t.path}">
<link rel="alternate" hreflang="${t.otherLang}" href="${origin}${t.other}">
<link rel="icon" href="/assets/icon.png">
<link rel="preload" href="/assets/inter-latin-600-normal.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/style.css">
<link rel="preload" href="/assets/workflow-${lang}.webp" as="image">
<script src="/film.js" defer></script>
<link rel="modulepreload" href="/releases.mjs">
<script type="module" src="/app.js"></script>
</head>
<body data-text="${esc(JSON.stringify({ version: t.version, download: t.download, soon: t.soon, getFor: t.getFor, soonFor: t.soonFor, iosNote: t.iosNote, files, names: Object.fromEntries(Object.entries(t.systems).map(([k, v]) => [k, v[0]])) }))}">
<main>
  <div class="film" aria-hidden="true">
    <div class="plate"></div>
    <p class="line hello">${words(t.name)}</p>
    <p class="line ask">${words(t.ask)}</p>
    <p class="clock">23:00</p>
    <i class="wire w1"></i><i class="wire w2"></i>
    ${t.steps.map(([agent, doing, done], i) => `<div class="step s${i + 1}"><b>${agent}</b><span class="doing">${doing}</span><span class="done">${done}</span></div>`).join("\n    ")}
    <div class="slab"><img src="/assets/workflow-${lang}.webp" alt=""><i class="white"></i></div>
    <div class="steel"><i class="metal"></i><div class="talk"><p class="who"><b>${t.callName}</b><span>${t.callState}</span></p><div class="voice">${"<i></i>".repeat(5)}</div><p class="says">${t.call}</p><p class="says you">${t.you}</p></div></div>
    <div class="petal"><i class="eye"></i></div>
  </div>
  <div class="end">
    <img class="logo" src="/assets/logo.png" width="256" height="256" alt="">
    <h1>${t.name}</h1>
    <p class="lead">${t.lead}</p>
    <a class="get" id="get" href="${repo}/releases">${t.get}</a>
    <p class="more"><a id="all" href="${repo}/releases">${t.all}</a></p>
    <p class="note" id="note">${t.note}</p>
  </div>
  <button class="skip" id="skip" type="button" hidden data-again="${t.again}">${t.skip}</button>
  <nav><a href="${repo}">${t.source}</a><a href="${t.other}" lang="${t.otherLang}" hreflang="${t.otherLang}">${t.otherName}</a></nav>
</main>
<dialog id="files" aria-labelledby="files-title">
  <header><h2 id="files-title">${t.all}</h2><form method="dialog"><button aria-label="${t.close}">×</button></form></header>
  <p id="version" role="status"></p>
  <ul>
${Object.entries(t.systems).map(([k, [name, note]]) => `    <li data-system="${k}"><div><b>${name}</b><span>${note}</span></div>${action(k, t)}</li>`).join("\n")}
  </ul>
</dialog>
</body>
</html>
`;

fs.mkdirSync(path.join(dist, "en"), { recursive: true });
fs.cpSync(path.join(here, "assets"), path.join(dist, "assets"), { recursive: true });
for (const f of ["style.css", "app.js", "releases.mjs", "film.js", "_headers"]) fs.copyFileSync(path.join(here, f), path.join(dist, f));
fs.writeFileSync(path.join(dist, "index.html"), page("pl", strings.pl));
fs.writeFileSync(path.join(dist, "en", "index.html"), page("en", strings.en));
console.log("Built", path.relative(process.cwd(), dist) || dist, "with", Object.keys(files.found).join(", ") || "no files", testflight ? "and TestFlight" : "and no TestFlight link");
