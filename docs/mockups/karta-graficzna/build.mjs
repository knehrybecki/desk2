// node build.mjs <folder z plikami woff2 Inter> <plik wyniku>. Panel „dziś” używa prawdziwego cpu.css z aplikacji.
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
const [fonts, out] = process.argv.slice(2);
const here = import.meta.dirname, src = path.resolve(here, "../../../apps/desktop/src");
const read = (f) => readFileSync(f, "utf8");
const proto = read(path.join(src, "styles/desk-proto.css"));
const theme = (n) => proto.match(new RegExp(`\\[data-theme="${n}"\\] \\{([^}]*)\\}`))[1];
const face = ["400", "500", "600"].flatMap((w) => [["latin", "U+0000-00FF,U+2000-206F,U+20AC,U+2212"], ["latin-ext", "U+0100-02BA,U+1E00-1E9F"]]
  .map(([s, r]) => `@font-face{font-family:Inter;font-weight:${w};src:url(data:font/woff2;base64,${readFileSync(path.join(fonts, `inter-${s}-${w}-normal.woff2`)).toString("base64")}) format("woff2");unicode-range:${r}}`)).join("");

const ico = (d) => `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const I = {
  set: ico('<path d="M20 7h-9M14 17H5"/><circle cx="17" cy="17" r="3"/><circle cx="7" cy="7" r="3"/>'),
  cpu: ico('<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/>'),
  gpu: ico('<rect x="2" y="6" width="20" height="11" rx="2"/><circle cx="8" cy="11.5" r="2.5"/><circle cx="16" cy="11.5" r="2.5"/><path d="M5 17v3"/>'),
  ok: ico('<path d="M5 12.5l4.5 4.5L19 7.5"/>'),
};
const pl = (n) => n.toFixed(2).replace(".", ",");
const ring = (label, value, arcs) => {
  let from = 0;
  return `<figure class="cpu-ring"><svg viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="28"/>${arcs.map(([n, c]) => { const s = `<circle cx="32" cy="32" r="28" pathLength="100" style="stroke:${c}" stroke-dasharray="${Math.min(n, 100 - from)} 100" stroke-dashoffset="${-from}"/>`; from += n; return s; }).join("")}</svg><strong>${value}</strong><figcaption>${label}</figcaption></figure>`;
};
const wave = (end, seed) => Array.from({ length: 120 }, (_, i) => Math.max(2, Math.min(97, (i > 74 ? end : end * 0.5) + 7 * Math.sin(i / 3 + seed) + 5 * Math.sin(i * 1.7 + seed))));
const rows = (l) => l.map(([a, b]) => `<div class="cpu-row"><span>${a}</span><b>${b}</b></div>`).join("");
const dot = (c) => `<i style="background:${c}"></i>`;

const S = {
  calm: { c: 52, user: 9, sys: 4, gpu: 8, load: [2.41, 2.6, 2.75], heat: "ok", verdict: "Spokojnie", say: "Nic nie grzeje komputera.",
    lines: ["Od 75°C Desk zwalnia programy w sesjach."],
    top: [["WindowServer", 21, 6], ["Google Chrome Helper", 14, 2], ["claude", 11, 0, "Lista zamówień"], ["Desk 2", 9, 0]] },
  cpu: { c: 91, user: 71, sys: 13, gpu: 9, load: [19.2, 16.84, 11.3], heat: "cpu", verdict: "Grzeje procesor", say: "Zajęty w 84%, karta graficzna tylko w 9%.",
    lines: ["Desk zwalnia programy w sesjach (6), aż procesor spadnie do 68°C."], who: ["rustc", "Wydanie telefonu"], most: ["Wydanie telefonu", 742, "rustc"],
    top: [["rustc", 388, 0, "Wydanie telefonu"], ["rustc", 354, 0, "Wydanie telefonu"], ["WindowServer", 38, 7], ["claude", 24, 0, "Lista zamówień"], ["Google Chrome Helper", 12, 2]] },
  gpu: { c: 88, user: 18, sys: 7, gpu: 63, load: [4.62, 4.1, 3.55], heat: "gpu", verdict: "Grzeje karta graficzna", say: "Zajęta w 63%, procesor tylko w 25%.",
    lines: ["Desk zwalnia programy w sesjach (2), aż procesor spadnie do 68°C."], who: ["Google Chrome Helper (GPU)"], most: ["Lista zamówień", 41, "claude"],
    top: [["Google Chrome Helper (GPU)", 34, 41], ["WindowServer", 52, 16], ["Desk 2", 22, 4], ["llama-server", 6, 2, "Prywatny czat"], ["claude", 41, 0, "Lista zamówień"]] },
};
const header = `<header><h2>Procesor</h2><span class="cpu-cores">18 rdzeni</span><button type="button" class="icon-btn" aria-label="Ustawienia temperatury" title="Ustawienia temperatury">${I.set}</button></header>`;
const footer = "<footer>Odczyt co 2 s</footer>";
const owner = (o) => (o ? `<button type="button" class="cpu-owner" title="${o}">${o}</button>` : "");
const heatColor = (c) => (c >= 75 ? "var(--rose)" : c >= 65 ? "var(--amber)" : "var(--accent)");
const average = (l) => Math.round(l.reduce((a, b) => a + b) / l.length);

function panel(id, { now = true, sort } = {}) {
  const s = S[id], busy = s.user + s.sys, cpu = wave(busy, 1), gpu = wave(s.gpu, 2);
  const by = sort ?? (s.heat === "gpu" ? 2 : 1), top = now ? [...s.top].sort((a, b) => b[by] - a[by]) : [...s.top].sort((a, b) => b[1] - a[1]);
  const most = s.most ? `<p class="cpu-most">${now ? "Procesor najbardziej obciąża" : "Najbardziej obciąża"} ${owner(s.most[0])}: ${s.most[1]}%, głównie ${s.most[2]}</p>` : "";
  const verdict = `<section class="why" data-heat="${s.heat}"><span class="why-node">${I[s.heat]}</span><div><strong>${s.verdict}</strong><p>${s.say}</p>${s.who ? `<div class="why-who">Najwięcej: <span class="why-chip">${s.who[0]}</span>${owner(s.who[1])}</div>` : ""}</div></section>`;
  const head = (n, t) => `<button type="button" class="sortb" data-by="${n}" aria-pressed="${by === n}">${t}</button>`;
  return `<div class="cpu-panel${now ? " new" : ""}" role="dialog" aria-label="Procesor">${header.replace("Procesor</h2>", now ? "Procesor i karta graficzna</h2>" : "Procesor</h2>")}
