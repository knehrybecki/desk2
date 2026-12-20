// The 14 mockup screens and the route each one lives at.
export const SCREENS = [
  "start", "sesje", "rozmowa", "pliki", "workflow", "przeglad", "automaty",
  "glos", "skille", "konta", "zdalnie", "serwery", "docker", "opcje",
] as const;

export type Screen = (typeof SCREENS)[number];

export const SCREEN_ROUTE = {
  start: "/",
  sesje: "/sessions",
  rozmowa: "/rozmowa",
  pliki: "/pliki",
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
