// node build.mjs <folder z plikami Inter> <folder node_modules Deska>. Wynik w dist/ (poza repo).
// Kolory, ruch, przyciski, karta zgody, pasek, ikony i Stworek są brane z kodu Deska, nie przepisane.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const here = import.meta.dirname, root = path.resolve(here, "../../.."), [fontDir, modules] = process.argv.slice(2);
const read = (f) => readFileSync(path.join(here, f), "utf8"), desk = (f) => readFileSync(path.join(root, f), "utf8");
mkdirSync(path.join(here, "dist"), { recursive: true });

// Prawdziwe ikony i śpiący Stworek jako gotowy HTML.
const store = path.join(modules, ".pnpm"), latest = (name) => path.join(store, readdirSync(store).filter((d) => d.startsWith(`${name}@`)).sort().at(-1), "node_modules");
const esbuild = createRequire(import.meta.url)(path.join(latest("esbuild"), "esbuild"));
const ICONS = ["IconSearch", "IconHome", "IconSessions", "IconChat", "IconMockup", "IconBot", "IconBolt", "IconBell", "IconLayers", "IconSliders"], ui = path.join(root, "packages/ui/src");
const out = path.join(here, "dist/desk.mjs");
await esbuild.build({
  stdin: { resolveDir: ui, loader: "tsx", contents: `import { renderToStaticMarkup as html } from "react-dom/server"; import * as I from "./icons"; import { AgentAvatar } from "./AgentAvatar"; import { installAvatarForms } from "./avatarForms";
export const icons = Object.fromEntries(${JSON.stringify(ICONS)}.map((n) => [n, html(I[n]({}))]));
export const face = html(<AgentAvatar id="bot-blob-blue" size={48} state="asleep" />);
const set = []; try { installAvatarForms({ style: { setProperty: (k, v) => set.push(k + ":" + v) } }); } catch (e) { console.error("kształty:", e.message); } export const forms = set.join(";");` },
  bundle: true, format: "esm", platform: "node", jsx: "automatic", outfile: out, logLevel: "error", nodePaths: [latest("react-dom"), latest("react")], alias: { "@desk2/protocol": path.join(root, "packages/protocol") },
  banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
});
const { icons, face, forms } = await import(pathToFileURL(out));
globalThis.DESK = { icons, face };
const { stage, fresh } = await import("./parts.mjs");

const font = (w, s, range) => `@font-face{font-family:Inter;font-weight:${w};src:url(data:font/woff2;base64,${readFileSync(path.join(fontDir, `inter-${s}-${w}-normal.woff2`)).toString("base64")}) format("woff2");unicode-range:${range}}`;
const fonts = [400, 500, 600].flatMap((w) => [font(w, "latin", "U+0000-00FF,U+2000-206F,U+20AC,U+2212"), font(w, "latin-ext", "U+0100-02BA,U+1E00-1E9F")]).join("\n");
const sheets = ["tokens", "desk-proto", "motion", "kit-coss", "kit-work", "avatars", "dictation", "drawing"].map((f) => desk(`packages/ui/src/styles/${f}.css`)).join("\n");
// Z arkusza aplikacji tylko lewy pasek i nagłówek strony.
const shell = desk("apps/desktop/src/styles/desk-proto.css").split("\n").filter((l) => /^(\.dock|\.dk|\.traffic|\.rail-traffic|\.page|\.hero-title)/.test(l)).join("\n");
const css = [fonts, `:root{${forms}}`, sheets, shell, read("page.css"), read("replay.css")].join("\n");
const js = `const DESK=${JSON.stringify({ icons, face })};\n${read("parts.mjs").replace(/^export /gm, "")}\n${read("run.js")}`;

