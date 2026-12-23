// Every workspace screen and its route.
export const SCREENS = [
  "start", "sesje", "rozmowa", "makiety", "boty", "pliki", "przegladarka", "workflow", "przeglad", "automaty",
  "glos", "skille", "konta", "zdalnie", "serwery", "docker", "opcje",
] as const;

export type Screen = (typeof SCREENS)[number];

export const SCREEN_ROUTE = {
  start: "/",
  sesje: "/sessions",
  rozmowa: "/rozmowa",
  makiety: "/makiety",
  boty: "/bots",
  pliki: "/pliki",
  przegladarka: "/browser",
  workflow: "/workflow",
  przeglad: "/przeglad",
  automaty: "/automations",
  glos: "/glos",
  skille: "/skills",
  konta: "/accounts",
  zdalnie: "/remote",
  serwery: "/serwery",
  docker: "/docker",
  opcje: "/settings",
} as const satisfies Record<Screen, string>;

export function screenFromPath(path: string): Screen {
  const hit = (Object.entries(SCREEN_ROUTE) as [Screen, string][]).find(([, p]) => p === path);
  return hit ? hit[0] : "start";
}
