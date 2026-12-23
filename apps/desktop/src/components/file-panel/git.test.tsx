// @vitest-environment happy-dom
// The Git icon beside a session opens Git in the side panel, as files and memory do.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { setPrefs } from "@/state/prefs";
import { FilePanelLayout } from "./FilePanel";

const navigate = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigate }));
vi.mock("@/state/deskContext", () => ({ useDesk: () => ({ sessions: [] }) }));
const toast = vi.hoisted(() => vi.fn());
vi.mock("@/components/ui/toast", () => ({ useToast: () => toast }));
vi.mock("./SessionNote", () => ({ SessionNote: () => null }));

let root: Root;
let host: HTMLDivElement;
const wait = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))));
const button = (name: string) => [...host.querySelectorAll<HTMLButtonElement>("button")]
  .find((b) => b.getAttribute("aria-label") === name || b.textContent?.trim() === name)!;
const click = async (name: string) => {
  expect(button(name), name).toBeTruthy();
  await act(async () => button(name).click());
  await wait();
};
const file = (path: string, staged: boolean) => ({
  path, origPath: null, indexStatus: staged ? "M" : null, worktreeStatus: staged ? null : "M",
  staged, unstaged: !staged, untracked: false, conflicted: false, state: "modified" as const, flag: "M",
});

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.restoreAllMocks();
  navigate.mockReset();
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });
  setPrefs({ lang: "pl" });
  let staged = false;
  vi.spyOn(api, "reviewStatus").mockImplementation(async () => ({ branch: "feat/x", headOid: "a", upstream: null, ahead: 1, behind: 0, files: [file("src/a.ts", staged)] }));
  vi.spyOn(api, "reviewStagePath").mockImplementation(async () => { staged = true; });
  vi.spyOn(api, "reviewCommit").mockResolvedValue("abc1234");
  vi.spyOn(api, "reviewDiff").mockResolvedValue([{
    path: "src/a.ts", oldPath: null, status: "modified", isBinary: false, added: 1, removed: 0,
    hunks: [{ header: "@@ -1 +1 @@", oldStart: 1, oldLines: 0, newStart: 1, newLines: 1, lines: [{ kind: "add", oldLine: null, newLine: 1, content: "const fresh = 1;", noNewline: false }] }],
  }]);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(
    <QueryClientProvider client={new QueryClient()}>
      <FilePanelLayout sessionKey="one" root="/p/one" tile="one" review={{ tile: "one" }}><p>rozmowa</p></FilePanelLayout>
    </QueryClientProvider>,
  ));
  await click("Git");
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("opens in the panel and leaves the session on the screen", async () => {
  expect(navigate).not.toHaveBeenCalled();
  expect(host.querySelector(".fp-git")?.textContent).toContain("feat/x");
  expect(host.textContent).toContain("rozmowa");
  await act(async () => host.querySelector<HTMLButtonElement>(".fp-git-file")!.click());
  await wait();
  expect(api.reviewDiff).toHaveBeenCalledWith("/p/one", false, "src/a.ts");
  expect(host.querySelector(".fp-git-diff")?.textContent).toContain("+const fresh = 1;");
});

it("commits what was staged, and only that", async () => {
  expect(button("Commit").disabled).toBe(true);
  await click("Stage: src/a.ts");
  const field = host.querySelector<HTMLTextAreaElement>(".fp-git-form textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, "fix: a");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("Commit");
  expect(api.reviewCommit).toHaveBeenCalledWith("/p/one", "fix: a");
  expect(field.value).toBe("");
});

it("still leads to the whole review", async () => {
  await click("Pełny przegląd");
  expect(navigate).toHaveBeenCalledWith(expect.objectContaining({ search: { tile: "one" } }));
});
