// Boty-zwierzęta: Stworek z rysunkiem za bryłą (uszy, rogi, ogon) i na twarzy (pysk, dziób). Wygląd zmienia data-pet na przodku (a Zwierzaki, b Sylwetki, c Maski).
// Rysunek jest nieruchomy i nie obraca się z bryłą, więc zwierzę zostaje sobą w każdym stanie. Kolory: --k0…--k4 bryły oraz --pa jasny, --pd ciemny, --px akcent.
import { EXTRA, FORM, WHO } from "../awatary/avatars.mjs";
const near6 = (a, at, w) => Math.exp(-((Math.atan2(Math.sin(a - at), Math.cos(a - at)) / w) ** 2)), up6 = -Math.PI / 2;
// Sylwetki: ta sama liczba punktów co inne kształty, więc płynnie przechodzą w „pracuje” i „błąd”.
Object.assign(FORM, {
  bobr: [(a) => .8 + .17 * near6(a, up6 - .78, .2) + .17 * near6(a, up6 + .78, .2) + .06 * near6(a, Math.PI / 2, .9), 2],
  zubr: [(a) => .76 + .3 * near6(a, up6 - 1.02, .17) + .3 * near6(a, up6 + 1.02, .17) + .1 * near6(a, Math.PI / 2, .5) + .08 * near6(a, up6, .5), 2],
  wiewiorka: [(a) => .74 + .26 * near6(a, up6 - .5, .15) + .26 * near6(a, up6 + .5, .15) + .3 * near6(a, Math.PI + .1, .42), 4],
  sowa: [(a) => .82 + .22 * near6(a, up6 - .72, .15) + .22 * near6(a, up6 + .72, .15) + .08 * near6(a, Math.PI / 2, .7), 3],
  bocian: [(a) => .72 + .3 * near6(a, Math.PI / 2, .16) + .12 * near6(a, up6, .5), -4],
});
const both = (d) => `${d}<g transform="matrix(-1 0 0 1 100 0)">${d}</g>`;
/** id: [nazwa, kształt bryły, odcień, siła koloru, środek twarzy, id w aplikacji, przesunięcie jasności, za bryłą, na twarzy] */
export const PETS = {
  bobr: ["Bóbr", "pebble", 52, .62, 43, "bot-pet-beaver", -.06,
    `<path class="d" d="M20 66C4 60-9 68-9 81c0 13 14 20 25 12 7-5 10-14 8-22z"/><path class="dt" style="stroke:var(--k1);opacity:.55" stroke-width="2.200" fill="none" d="M-3 74l17 17M5 68l13 16M-6 84l13-14M4 93l14-17"/>${both('<circle class="m" cx="20" cy="19" r="12.500"/><circle class="d" cx="21" cy="20" r="6.500"/>')}`,
    `<ellipse class="l" cx="50" cy="70" rx="21" ry="14.500"/><path class="w" d="M41.500 76h17v11.500a3 3 0 0 1-3 3h-11a3 3 0 0 1-3-3z"/><path class="dt" style="stroke:var(--pd)" stroke-width="1.800" d="M50 77v12.500"/><ellipse class="n" cx="50" cy="61.500" rx="8" ry="5.500"/>`],
  zubr: ["Żubr", "square", 32, .42, 50, "bot-pet-bison", -.17,
    `${both('<path d="M17 33C2 33-6 21-1 6" style="stroke:var(--pa)" stroke-width="9" stroke-linecap="round" fill="none"/><path class="m" d="M17 37C7 33 0 38-2 45c7 5 15 5 21 0z"/>')}<path class="d" d="M33 84c2 12 9 20 17 24 8-4 15-12 17-24z"/>`,
    `<path class="d" d="M20 31C19 16 33 5 50 5s31 11 30 26c-4 7-9 2-12 7-4 5-8-1-11 4-3 4-6 4-7 6-1-2-4-2-7-6-3-5-7 1-11-4-3-5-8 0-12-7z"/><ellipse class="l" cx="50" cy="78" rx="23" ry="13.500"/><ellipse class="n" cx="41" cy="77" rx="4" ry="5"/><ellipse class="n" cx="59" cy="77" rx="4" ry="5"/>`],
  wiewiorka: ["Wiewiórka", "drop", 38, 1.12, 50, "bot-pet-squirrel", -.02,
    `<path class="m" d="M30 97C4 100-12 82-8 58-5 42 5 38 3 26 2 17-6 13-12 15c4-13 24-16 32-3 8 14-2 24 2 38 4 12 14 18 18 26z"/><path class="dt" style="stroke:var(--k1);opacity:.8" stroke-width="5" stroke-linecap="round" fill="none" d="M22 86C4 82-1 66 4 54c4-10 11-16 8-29"/>${both('<path class="m" d="M22 34C17 20 19 6 26-5c9 6 16 16 17 27z"/><path class="d dt" d="M27 26c-2-8-1-15 1-20 4 4 7 10 8 16z"/>')}`,
    `${both('<ellipse class="l" cx="38" cy="74" rx="14.500" ry="12"/>')}<path class="w" d="M45.500 76h9v7a2.500 2.500 0 0 1-2.500 2.500h-4a2.500 2.500 0 0 1-2.500-2.500z"/><path class="n" d="M43.500 65.500h13c0 5-4 8-6.500 8s-6.500-3-6.500-8z"/>`],
  sowa: ["Sowa", "pill6", 288, .72, 45, "bot-pet-owl", -.05,
    `${both('<path class="m" d="M12 39C6 24 7 9 12-3c12 4 24 10 30 20z"/><path class="d" d="M9 52C-3 62-4 79 6 92c8-6 13-16 14-27z"/>')}`,
    `${both('<circle class="l" cx="32" cy="46.500" r="20.500"/><circle class="ring" cx="32" cy="46.500" r="17" fill="none" stroke-width="2.400"/>')}<path class="x" d="M50 55c5 3 7.500 7 6.500 11L50 77l-6.500-11c-1-4 1.500-8 6.500-11z"/><path class="dt" style="stroke:var(--k1);opacity:.75" stroke-width="3" stroke-linecap="round" fill="none" d="M34 82l5 4 5-4M56 82l5 4 5-4M45 90l5 4 5-4"/>`],
  bocian: ["Bocian", "round", 235, .1, 42, "bot-pet-stork", .24,
    `${both('<path class="n" d="M14 47C-2 56-5 78 5 97c10-3 19-13 22-26z"/><path class="dt" style="stroke:var(--k1);opacity:.35" stroke-width="2.200" fill="none" d="M4 66l11 15M2 78l9 12"/>')}<path style="fill:var(--k3)" d="M42 12C38 0 44-6 52-9c-2 6 0 8 6 8-5 3-6 7-5 13z"/>`,
    `<path class="x" d="M39 53c7-4 15-4 22 0 1 18-4 41-11 56-7-15-12-38-11-56z"/><path style="stroke:var(--xd)" stroke-width="2.200" stroke-linecap="round" fill="none" d="M50 62v38"/>${both('<ellipse class="n" cx="34.500" cy="43" rx="12" ry="16.500"/>')}`],
};
FORM.pill6 = [(a) => (Math.abs(Math.cos(a) / .9) ** 3 + Math.abs(Math.sin(a) / .92) ** 3) ** (-1 / 3), 1];
const art = (k, d) => `<svg class="pt ${k}" viewBox="0 0 100 100" aria-hidden="true">${d}</svg>`;
for (const [id, [n, shape, h, c, ey, app, , back, front]] of Object.entries(PETS)) { WHO[id] = [n, shape, h, c, ey, app]; EXTRA[id] = [art("bk", back), art("fr", front)]; }