${now ? verdict : ""}<section class="cpu-state">${s.lines.map((l) => `<p>${l}</p>`).join("")}</section>
<div class="cpu-rings">${ring("Temperatura", `${s.c}°C`, [[s.c, heatColor(s.c)]])}${ring(now ? "Procesor" : "Użycie", `${busy}%`, [[s.user, "var(--accent)"], [s.sys, "var(--cpu-system)"]])}${now ? ring("Karta graficzna", `${s.gpu}%`, [[s.gpu, "var(--gpu)"]]) : ""}${ring("Obciążenie", pl(s.load[0]), [[Math.min(100, (s.load[0] / 18) * 100), "var(--accent)"]])}</div>
<section><h3>Historia użycia</h3><p>${now ? `Ostatnie 10 minut, średnio: <span class="key">${dot("var(--accent)")}procesor ${average(cpu)}%</span> <span class="key">${dot("var(--gpu)")}karta ${average(gpu)}%</span>` : `Ostatnie 10 minut, średnio ${average(cpu)}%`}</p>
<svg class="cpu-chart" viewBox="0 0 120 100" preserveAspectRatio="none" aria-hidden="true"><line x1="0" x2="120" y1="50" y2="50" vector-effect="non-scaling-stroke"/>${cpu.map((h, i) => `<rect x="${i + 0.15}" width="0.7" y="${(100 - h).toFixed(1)}" height="${h.toFixed(1)}"/>`).join("")}${now ? `<polyline vector-effect="non-scaling-stroke" points="${gpu.map((h, i) => `${i + 0.5},${(100 - h).toFixed(1)}`).join(" ")}"/>` : ""}</svg>
<div class="cpu-row cpu-quiet"><span>10 min temu</span><span>teraz</span></div></section>
<div class="cpu-columns"><section><h3>Szczegóły</h3>${rows([[`${dot("var(--accent)")}Użytkownik`, `${s.user}%`], [`${dot("var(--cpu-system)")}System`, `${s.sys}%`], ["<i></i>Bezczynny", `${100 - busy}%`]])}</section><section><h3>Średnie obciążenie</h3>${rows([["1 minuta", pl(s.load[0])], ["5 minut", pl(s.load[1])], ["15 minut", pl(s.load[2])]])}</section></div>
<section><h3>Top procesy</h3>${most}${now ? `<div class="cpu-row cpu-quiet"><span>Proces</span><span class="heads">${head(1, "% rdzenia")}${head(2, "% karty")}</span></div>` : '<div class="cpu-row cpu-quiet"><span>Proces</span><span>% rdzenia</span></div>'}
<ol>${top.map((p) => `<li class="cpu-row" data-1="${p[1]}" data-2="${p[2]}"><span class="clip" title="${p[0]}">${p[0]}</span>${owner(p[3])}<b${now && by === 1 ? ' class="on"' : ""}>${p[1]}%</b>${now ? `<b${by === 2 ? ' class="on"' : ""}>${p[2] ? `${p[2]}%` : "–"}</b>` : ""}</li>`).join("")}</ol></section>${footer}</div>`;
}
// Windows i Linux: dziś panel ma tam tylko temperaturę.
const blind = (now, sys) => `<div class="cpu-panel${now ? " new" : ""}" role="dialog" aria-label="Procesor">${header.replace("18 rdzeni", "12 rdzeni").replace("Procesor</h2>", now ? "Procesor i karta graficzna</h2>" : "Procesor</h2>")}<section class="cpu-state"><p>Desk zwalnia programy w sesjach (3), aż procesor spadnie do 68°C.</p></section>
<div class="cpu-rings">${ring("Temperatura", "81°C", [[81, "var(--rose)"]])}${now ? ring("Karta graficzna", '<span class="none">brak<br>odczytu</span>', []) : ""}</div>${now ? `<section class="blind"><p>${sys}</p></section>` : ""}${footer}</div>`;
const chip = (t, c) => `<div class="desk-statusbar"><button type="button" class="cpu-chip" style="color:${c}">${t}</button></div>`;
const col = (title, text, body, mode = "") => `<div class="col ${mode}"><h4>${title}</h4><p class="muted">${text}</p>${body}</div>`;

const html = `<!doctype html><html lang="pl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Panel procesora: karta graficzna</title><style>${face}
:root,.dark{${theme("obsidian")}--shadow-menu:0 16px 40px -12px rgb(0 0 0/60%);color-scheme:dark}
.light{${theme("light")}--shadow-menu:0 16px 40px -14px rgb(15 23 42/28%);color-scheme:light}
:root{--font-sans:Inter,system-ui,sans-serif;--radius-md:8px;--radius-xl:12px}
${read(path.join(src, "components/cpu.css"))}
/* ===== nowe w panelu ===== */
.cpu-panel{--gpu:var(--accent-2)}
.new .cpu-rings{grid-template-columns:repeat(auto-fit,minmax(76px,1fr))}
.new{container-type:inline-size}
.new .cpu-chart polyline{fill:none;stroke:var(--gpu);stroke-width:2;stroke-linejoin:round}
.new .key{white-space:nowrap}.new .key i{display:inline-block;width:8px;height:8px;margin:0 4px 0 2px;border-radius:4px}
.new .heads{display:flex;gap:0}.new li.cpu-row{gap:0}.new li .cpu-owner{margin-right:0}.new .sortb{width:74px;min-height:20px;white-space:nowrap;padding:0;text-align:right;border-radius:4px;color:var(--fg-subtle)}
.new .sortb:hover{color:var(--fg)}.new .sortb[aria-pressed=true]{color:var(--fg);font-weight:600}.new .sortb[aria-pressed=true]::before{content:"↓ "}
.new li>b{width:74px;min-width:74px;margin-left:0;color:var(--fg-subtle)}.new li>b.on{color:var(--fg)}.new li>.clip{flex:1}.new li .cpu-owner{margin-left:0;max-width:32%}
@container (max-width:339px){.new .cpu-rings{grid-template-columns:1fr 1fr;row-gap:12px}.new .cpu-columns{grid-template-columns:1fr;gap:8px}.new li>b,.new .sortb{width:62px;min-width:62px}}
/* światło z Zorzy i węzeł z Nici; stoi w miejscu */
.why{--k:var(--emerald)}.cpu-panel section.why{display:flex;gap:12px;padding:12px 16px;border-bottom:1px solid var(--hairline)}
.why[data-heat=cpu]{--k:var(--accent)}.why[data-heat=gpu]{--k:var(--gpu)}
.why:not([data-heat=ok]){background:radial-gradient(300px 130% at 29px 25px,color-mix(in oklab,var(--k) 26%,transparent),transparent)}
.why-node{flex:none;display:grid;place-items:center;width:26px;height:26px;border-radius:50%;color:var(--k);background:color-mix(in oklab,var(--k) 16%,var(--canvas));box-shadow:inset 0 0 0 1px color-mix(in oklab,var(--k) 34%,transparent)}
.why:not([data-heat=ok]) .why-node{color:var(--canvas);background:var(--k);box-shadow:0 0 18px color-mix(in oklab,var(--k) 55%,transparent)}
.why div{min-width:0}.cpu-panel .why strong{display:block;font-size:14px;line-height:20px;font-weight:600}.why p{color:var(--fg-muted)}
.why-who{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-top:6px;color:var(--fg-muted)}
.why-chip,.why .cpu-owner{padding:0 8px;border-radius:8px;font-size:12px;line-height:22px;color:var(--fg);overflow-wrap:anywhere}
.why-chip{background:color-mix(in oklab,var(--k) 9%,var(--elevated));box-shadow:0 0 0 1px color-mix(in oklab,var(--k) 24%,var(--hairline))}.why .cpu-owner{border:1px solid var(--hairline-strong)}
.none{font-size:11px;line-height:13px;text-align:center;font-weight:400;color:var(--fg-muted)}.cpu-panel .blind p{font-size:12px;color:var(--fg-muted)}
/* ===== strona makiety ===== */
*{box-sizing:border-box}body{margin:0;background:var(--stage);color:var(--fg);font:13px/20px var(--font-sans)}main{max-width:1280px;margin:auto;padding:32px 24px 64px}
h1{font-size:24px;line-height:32px;margin:0 0 4px;font-weight:600}main>h2{font-size:18px;margin:36px 0 4px;font-weight:600}h4{margin:0;font-size:14px;font-weight:600}.muted{margin:0 0 12px;color:var(--fg-muted)}
button{font:inherit;color:inherit;background:none;border:0;cursor:pointer}button:focus-visible{outline:2px solid var(--focus-ring);outline-offset:2px}
.icon-btn{display:grid;place-items:center;width:28px;height:28px;padding:0;border-radius:8px;color:var(--fg-muted)}
.board{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,396px),1fr));gap:20px;align-items:start}
.col{padding:16px;border-radius:16px;background:var(--canvas);color:var(--fg);border:1px solid var(--hairline);min-width:0}.col>.muted{min-height:40px}
.col .cpu-panel{position:static;width:min(380px,100%);margin:0 auto}.desk-statusbar{width:min(380px,100%);margin:8px auto 0;font-size:11px}.desk-statusbar .cpu-chip{padding:2px 8px;border-radius:8px}
.win{position:relative;width:800px;max-width:100%;height:500px;border:1px solid var(--hairline-strong);border-radius:16px;overflow:hidden;background:var(--canvas)}.win .cpu-panel{position:absolute;left:8px;bottom:36px;max-height:448px}.win .desk-statusbar{position:absolute;left:8px;bottom:4px;width:auto;margin:0}
.tiny{width:304px;max-width:100%;margin:auto}ul{margin:0;padding-left:20px}li+li{margin-top:4px}ol li+li{margin-top:0}
</style></head><body><main>
<h1>Panel procesora: karta graficzna</h1><p class="muted">Panel otwiera się po kliknięciu temperatury na dolnym pasku. Teraz od razu mówi, co grzeje komputer.</p>
<h2>Dziś i po zmianie, ta sama chwila</h2><p class="muted">Komputer jest gorący, a procesor pracuje tylko w 25%.</p>
<div class="board">${col("Dziś", "Widać 88°C, ale nie widać, skąd się biorą.", panel("gpu", { now: false }) + chip("88° zwalniam: 2", "var(--rose)"))}${col("Po zmianie", "Na górze odpowiedź. Karta ma swoje kółko, linię w historii i kolumnę przy programach.", panel("gpu") + chip("88° karta 63% · zwalniam: 2", "var(--rose)"))}</div>
<h2>Pozostałe stany</h2><p class="muted">Kliknij „% rdzenia” albo „% karty”, żeby zmienić kolejność programów. Na początku jest ta, która pasuje do przyczyny.</p>
<div class="board">${col("Spokojnie", "Bez światła i bez alarmu.", panel("calm") + chip("52°", "var(--fg-muted)"))}${col("Gorąco przez procesor", "Widać też sesję, która go zajmuje.", panel("cpu") + chip("91° zwalniam: 6", "var(--rose)"))}</div>
<h2>Jasny wygląd</h2><p class="muted">Te same części, kolory z motywu Papier.</p><div class="board">${col("Gorąco przez kartę", "Fioletowy znaczy kartę graficzną.", panel("gpu"), "light")}${col("Gorąco przez procesor", "Niebieski znaczy procesor.", panel("cpu"), "light")}</div>
<h2>Windows i Linux, gdy nie da się odczytać karty</h2><p class="muted">Desk pokazuje tam dziś samą temperaturę. Gdy karta da się odczytać, jej kółko pokaże liczbę.</p>
<div class="board">${col("Dziś", "Sama temperatura.", blind(false))}${col("Windows, brak odczytu", "Desk mówi wprost, że nie wie.", blind(true, "Windows nie podał użycia karty graficznej, więc Desk nie wie, czy to ona grzeje."))}${col("Linux, brak odczytu", "To samo, z powodem.", blind(true, "Sterownik karty graficznej nie podaje jej użycia, więc Desk nie wie, czy to ona grzeje."))}</div>
<h2>Najmniejsze okno Deska (800 × 500)</h2><p class="muted">Odpowiedź i kółka są widoczne od razu, resztę się przewija.</p><div class="win">${panel("gpu")}${chip("88° karta 63% · zwalniam: 2", "var(--rose)")}</div>
<h2>Bardzo wąsko</h2><p class="muted">Kółka układają się po dwa. Długie nazwy skracają się, a pełną pokazuje najechanie myszą.</p><div class="tiny">${panel("gpu").replace('class="cpu-panel new"', 'class="cpu-panel new" style="position:static;width:100%"')}</div>
<h2>Jak Desk wybiera odpowiedź</h2><ul><li>Komputer jest gorący od progu, który masz ustawiony w Opcjach.</li><li>Wskazuje to, co jest bardziej zajęte: procesor albo kartę, jeśli przekracza 50%. Gdy oba przekraczają, pisze „Grzeje procesor i karta graficzna”.</li><li>Gdy żadne nie jest zajęte, pisze „Gorąco, ale nic mocno nie pracuje”, bo komputer może dopiero stygnąć.</li><li>Nic nie znika: wszystkie dzisiejsze części, ukrywanie ich w Opcjach i przejście do sesji zostają.</li></ul>
</main><script>document.addEventListener("click",(e)=>{const b=e.target.closest(".sortb");if(!b)return;const p=b.closest("section"),k=b.dataset.by,ol=p.querySelector("ol");p.querySelectorAll(".sortb").forEach((x)=>x.setAttribute("aria-pressed",x===b));[...ol.children].sort((x,y)=>y.dataset[k]-x.dataset[k]).forEach((li)=>{ol.append(li);li.querySelectorAll(":scope>b").forEach((x,i)=>x.classList.toggle("on",i+1==k))})})</script></body></html>`;
writeFileSync(out, html);
console.log(Math.round(html.length / 1024), "KB");
