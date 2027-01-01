// node docs/mockups/wspolna-pamiec-projektu/build.mjs [ścieżka do HTML]
// DESK_DEPS może wskazywać katalog repozytorium z zainstalowanymi zależnościami.
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { prototype } from "./view.mjs";

const here = import.meta.dirname;
const root = resolve(here, "../../..");
const app = resolve(process.env.DESK_DEPS || root, "apps/desktop");
const require = createRequire(join(app, "package.json"));
const { buildSync } = createRequire(require.resolve("vite"))("esbuild");
const { renderToStaticMarkup } = require("react-dom/server");
const { createElement } = require("react");
const icons = require("lucide-react");
const ui = join(root, "packages/ui/src");
const read = file => readFileSync(file, "utf8");

// Używamy prawdziwych Stworków i Tafli. Do karty Deska trafia też pierwszy widok bez JS.
const result = buildSync({
  stdin: { contents: 'export * from "./AgentAvatar"; export * from "./avatarForms"', resolveDir: ui },
  alias: { "@desk2/protocol": join(root, "packages/protocol") },
  platform: "node", format: "cjs", external: ["react", "react/*"],
  bundle: true, write: false, jsx: "automatic",
});
const mod = {};
new Function("module", "require", result.outputFiles[0].text)(mod, require);
const { AgentAvatar, installAvatarForms } = mod.exports;
let forms = "";
installAvatarForms({ style: { setProperty(key, value) { forms += key + ":" + value + ";"; } } });
const assets = {};
for (const id of ["claude", "codex", "antigravity", "mistral", "desk"]) {
  assets[id] = renderToStaticMarkup(createElement(AgentAvatar, { id, size: id === "desk" ? 48 : 24 }));
}
for (const id of [
  "BookOpen", "Folder", "Globe", "GitBranch", "PanelRight", "X", "Eye", "Plus", "Pin", "PinOff",
  "Pencil", "Trash2", "Check", "ChevronLeft", "ChevronRight", "ShieldCheck", "Info", "LockKeyhole",
  "TriangleAlert", "Search", "RotateCcw", "Moon", "Sun", "Monitor", "CodeXml", "NotebookPen",
  "LoaderCircle", "List", "CircleOff", "FileText", "UserRound", "Inbox", "CircleCheck",
]) {
  assets[id] = renderToStaticMarkup(createElement(icons[id], { size: 16, strokeWidth: 1.8, "aria-hidden": true }));
}
let css = "";
for (const weight of [400, 500, 600]) {
  for (const set of ["latin", "latin-ext"]) {
    const file = require.resolve(`@fontsource/inter/files/inter-${set}-${weight}-normal.woff2`);
    const range = set === "latin-ext" ? "U+0100-024F" : "U+0000-00FF,U+2000-206F";
    css += `@font-face{font-family:Inter;font-weight:${weight};unicode-range:${range};src:url(data:font/woff2;base64,${readFileSync(file).toString("base64")}) format("woff2")}\n`;
  }
}
for (const name of ["tokens", "motion", "kit-coss", "avatars"]) css += read(join(ui, "styles", name + ".css"));
css += ":root{" + forms + "}\n" + read(join(here, "view.css"));
const output = resolve(process.argv[2] || ".dot-tmp/wspolna-pamiec.html");
mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, `<!doctype html>
<html lang="pl" data-theme="zorza"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Wspólna pamięć projektu · Desk</title>
<style>${css}</style>
<body class="desk-ui">${prototype(assets, true)}
<script>(${prototype.toString()})(${JSON.stringify(assets).replaceAll("<", "\\u003c")})</script></body></html>`);
console.log(output);