const seg = (label, inner) => `<div class="pseg" role="group" aria-label="${label}">${inner}</div>`;
const pick = (attr, list, on = 0) => list.map(([id, text], i) => `<button type="button" class="pbtn" ${attr}="${id}" aria-pressed="${i === on}">${text}</button>`).join("");
const line = (label, list, on = -1) => `<div class="line"><span class="lab">${label}</span>${seg(label, pick("data-s", list, on))}</div>`;
const note = (title, ...text) => `<section class="box"><h3>${title}</h3>${text.map((t) => `<p>${t}</p>`).join("")}</section>`;
const html = `<!doctype html><html lang="pl" data-theme="obsidian"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Pokaż raz, Desk powtórzy</title><style>${css}</style></head><body><main>
<header class="top"><div><h1>Pokaż raz, Desk powtórzy</h1><p class="muted">Robisz coś raz. Desk zapamiętuje kroki i powtarza je sam, bez agenta i bez zużywania limitu.</p></div><div class="picks">${seg("Okno", pick("data-size-pick", [["wide", "Szerokie"], ["small", "800 × 500"]]))}${seg("Motyw", pick("data-mode", [["obsidian", "Ciemny"], ["light", "Jasny"]]))}</div></header>
<div><div class="hold"><div class="pc" data-size="wide" data-scene="desk">${stage(fresh())}</div></div></div>
<p class="say">Kliknij „Nagraj kroki” i zrób coś w programie. Nagrywanie i powtarzanie działają w tej makiecie naprawdę.</p>
<div class="line"><button type="button" class="btn-ghost demo">Pokaż nagrywanie za mnie</button><span class="lab">Program przy powtórce</span>${seg("Program przy powtórce", pick("data-variant-pick", [["same", "Taki sam"], ["moved", "Przyciski w innym miejscu"], ["renamed", "Inna nazwa przycisku"]]))}</div>
${line("Kroki", [["steps", "Lista i kroki"], ["list", "Sama lista"], ["edit", "Edycja kroku"], ["empty", "Pusto"]], 0)}
${line("Nagrywanie", [["first", "Zanim zaczniesz"], ["noperm", "Brak zgody macOS"], ["record", "Nagrywa"], ["secret", "Pole hasła"], ["recpause", "Pauza"]])}
${line("Powtórka", [["before", "Przed startem"], ["run", "Powtarza"], ["hold", "Mysz jest Twoja"], ["own", "Hasło"], ["ask", "Zgoda"], ["done", "Gotowe"], ["halted", "Zatrzymane"]])}
${line("Coś się zmieniło", [["lost", "Cel zniknął"], ["pick", "Wskaż nowy"], ["picked", "Wskazany"], ["agent", "Agent szuka"], ["found", "Agent znalazł"], ["window", "Nieznane okno"]])}
<h2>Jak to działa</h2>
<div class="notes">${note("Nazwa, nie miejsce", "Desk pamięta, że to przycisk „Eksportuj CSV” w oknie „Faktury”. Gdy okno się przesunie albo przyciski zamienią miejscami, i tak go znajdzie.", "Gdy nie ma pewności, staje. Nigdy nie klika „w to samo miejsce”.")}${note("Haseł nie ma w nagraniu", "W polu hasła Desk nie czyta klawiszy ani treści. Gdy nie wie, czy to pole hasła, traktuje je jak hasło.", "Przy powtórce czeka, aż wpiszesz je samodzielnie.")}${note("Zgoda za każdym razem", "Wysyłanie, płatność, usuwanie i publikacja pytają przy każdej powtórce. Gdy nie ma kto odpowiedzieć, powtórka staje przed tym krokiem.")}</div>
<h2>Do Twojej decyzji</h2>
<div class="notes">${note("Gdzie to mieszka", "Zakładka „Powtórki” w Automatyzacjach. Polecam, bo na pasku nie przybywa kolejny ekran.")}${note("Kolejność systemów", "Najpierw Mac, potem Windows, potem Linux X11. Na Linuksie z Wayland nagrywanie nie zadziała, bo system nie pozwala widzieć klawiszy i kliknięć.")}${note("Czego nie ma na początku", "Bez przeciągania, rysowania i uruchamiania o godzinie. Kroki działają w programach, które podają nazwy swoich przycisków.")}</div>
</main><script type="module">${js.replace(/<\/script/g, "<\\/script")}</script></body></html>`;
writeFileSync(path.join(here, "dist/pokaz-raz.html"), html);
console.log(Math.round(html.length / 1024), "KB", forms ? "" : "(brak kształtów Stworka)");
