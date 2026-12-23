// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Layout } from "@desk2/protocol";

const fake = vi.hoisted(() => ({ layout: {} as Record<string, unknown>, events: ["approval", "finished", "botReply"], savePush: vi.fn(async (_: unknown) => {}) }));
vi.mock("@/state/deskContext", () => ({ useDesk: () => ({
  layout: fake.layout, sessions: [{ slug: "crm", title: "Faktury" }], hiddenSessions: [],
  updateLayout: async (patch: object | ((l: object) => object)) => { fake.layout = { ...fake.layout, ...(typeof patch === "function" ? patch(fake.layout) : patch) }; },
}) }));
vi.mock("@/state/notices", () => ({ useNotices: () => ({ view: { rows: [] } }) }));
vi.mock("@/state/sessionParity", () => ({ storedSessionKey: () => "key" }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => () => {} }));
vi.mock("@/dc/useTr", () => ({ useTr: () => (text: string) => text }));
vi.mock("@/lib/api", () => ({ api: {}, isTauriRuntime: () => false }));
vi.mock("./remoteNativeApi", () => ({ remoteNative: { savePush: fake.savePush } }));
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: async () => {} }),
  useQuery: ({ queryKey: [key] }: { queryKey: string[] }) => ({ data: key === "remote-push" ? { server: "s", preferences: { events: fake.events, quiet: false, quietStart: 0, quietEnd: 0 } } : [{ id: "b1", name: "Majster" }] }),
}));

import { NoticesSection } from "./NoticesSection";

let host: HTMLDivElement;
let root: Root;
const show = () => act(async () => root.render(<NoticesSection />));
const at = (label: string) => host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!;
const isOn = (label: string) => at(label).getAttribute("aria-checked") === "true";
const click = async (label: string) => { await act(async () => at(label).click()); await show(); };
const notices = () => (fake.layout as unknown as Layout).notices!;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  fake.layout = { titles: {}, muted: [], notifications: true };
  fake.events = ["approval", "finished", "botReply"];
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.clearAllMocks(); });

it("has a switch for every kind at every place, and only the short answers off on the phone", async () => {
  await show();
  expect(host.querySelectorAll(".no-row [role=switch]")).toHaveLength(24);
  const off = [...host.querySelectorAll(".no-row [role=switch]")].filter((s) => s.getAttribute("aria-checked") === "false");
  expect(off.map((s) => s.getAttribute("aria-label"))).toEqual(["Krótka odpowiedź · Telefon"]);
  await click("Bot skończył · Mac");
  expect(notices().macOff).toEqual(["botReply"]);
});

it("keeps the three choices of the owner", async () => {
  await show();
  await click("Telefon dzwoni także, gdy pracujesz w Desku");
  await click("Wyciszone dalej proszą o zgodę i pytają");
  const time = host.querySelector("select")!;
  await act(async () => { time.value = "300"; time.dispatchEvent(new Event("change", { bubbles: true })); });
  await show();
  expect(notices()).toMatchObject({ phoneWhileHere: false, mutedAsks: false, longAfter: 300 });
  expect(host.textContent).toContain("Praca dłuższa niż 5 min");
});

it("opens one kind for the phone where the old common switch is off, and leaves the others off", async () => {
  fake.events = ["botReply"];
  await show();
  expect(isOn("Sesja skończyła · Telefon")).toBe(false);
  await click("Sesja skończyła · Telefon");
  expect(fake.savePush).toHaveBeenCalledWith({ server: "s", token: null, preferences: expect.objectContaining({ events: ["botReply", "finished"] }) });
  expect([...notices().phoneOff].sort()).toEqual(["failed", "short", "summary"]);
});

it("lists what is muted and turns it on again", async () => {
  fake.layout.muted = ["bot:b1", "crm"];
  await show();
  await click("Włącz: Majster");
  expect(fake.layout.muted).toEqual(["crm"]);
  await click("Włącz: Faktury");
  expect(host.textContent).toContain("Nic nie jest wyciszone.");
});
