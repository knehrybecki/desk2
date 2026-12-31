// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { GraphCommit } from "@desk2/protocol";
import { api } from "@/lib/api";
import { ReviewHistory } from "./reviewHistory";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
let client: QueryClient;

const commit = (name: string, parent?: string): GraphCommit => ({
  commit: { hash: name.repeat(40), shortHash: name.repeat(8), authorName: "Ola", authorEmail: "ola@example.com", date: "2026-12-31T10:00:00+01:00", subject: `commit ${name}`, body: "" },
  parents: parent ? [parent.repeat(40)] : [], refs: "",
});
const settle = () => act(async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0)); });
/** The list, then the files of its first commit: git is asked for them a moment later. */
const loaded = async () => { for (let i = 0; i < 100 && !button("a.ts"); i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); }); };
const button = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.includes(text));
const title = () => host.querySelector(".rv-hist-title")?.textContent;

beforeEach(async () => {
  vi.spyOn(api, "reviewGraph").mockResolvedValue([commit("b", "a"), commit("a")]);
  vi.spyOn(api, "reviewCommitDiff").mockResolvedValue({ body: "", files: [{ path: "src/a.ts", oldPath: null, status: "modified", isBinary: false, added: 1, removed: 0, hunks: [] }] } as never);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  client = new QueryClient();
  await act(async () => root.render(<QueryClientProvider client={client}><ReviewHistory projectPath="/p" branch="main" onFileMenu={() => {}} /></QueryClientProvider>));
  await loaded();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  client.clear();
  vi.restoreAllMocks();
});

// `click()` gives the button no focus, as a click in WebKit.
it("Escape goes back from a file that was opened with the mouse", async () => {
  await act(async () => button("a.ts")!.click());
  await settle();
  expect(host.querySelector(".rv-commits")).toBeNull();
  expect(document.activeElement).toBe(button("← Histor"));
  await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  await settle();
  expect(host.querySelector(".rv-commits")).not.toBeNull();
  expect((document.activeElement as HTMLElement).dataset.hash).toBe("b".repeat(40));
});

it("an open file stays with its commit when a new commit comes", async () => {
  await act(async () => button("a.ts")!.click());
  vi.mocked(api.reviewGraph).mockResolvedValue([commit("c", "b"), commit("b", "a"), commit("a")]);
  await act(async () => { await client.invalidateQueries({ queryKey: ["review-commits"] }); });
  await settle();
  expect(title()).toBe("commit b");
});
