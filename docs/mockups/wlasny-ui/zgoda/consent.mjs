// Prośba o zgodę: jedna treść, wygląd zmienia data-v (0 dziś, a Latarnia, b Dokument, c Pasek). Ten plik działa w budowaniu i na stronie.
const icon = (d, s = 18, w = 1.8) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const P = {
  shell: '<path d="m4 5 7 7-7 7M12 19h8"/>', edit: '<path d="m15 5 4 4M4 20l5-1L21 7a2 2 0 0 0 0-3l-1-1a2 2 0 0 0-3 0L5 15z"/>',
  publish: '<path d="M12 16V4m-5 5 5-5 5 5M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/>', delete: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5"/>',
  shield: '<path d="M12 3 5 6v5c0 4.500 3 8.300 7 10 4-1.700 7-5.500 7-10V6z"/>', done: '<path class="draw" d="m5 12.500 4.500 4.500L19 7.500"/>', no: '<path class="draw" d="M6 6l12 12M18 6 6 18"/>', tag: '<path d="M3 12V4h8l10 10-8 8zM7.500 8.500h.01"/>',
  mic: '<rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2m-7 9v3"/>', chat: '<path d="M4 4h16v12H9l-5 4z"/>', folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
};
const LONG = Array.from({ length: 12 }, (_, i) => `rm -rf build/orders/cache-${String(i + 1).padStart(2, "0")}`).join(" && \\\n");
export const ASK = {
  command: { icon: "shell", q: "Uruchomić to polecenie?", place: "~/projekty/sklep", req: "pnpm test orders", always: "„Zawsze” zezwoli w tej sesji: pnpm test" },
  file: { icon: "edit", q: "Zmienić ten plik?", place: "~/projekty/sklep", diff: ["orders/query.ts", [["", "12", "const orders = await db.orders.list();"], ["-", "13", "for (const o of orders) await loadPositions(o);"], ["+", "13", "const counts = await db.positions.countBy(orders);"]]], always: "„Zawsze” zezwoli w tej sesji na zmiany w plikach" },
  publish: { icon: "publish", brake: true, q: "Zezwolić: publikacja w sieci?", place: "~/projekty/sklep", will: [["publish", "Wyśle zmiany do", "origin/main"], ["tag", "Wyda wersję", "2.4.0"]], req: "git push origin main && pnpm release --tag v2.4.0" },
  delete: { icon: "delete", brake: true, q: "Zezwolić: trwałe usunięcie?", place: "~/projekty/sklep", will: [["delete", "Usunie folder", "build/orders"], ["delete", "Usunie folder", "build/cache"]], req: "rm -rf build/orders build/cache" },
  long: { icon: "shell", brake: true, q: "Zezwolić: trwałe usunięcie?", place: "~/projekty/sklep", will: [["delete", "Usunie foldery", "12"]], req: LONG },
  live: { icon: "mic", q: "Wysłać tę wiadomość do sesji?", from: "Rozmowa na żywo · Desk nie usłyszał od Ciebie tego polecenia", will: [["chat", "Sesja", "Wolna lista zamówień"], ["folder", "Projekt", "sklep"]], req: "Usuń stare gałęzie po scaleniu i wypchnij zmiany na main." },
  off: { icon: "shell", q: "Uruchomić to polecenie?", place: "~/projekty/sklep", req: "pnpm test orders", off: "Brak połączenia z tym komputerem. Odpowiesz, gdy wróci." },
};
/** Po odpowiedzi zostaje jedna linia. */
export const SAID = { yes: ["done", "Zezwolono"], always: ["done", "Zezwolono zawsze"], no: ["no", "Odrzucono"] };
/** O co pytał agent, w jednej linii. */
export const about = (s) => ASK[s].diff?.[0] ?? ASK[s].req.split("\n")[0];

export function card(s, asked = "command") {
  if (SAID[s]) return `<p class="ans" data-is="${s === "no" ? "no" : "yes"}" role="status"><span class="amk">${icon(P[SAID[s][0]], 14, 2.6)}</span>${SAID[s][1]}: ${about(asked)}</p>`;
  const a = ASK[s];
  const what = a.diff
    ? `<div class="diff"><div class="dh">${icon(P.edit, 13)}<b>${a.diff[0]}</b><span class="pl2">+1</span><span class="mi2">−1</span></div>${a.diff[1].map(([k, n, t]) => `<div class="dl" data-k="${k}"><i>${n}</i><u>${k === "-" ? "−" : k}</u>${t}</div>`).join("")}</div>`
    : `<pre tabindex="0" aria-label="Czego dotyczy prośba">${a.req}</pre>`;
  return `<div class="lamp" aria-hidden="true"><i></i><i></i><i></i></div><div class="edge" aria-hidden="true"></div>
<header><span class="med" aria-hidden="true">${icon(P[a.icon], 20)}</span><div class="ttl"><b>${a.q}</b><span class="pla">${a.from ?? `Claude · ${a.place}`}</span></div>${a.brake ? `<span class="tag">${icon(P.shield, 13, 2)}Hamulec</span>` : ""}</header>
<div class="body">${a.will ? `<h4>${s === "live" ? "Dokąd" : "Co się stanie"}</h4><ul>${a.will.map(([k, t, x]) => `<li>${icon(P[k], 15)}<span>${t}</span><code>${x}</code></li>`).join("")}</ul>` : ""}${what}${a.always ? `<p class="alw">${a.always}</p>` : ""}${a.off ? `<p class="off" role="status">${a.off}</p>` : ""}</div>
<footer><button type="button" class="yes"${a.off ? " disabled" : ""}>Zezwól</button>${a.always ? `<button type="button" class="alwb">Zawsze</button>` : ""}<button type="button" class="no"${a.off ? " disabled" : ""}>Odrzuć</button><span class="gr"></span><button type="button" class="raw">${a.diff ? "Pokaż diff" : "Pokaż pełne żądanie"}</button></footer>`;
}
