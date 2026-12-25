// Builds the download page into site/dist: node site/build.mjs (needs a signed-in gh)
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { RELEASES, pick } from "./releases.mjs";
import strings from "./strings.mjs";
import { fill, readController, render } from "./privacy.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.join(here, "dist");
const origin = "https://hejdesk.pages.dev";
const repo = "https://github.com/knehrybecki/desk2";
/** Where people join the iPhone test: the public link of TestFlight. While it is empty, the page says that it opens soon. */
const testflight = "https://testflight.apple.com/join/TkKX8mEb";
if (testflight && !/^https:\/\/testflight\.apple\.com\/join\/\w+$/.test(testflight)) throw new Error(`Not a public TestFlight link: ${testflight}`);
/** Where people join the closed Android test in Google Play. While it is empty, the page says that it opens soon. */
const androidTest = "https://play.google.com/apps/testing/app.desk2.mobile";
if (androidTest && !/^https:\/\/play\.google\.com\/apps\/testing\/[\w.]+$/.test(androidTest)) throw new Error(`Not a Google Play test link: ${androidTest}`);
/** Google Play shows the test only to members of this open group, so the sentence by the button leads there first. */
const testGroup = "https://groups.google.com/g/desk-app-testers";
/** Publishing replaces the whole site, so the page is never built without the policy that the phone app links to. */
const controller = readController();
const policies = Object.fromEntries(["pl", "en"].map((lang) => [lang, render(fill(fs.readFileSync(path.join(here, "..", "docs", "play-store", `privacy-policy.${lang}.md`), "utf8"), controller))]));
/** Today's files, shown until GitHub answers the visitor, or when it does not. */
const files = pick(JSON.parse(execFileSync("gh", ["api", RELEASES], { encoding: "utf8", maxBuffer: 1 << 26 })));
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");

/** Each word on its own, so that the film can say them one by one. */
const words = (text) => text.split(" ").map((w) => `<span>${esc(w)}</span>`).join(" ");
/** The phones have no file to download: their testers join at Apple, and in Google Play. */
const tests = { ios: { url: testflight, tip: "iosNote", tab: "" }, android: { url: androidTest, tip: "testNote", tab: ' target="_blank" rel="noopener"' } };
const action = (system, t) => {
  const test = tests[system];
  if (!test) return `<a href="${repo}/releases">${t.download}</a>`;
  return test.url ? `<a href="${esc(test.url)}"${test.tab}>${t.join}</a>` : `<span class="soon">${t.joinSoon}</span>`;
};
/** The sentence about the test, with its link to the group in place of {group}. */
const note = (text, t) => text.replace("{group}", `<a href="${testGroup}" target="_blank" rel="noopener">${t.testGroup}</a>`);
/** What joining needs: under the button in the list. */
const tip = (system, t) => tests[system]?.url ? `<p class="note">${note(t[tests[system].tip], t)}</p>` : "";

