// Builds the download page into site/dist: node site/build.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import strings from "./strings.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.join(here, "dist");
const origin = "https://hejdesk.pages.dev";
const repo = "https://github.com/knehrybecki/desk2";
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");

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
<script src="/app.js" defer></script>
</head>
<body data-text="${esc(JSON.stringify({ version: t.version, download: t.download, soon: t.soon, getFor: t.getFor, failed: t.failed, none: t.none, names: Object.fromEntries(Object.entries(t.systems).map(([k, v]) => [k, v[0]])) }))}">
<header class="bar">
  <a class="brand" href="${t.path}"><img src="/assets/logo.png" width="36" height="36" alt="">Hej Desk</a>
  <a href="${t.other}" lang="${t.otherLang}" hreflang="${t.otherLang}">${t.otherName}</a>
</header>
<main>
  <section class="mark">
    <div class="slab">
      <h1>${t.h1}</h1>
      <div>
        <p class="lead">${t.lead}</p>
        <p class="act"><a class="get" id="get" href="#download">${t.get}</a><a class="else" href="#download">${t.all}</a></p>
        <p class="small">${t.free} <span id="hero-version"></span></p>
      </div>
    </div>
    <div class="petal">
      <span class="eye" aria-hidden="true"></span>
      <div class="call">
        <p class="who"><b>${t.callName}</b> ${t.callState}</p>
        ${t.call.map((c) => `<p class="says">${c}</p>`).join("\n        ")}
        <p class="says you">${t.you}</p>
      </div>
    </div>
    <div class="steel"><img src="/assets/start-${lang}.webp" width="2000" height="1250" alt="${esc(t.heroShot)}"></div>
  </section>
${t.parts.map((p) => `  <section class="part ${p.img ? `part-${p.img}` : "part-text"}">
    <div class="words"><h2>${p.h}</h2><p>${p.p}</p></div>${p.img ? `
    <img src="/assets/${p.img}-${lang}.webp" ${p.img === "chat" ? 'width="1670" height="1690"' : 'width="2000" height="1250"'} loading="lazy" alt="${esc(p.alt)}">` : ""}
  </section>`).join("\n")}
  <section class="files" id="download">
    <div class="words"><h2>${t.dlH}</h2><p id="version" role="status"></p></div>
    <ul>
${Object.entries(t.systems).map(([k, [name, note]]) => `      <li data-system="${k}"><b>${name}</b><span>${note}</span><a class="file" href="${repo}/releases">${k === "ios" ? t.soon : t.download}</a></li>`).join("\n")}
    </ul>
  </section>
  <section class="need">
    <h2>${t.needH}</h2>
    <ul>${t.need.map((n) => `<li>${n}</li>`).join("")}</ul>
  </section>
</main>
<footer><a href="${repo}">${t.source}</a><a href="${repo}/releases">${t.releases}</a><a href="${repo}/blob/main/LICENSE">${t.license}</a></footer>
</body>
</html>
`;

fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(path.join(dist, "en"), { recursive: true });
fs.cpSync(path.join(here, "assets"), path.join(dist, "assets"), { recursive: true });
for (const f of ["style.css", "app.js", "_headers"]) fs.copyFileSync(path.join(here, f), path.join(dist, f));
fs.writeFileSync(path.join(dist, "index.html"), page("pl", strings.pl));
fs.writeFileSync(path.join(dist, "en", "index.html"), page("en", strings.en));
console.log("Built", path.relative(process.cwd(), dist) || dist);
