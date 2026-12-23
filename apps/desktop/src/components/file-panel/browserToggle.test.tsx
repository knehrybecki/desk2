// @vitest-environment happy-dom
// The globe at the right edge shows and hides the browser beside a session.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { closeBeside, linkState } from "@/lib/links";
import { setPrefs } from "@/state/prefs";
import { closeArtifact, openArtifact } from "@/routes/artifacts/artifactData";
import { FilePanelLayout } from "./FilePanel";

const desk = vi.hoisted(() => ({ sessions: [], locked: false, layout: { keys: {} as Record<string, string> } }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/state/deskContext", () => ({ useDesk: () => desk }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => vi.fn() }));
vi.mock("./SessionNote", () => ({ SessionNote: () => null }));
vi.mock("@/routes/artifacts/ArtifactViewer", () => ({ ArtifactPanel: () => <aside className="artifact" /> }));

let root: Root;
let host: HTMLDivElement;
const wait = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))));
const draw = async (path = "/p/one") => {
  await act(async () => root.render(
    <QueryClientProvider client={new QueryClient()}>
      <FilePanelLayout sessionKey="one" root={path} tile="one"><textarea /></FilePanelLayout>
    </QueryClientProvider>,
  ));
  await wait();
};
const named = (name: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);
const click = async (name: string) => {
  expect(named(name), name).not.toBeNull();
  await act(async () => named(name)!.click());
  await wait();
};
const pane = () => host.querySelector(".session-browser");

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });
  setPrefs({ lang: "pl" });
  desk.locked = false;
  desk.layout.keys = {};
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => {
    closeBeside();
    closeArtifact();
    root.unmount();
  });
  host.remove();
  vi.unstubAllGlobals();
});

it("shows and hides the browser, also without a project", async () => {
  for (const path of ["/p/one", ""]) {
    await draw(path);
    expect(pane()).toBeNull();
    await click("Pokaż przeglądarkę");
    expect(pane()).not.toBeNull();
    expect(named("Schowaj przeglądarkę")!.getAttribute("aria-pressed")).toBe("true");
    await click("Schowaj przeglądarkę");
    expect(pane()).toBeNull();
    expect(host.querySelector("textarea"), "the session stays").not.toBeNull();
  }
});

it("stands outside the pane, so the page has no way to cover it, also in the open file panel", async () => {
  await draw();
  await click("Pokaż przeglądarkę");
  const outside = () => {
    const button = named("Schowaj przeglądarkę")!;
    expect(pane()!.contains(button)).toBe(false);
    expect(pane()!.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  };
  outside();
  await act(async () => host.querySelector<HTMLButtonElement>(".fp-closed button")!.click());
  await wait();
  expect(host.querySelector(".file-panel-open")).not.toBeNull();
  outside();
  await click("Schowaj przeglądarkę");
  expect(pane()).toBeNull();
});

it("brings the browser back when an artifact took its place", async () => {
  await draw();
  await click("Pokaż przeglądarkę");
  await act(async () => openArtifact("plan", "panel"));
  expect(pane()).toBeNull();
  await click("Pokaż przeglądarkę");
  expect(pane()).not.toBeNull();
  expect(host.querySelector(".artifact")).toBeNull();
});

it("names the shortcut that is set, and does nothing while Desk is locked", async () => {
  desk.layout.keys = { preview: "⌘⇧W" };
  await draw();
  expect(named("Pokaż przeglądarkę")!.title).toMatch(/^Pokaż przeglądarkę · .*W$/);
  desk.locked = true;
  await draw();
  expect(named("Pokaż przeglądarkę")!.disabled).toBe(true);
  expect(linkState().open.size).toBe(0);
});