/** The quick tour of the film: what the window shows (one per caption), and what the camera and the phone beside it show. */
const desktop = (t) => `<i class="w a"></i><i class="w b"></i><i class="w c"></i><b class="ok">${t.approve}</b>`;
const windows = (t) => [
  `<div class="view desktop">${desktop(t)}</div>`,
  `<div class="view agent"><b>Claude Code</b><span class="state"><span class="before">${t.waits}</span><span class="after done">${t.works}</span></span></div>`,
  `<div class="view limits"><p><b>Claude Code</b><span class="amber">${t.limit}</span><i class="meter"><i class="full"></i></i></p><p><b>Codex</b><span class="done">${t.takes}</span><i class="meter"><i class="part"></i></i></p></div>`,
  `<div class="view team">${t.team.map(([name, says], i) => `<p class="m${i + 1}"><i class="dot"></i><b>${name}</b><span>${says}</span></p>`).join("")}</div>`,
  `<div class="view web"><p class="says">${t.chat}</p><div class="site"><i class="address"></i><i class="photo"></i><i class="l1"></i><i class="l2"></i><b class="ok">${t.order}</b></div></div>`,
  `<div class="view typo"><p>${t.typo[0]} <span class="word"><s>${t.typo[1]}</s><b>${t.typo[2]}</b></span> ${t.typo[3]}</p></div>`,
  `<div class="view tools">${t.tools.map(([name, state]) => `<p><b>${name}</b><span class="done">${state}</span></p>`).join("")}</div>`,
  `<div class="view bar"><p>${t.bar}</p></div>`,
].join("\n      ");
/** "pointer" of Lucide (lucide.dev, ISC licence). */
const HAND = "M18 11v-1a2 2 0 0 0-2-2a2 2 0 0 0-2 2M14 10V9a2 2 0 0 0-2-2a2 2 0 0 0-2 2v1M10 9.5V4a2 2 0 0 0-2-2a2 2 0 0 0-2 2v10M18 11a2 2 0 1 1 4 0v3a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15";
const beside = (t) => `<div class="view camera"><svg viewBox="0 0 24 24"><path d="${HAND}"/></svg></div>
      <div class="view pad"><div class="mini">${desktop(t)}</div><i class="finger"></i></div>
      <div class="view ask-me"><p>${t.question}</p><b class="yes">${t.yes}</b><b>${t.no}</b></div>`;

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
<body data-text="${esc(JSON.stringify({ version: t.version, download: t.download, soon: t.soon, getFor: t.getFor, soonFor: { ...t.soonFor, ...(testflight && { ios: undefined }), ...(androidTest && { android: undefined }) }, iosNote: t.iosNote, files, names: Object.fromEntries(Object.entries(t.systems).map(([k, v]) => [k, v[0]])) }))}">
<main>
  <div class="film" aria-hidden="true">
    <div class="plate"></div>
    <p class="line hello">${words(t.name)}</p>
    <p class="line ask">${words(t.ask)}</p>
    <p class="clock">23:00</p>
    <i class="wire w1"></i><i class="wire w2"></i>
    ${t.steps.map(([agent, doing, done], i) => `<div class="step s${i + 1}"><b>${agent}</b><span class="doing">${doing}</span><span class="done">${done}</span></div>`).join("\n    ")}
    ${t.tour.captions.map((c) => `<p class="cap">${c}</p>`).join("")}
    <div class="slab"><img src="/assets/workflow-${lang}.webp" alt="">
      ${windows(t.tour)}
      <i class="white"></i></div>
    <div class="steel">
      ${beside(t.tour)}
      <i class="metal"></i><div class="talk"><p class="who"><b>${t.callName}</b><span>${t.callState}</span></p><div class="voice">${"<i></i>".repeat(5)}</div><p class="says">${t.call}</p><p class="says you">${t.you}</p></div></div>
    <div class="petal"><i class="eye"></i></div>
  </div>
  <div class="end">
    <img class="logo" src="/assets/logo.png" width="256" height="256" alt="">
    <h1>${t.name}</h1>
    <p class="lead">${t.lead}</p>
    <a class="get" id="get" href="${repo}/releases">${t.get}</a>${androidTest ? `\n    <p class="note" id="test" hidden>${note(t.testNote, t)}</p>` : ""}
    <p class="more"><a id="all" href="${repo}/releases">${t.all}</a></p>
    <p class="note" id="note">${t.note}</p>
  </div>
  <button class="skip" id="skip" type="button" hidden data-again="${t.again}">${t.skip}</button>
  <nav><a href="${t.privacyPath}">${t.privacy}</a><a href="${repo}">${t.source}</a><a href="${t.other}" lang="${t.otherLang}" hreflang="${t.otherLang}">${t.otherName}</a></nav>
</main>
<dialog id="files" aria-labelledby="files-title">
  <header><h2 id="files-title">${t.all}</h2><form method="dialog"><button aria-label="${t.close}">×</button></form></header>
  <p id="version" role="status"></p>
  <ul>
${Object.entries(t.systems).map(([k, [name, note]]) => `    <li data-system="${k}"><div><b>${name}</b><span>${note}</span></div>${action(k, t)}${tip(k, t)}</li>`).join("\n")}
  </ul>
</dialog>
</body>
</html>
`;

/** A plain page to read: no film and no scripts. */
const policy = (lang, t) => `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(t.privacyTitle)}</title>
<meta name="description" content="${esc(t.privacyDescription)}">
<meta name="theme-color" content="#08090B">
<link rel="canonical" href="${origin}${t.privacyPath}">
<link rel="alternate" hreflang="${lang}" href="${origin}${t.privacyPath}">
<link rel="alternate" hreflang="${t.otherLang}" href="${origin}${strings[t.otherLang].privacyPath}">
<link rel="icon" href="/assets/icon.png">
<link rel="stylesheet" href="/style.css">
</head>
<body>
<div class="policy">
<header><a href="${t.path}">${t.home}</a><a href="${strings[t.otherLang].privacyPath}" lang="${t.otherLang}" hreflang="${t.otherLang}">${t.otherName}</a></header>
<article>
${policies[lang]}
</article>
</div>
</body>
</html>
`;

for (const [lang, t] of Object.entries(strings)) {
  fs.mkdirSync(path.join(dist, t.privacyPath), { recursive: true });
  fs.writeFileSync(path.join(dist, t.privacyPath, "index.html"), policy(lang, t));
}
fs.mkdirSync(path.join(dist, "en"), { recursive: true });
fs.cpSync(path.join(here, "assets"), path.join(dist, "assets"), { recursive: true });
for (const f of ["style.css", "app.js", "releases.mjs", "film.js", "_headers"]) fs.copyFileSync(path.join(here, f), path.join(dist, f));
fs.writeFileSync(path.join(dist, "index.html"), page("pl", strings.pl));
fs.writeFileSync(path.join(dist, "en", "index.html"), page("en", strings.en));
console.log("Built", path.relative(process.cwd(), dist) || dist, "with", Object.keys(files.found).join(", ") || "no files", testflight ? "and TestFlight" : "and no TestFlight link", androidTest ? "and the Android test" : "and no Android test");
