// The 12 window themes of the mockup (Artboard-k8x5 THEMES). The colours themselves live in
// @desk2/ui/styles/tokens.css as [data-theme="<id>"] blocks; this list only drives pickers and previews.
export interface WindowTheme {
  id: string;
  name: string;
  dark: boolean;
  base: string;
  accent: string;
  a1: string;
  a2: string;
}

export const DEFAULT_WINDOW_THEME = "obsidian";

export const WINDOW_THEMES: WindowTheme[] = [
  { id: "obsidian", name: "Obsydian", dark: true, base: "#0A0A0B", accent: "#8EA3C4", a1: "#1E1E22", a2: "#ECECEE" },
  { id: "zorza", name: "Noc", dark: true, base: "#090B10", accent: "#7F9CCF", a1: "#1C222C", a2: "#E8EBF0" },
  { id: "zachod", name: "Bursztyn", dark: true, base: "#0C0A09", accent: "#C2A06C", a1: "#221F1C", a2: "#EEEAE6" },
  { id: "glebia", name: "Głębia", dark: true, base: "#0A0D12", accent: "#7F9CD6", a1: "#1D2432", a2: "#E6EAF2" },
  { id: "neon", name: "Łupek", dark: true, base: "#0B0C0E", accent: "#8CAEB5", a1: "#20242A", a2: "#E9ECEF" },
  { id: "tokyo", name: "Indygo", dark: true, base: "#0C0C12", accent: "#9092D6", a1: "#1F202D", a2: "#E8E8F0" },
  { id: "las", name: "Las", dark: true, base: "#0A0C0B", accent: "#88AE97", a1: "#1D231F", a2: "#E7ECE8" },
  { id: "grafit", name: "Grafit", dark: true, base: "#0B0B0B", accent: "#C8C8C8", a1: "#202020", a2: "#EDEDED" },
  { id: "light", name: "Papier", dark: false, base: "#EDEDEF", accent: "#3E5C9A", a1: "#F4F4F6", a2: "#111113" },
  { id: "mgla", name: "Mgła", dark: false, base: "#E6E9ED", accent: "#416295", a1: "#EEF1F5", a2: "#0F1419" },
  { id: "sakura", name: "Piasek", dark: false, base: "#EDE9E3", accent: "#785B34", a1: "#F3EFE9", a2: "#1A1714" },
  { id: "kontrast", name: "Wysoki kontrast", dark: true, base: "#000000", accent: "#FFD60A", a1: "#1A1A1A", a2: "#FFFFFF" },
];

export function windowThemeById(id: string | undefined | null): WindowTheme {
  return WINDOW_THEMES.find((t) => t.id === id) ?? WINDOW_THEMES[0];
}

export function applyWindowTheme(id: string, root: HTMLElement = document.documentElement): void {
  const t = windowThemeById(id);
  root.dataset.theme = t.id;
  root.dataset.themeMode = t.dark ? "dark" : "light";
  root.style.colorScheme = t.dark ? "dark" : "light";
}
