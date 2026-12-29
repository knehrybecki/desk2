// The app itself, as it is built now. INSERT=1: the drawing that the owner accepted (only on the code of ce7e5aaa).
// node build.mjs <work folder with tools/node_modules/react-native-web> : the app with the new parts, then one HTML page.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { createRequire } from "node:module";
import { insert } from "./plugin.mjs";
import { BASE, FONTS, HAND } from "../telefon-2/html.mjs";
const here = import.meta.dirname, repo = path.resolve(here, "../../.."), before = path.join(here, "../telefon-2");
const work = path.resolve(process.argv[2]), tools = path.join(work, "tools");
const pnpm = path.join(repo, "node_modules/.pnpm"), pack = (start, name) => path.join(pnpm, fs.readdirSync(pnpm).find((d) => d.startsWith(start)), "node_modules", name);
const { build } = createRequire(path.join(pack("esbuild@", "esbuild"), "package.json"))("esbuild");
const mobile = path.join(repo, "apps/mobile"), native = path.join(before, "stubs/native.tsx");
const exact = {
  react: pack("react@19.3.1", "react"), "react-dom": pack("react-dom@19.3.1_react@19.3.1", "react-dom"),
  "react-native": path.join(before, "stubs/react-native.tsx"), "react-native-web": path.join(tools, "node_modules/react-native-web"),
  "react-native-safe-area-context": path.join(before, "stubs/area.tsx"), "react-native-webview": native, "@desk2/protocol": path.join(repo, "packages/protocol/src/index.ts"),
};
const lead = { name: "lead", setup(b) {
  // The stubs of the older mockup ask for its one computer: here they get several.
  b.onResolve({ filter: /^\.\.\/computer$/ }, (a) => (a.importer.includes("/telefon-2/stubs/") ? { path: path.join(here, "computers.ts") } : undefined));
  b.onResolve({ filter: /assets-registry/ }, () => ({ path: native }));
  b.onResolve({ filter: /^expo($|-)/ }, () => ({ path: native }));
  b.onResolve({ filter: /^@mobile\// }, (a) => b.resolve(path.join(mobile, a.path.slice(8)), { kind: a.kind, resolveDir: here }));
  b.onResolve({ filter: /^(react|react-dom|react-native[a-z-]*|@desk2\/protocol)(\/|$)/ }, (a) => {
    const parts = a.path.split("/");
    const [name, ...rest] = parts[0] === "@desk2" ? [parts.slice(0, 2).join("/"), ...parts.slice(2)] : parts;
    if (name === "@desk2/protocol" && rest.length) return b.resolve("./" + rest.join("/"), { kind: a.kind, resolveDir: path.join(repo, "packages/protocol") });
    if (!exact[name] || a.pluginData === "again") return;
    if (!rest.length && /\.tsx?$/.test(exact[name])) return { path: exact[name] };
    return b.resolve(["./" + path.basename(exact[name]), ...rest].join("/"), { kind: a.kind, resolveDir: path.dirname(exact[name]), pluginData: "again" });
  });
} };
await build({
  entryPoints: [path.join(here, "start.tsx")], outfile: path.join(work, "app.js"), bundle: true, minify: true, format: "iife", target: "safari16", jsx: "automatic", plugins: process.env.INSERT ? [lead, insert] : [lead], nodePaths: [path.join(mobile, "node_modules"), path.join(tools, "node_modules")],
  mainFields: ["browser", "module", "main"], conditions: ["browser", "import"], resolveExtensions: [".web.tsx", ".web.ts", ".web.js", ".tsx", ".ts", ".jsx", ".js", ".json"],
  loader: { ".png": "dataurl", ".jpg": "dataurl", ".js": "jsx" }, define: { "process.env.NODE_ENV": '"production"', __DEV__: "false", "process.env": "{}", "process.env.EXPO_OS": '"web"', global: "globalThis" }, logLevel: "error", legalComments: "none", tsconfigRaw: "{}",
});
const box = zlib.gzipSync(JSON.stringify({ app: fs.readFileSync(path.join(work, "app.js"), "utf8"), fonts: FONTS }), { level: 9 }).toString("base64");
const read = (f) => fs.readFileSync(path.join(here, f), "utf8"), js = (v) => JSON.stringify(v).replaceAll("</", "<\\/");
const html = read("page.html").replace("/*SCENES*/", () => read("scenes.js")).replace("/*HAND*/", () => js(HAND)).replace("/*BASE*/", () => js(BASE)).replace("<!--FIRST-->", () => { const f = path.join(work, "first.jpg"); return fs.existsSync(f) ? `<img class="first" alt="" src="data:image/jpeg;base64,${fs.readFileSync(f).toString("base64")}">` : ""; }).replace("<!--BOX-->", () => `<script type="application/octet-stream" id="box">${box}</script>`);
fs.writeFileSync(path.join(work, "makieta.html"), html);
console.log(`makieta.html ${(html.length / 1e6).toFixed(2)} MB`);
