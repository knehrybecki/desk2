// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setPrefs } from "@/state/prefs";

const fake = vi.hoisted(() => ({ invoke: vi.fn(), toast: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: fake.invoke }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => fake.toast }));
const projects = [
  { path: "/work/shop", name: "shop", worktreeOf: null },
  { path: "/work/shop-wt", name: "shop-wt", worktreeOf: "/work/shop" },
  { path: "/work/firm", name: "firm", worktreeOf: null },
];
vi.mock("@/state/deskContext", () => ({ useDesk: () => ({ projects }) }));

import { CloudSettings } from "./CloudSettings";

let root: Root;
let host: HTMLDivElement;
let given: Record<string, string[]>;
let rules: { auto: boolean; reserve: number; atOnce: number };
let available: string[];
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 5))));
const byLabel = (label: string) => document.querySelector<HTMLElement>(`[aria-label="${label}"]:not([role="group"])`)!;
const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent === text)!;
const click = async (el: HTMLElement) => {
  await act(async () => el.click());
  await settle();
};
const sent = (name: string) => fake.invoke.mock.calls.filter((c) => c[0] === name).map((c) => c[1]);

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  setPrefs({ lang: "pl" });
  given = {};
  available = ["claude"];
  rules = { auto: true, reserve: 20, atOnce: 2 };
  fake.invoke.mockImplementation(async (name: string, args: never) => {
    if (name === "cloud_status") return { ...rules, available, projects: (args as { paths: string[] }).paths.map((p) => given[p] ?? []) };
    if (name === "cloud_consent") given[(args as { path: string }).path] = (args as { services: string[] }).services;
    if (name === "cloud_rules") rules = args;
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<QueryClientProvider client={new QueryClient()}><CloudSettings /></QueryClientProvider>));
  await settle();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

describe("Options → Płynna praca → Chmura", () => {
  it("lists the projects without their worktrees, all without consent", () => {
    expect(sent("cloud_status")[0]).toEqual({ paths: ["/work/shop", "/work/firm"] });
    expect(host.querySelectorAll(".cl-project [aria-checked='false']")).toHaveLength(2);
    expect(host.querySelectorAll("input[type='checkbox']")).toHaveLength(0);
  });

  it("asks before a project may leave the computer, with no service chosen", async () => {
    await click(byLabel("Zgoda na chmurę: firm"));
    expect(document.body.textContent).toContain("Wysyłać „firm” do chmury?");
    expect((button("Zgadzam się") as HTMLButtonElement).disabled).toBe(true);
    // Only a service that works, and what Desk will answer in the owner's name.
    expect(document.querySelectorAll(".cl-consent input")).toHaveLength(1);
    expect(document.querySelector(".cl-consent")!.textContent).toContain("Dwa pytania Claude’a");
    await click(button("Anuluj"));
    expect(sent("cloud_consent")).toEqual([]);

    await click(byLabel("Zgoda na chmurę: firm"));
    await click(document.querySelector<HTMLElement>(".cl-consent input")!);
    await click(button("Zgadzam się"));
    expect(sent("cloud_consent")).toEqual([{ path: "/work/firm", services: ["claude"] }]);
    expect(byLabel("Zgoda na chmurę: firm").getAttribute("aria-checked")).toBe("true");
    expect(byLabel("Zgoda na chmurę: shop").getAttribute("aria-checked")).toBe("false");
  });

  it("is not there when no service works on this computer", async () => {
    available = [];
    // The key opens the screen anew, as after a restart.
    await act(async () => root.render(<QueryClientProvider key="again" client={new QueryClient()}><CloudSettings /></QueryClientProvider>));
    await settle();
    expect(host.textContent).toBe("");
  });

  it("takes a consent back at once", async () => {
    given = { "/work/shop": ["claude"] };
    await click(byLabel("Zostaw zapas limitu: więcej"));
    await click(byLabel("Zgoda na chmurę: shop"));
    expect(sent("cloud_consent")).toEqual([{ path: "/work/shop", services: [] }]);
  });

  it("keeps the rules within their limits and says when a change failed", async () => {
    await click(byLabel("Zostaw zapas limitu: mniej"));
    await click(byLabel("Zostaw zapas limitu: mniej"));
    expect(sent("cloud_rules").map((r) => r.reserve)).toEqual([15, 10]);
    expect((byLabel("Zostaw zapas limitu: mniej") as HTMLButtonElement).disabled).toBe(true);
    fake.invoke.mockImplementationOnce(async () => Promise.reject("Desk jest zablokowany"));
    await click(byLabel("Wysyłaj, gdy Mac jest zajęty"));
    expect(fake.toast).toHaveBeenCalledWith("Desk jest zablokowany");
    expect(byLabel("Wysyłaj, gdy Mac jest zajęty").getAttribute("aria-checked")).toBe("true");
  });
});
