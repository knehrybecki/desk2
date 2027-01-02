import type { MessageKey } from "@/i18n";

export type OptionTab = "general" | "notices" | "dropdown" | "shortcuts" | "agents" | "chat" | "browser" | "orchestration" | "projects" | "smooth" | "coffee" | "updates" | "features" | "onboarding" | "privacy";

/** The sections of Ustawienia in their four groups, with the path of their icon (24 × 24). */
export const OPTION_GROUPS: { name: MessageKey; items: [OptionTab, string][] }[] = [
  { name: "opt.g.look", items: [
    ["general", "M4 6h9m4 0h3M4 12h3m4 0h9M4 18h11m4 0h1M17 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0M11 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0m8 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0"],
    ["dropdown", "M3 4h18v16H3zM3 8h18m-9 3v6m-3-3 3 3 3-3"],
    ["shortcuts", "M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 12h.01M10 12h.01M14 12h.01M18 12h.01M8 15h8"],
  ] },
  { name: "opt.g.work", items: [
    ["agents", "M12 7V3H9M5 7h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2zM1 13h2m18 0h2M8 12v2m8-2v2"],
    ["chat", "M21 11a8 8 0 0 1-8 8H5l-3 3V11a8 8 0 0 1 8-8h3a8 8 0 0 1 8 8M7 9h10M7 13h6"],
    ["browser", "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zM2 12h20M12 2a15 15 0 0 1 0 20M12 2a15 15 0 0 0 0 20"],
    ["orchestration", "M9 3h6v5H9zM3 16h6v5H3zm12 0h6v5h-6zM12 8v4M6 16v-2h12v2"],
    ["projects", "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"],
  ] },
  { name: "opt.g.calm", items: [
    ["notices", "M10.268 21a2 2 0 0 0 3.464 0M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326"],
    ["coffee", "M17 8h1a4 4 0 1 1 0 8h-1M3 8h14v9a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4zM6 2v2m4-2v2m4-2v2"],
    ["smooth", "m12 14 4-4M3.34 19a10 10 0 1 1 17.32 0"],
  ] },
  { name: "opt.g.app", items: [
    ["updates", "M12 16V4m-5 5 5-5 5 5M4 14v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"],
    ["features", "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 17h6M17 14v6"],
    ["onboarding", "M9 6h11M9 12h11M9 18h11M4 6l1 1 2-2M4 12l1 1 2-2M4.5 18h.01"],
    ["privacy", "m12 2 8 3v6q0 7-8 11-8-4-8-11V5zM8 12l3 3 5-6"],
  ] },
];

/** The section that a link names: `#/settings?tab=agents`. */
export function linkedTab(search: unknown): OptionTab | undefined {
  const id = (search as { tab?: unknown }).tab;
  return OPTION_GROUPS.flatMap((g) => g.items).find(([i]) => i === id)?.[0];
}
