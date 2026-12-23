// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ToastProvider } from "@/components/ui/toast";
import { WorktreeDiskNotice } from "@/components/WorktreeDiskNotice";
import { DISK_KEY, worktreeDisk, type DiskTask, type DiskView, type DiskVolume } from "@/lib/worktreeDisk";
import { setPrefs } from "@/state/prefs";
import { WorktreeDiskSection } from "./WorktreeDiskSection";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const space = { free: 9.27e11, total: 1e12, low: false };
const mac = { free: 4.8e10, total: 5e11, low: false };
const HERE: DiskView = { chosen: null, mac, tasks: [], paused: [], disks: [], locked: false };
const chosen = { id: "A", name: "agents", mount: "/Volumes/agents", present: true, encrypted: false, space };
const known = { id: "A", name: "agents", mount: "/Volumes/agents", present: true, was: [], folders: {} };
const ssd: DiskVolume = { id: "A", name: "agents", mount: "/Volumes/agents", format: "APFS", kind: "SSD na USB", free: 9.27e11, total: 1e12, encrypted: false, problem: null };
const stick: DiskVolume = { ...ssd, id: "B", name: "PENDRIVE", format: "exFAT", problem: "exFAT nie ma dowiązań symbolicznych." };
const task: DiskTask = { id: "t1", kind: "session", project: "/p/crm", branch: "feat/x", disk: "agents", state: "waiting", path: null, error: null };

let host: HTMLDivElement;
let root: Root;
let qc: QueryClient;
let now: DiskView;
const flush = () => act(async () => { await new Promise((done) => setTimeout(done, 5)); });
const show = async (node: ReactNode, view: DiskView) => {
  now = view;
  qc.setQueryData(DISK_KEY, view);
  await act(async () => root.render(<QueryClientProvider client={qc}><ToastProvider>{node}</ToastProvider></QueryClientProvider>));
  await flush();
};
const button = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === text);
const press = async (text: string) => { await act(async () => button(text)!.click()); await flush(); };

beforeEach(() => {
  setPrefs({ lang: "pl" });
  vi.stubGlobal("navigator", { ...navigator, platform: "MacIntel" });
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.spyOn(worktreeDisk, "state").mockImplementation(async () => now);
  vi.spyOn(worktreeDisk, "volumes").mockResolvedValue([ssd, stick]);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("lists the disks with their space, and says why one cannot be chosen", async () => {
  const choose = vi.spyOn(worktreeDisk, "choose").mockImplementation(async () => (now = { ...HERE, chosen, disks: [known] }));
  await show(<WorktreeDiskSection />, HERE);
  const radios = () => [...host.querySelectorAll<HTMLInputElement>("input[type=radio]")];
  expect(radios().map((r) => [r.checked, r.disabled])).toEqual([[true, false], [false, false], [false, true]]);
  expect(host.textContent).toContain("927 GB wolne z 1,0 TB · SSD na USB · APFS");
  expect(host.textContent).toContain("exFAT nie ma dowiązań symbolicznych.");
  expect(button("Wysuń bezpiecznie")).toBeUndefined();
  await act(async () => radios()[1].click());
  await flush();
  expect(choose).toHaveBeenCalledWith("A");
  expect(radios()[1].checked).toBe(true);
  expect(host.textContent).toContain("Dysk nie jest zaszyfrowany");
});

it("keeps a chosen disk that is not plugged in on the list", async () => {
  vi.mocked(worktreeDisk.volumes).mockResolvedValue([]);
  await show(<WorktreeDiskSection />, { ...HERE, chosen: { ...chosen, present: false }, disks: [{ ...known, present: false }] });
  expect(host.textContent).toContain("agentsnie jest podłączony");
  expect(button("Wysuń bezpiecznie")).toBeUndefined();
});

it("says who uses the disk before it stops anything", async () => {
  const users = vi.spyOn(worktreeDisk, "users").mockResolvedValue({ sessions: ["crm-claude-1"], programs: ["node (12)"] });
  const eject = vi.spyOn(worktreeDisk, "eject").mockResolvedValue();
  await show(<WorktreeDiskSection />, { ...HERE, chosen, disks: [known] });
  await press("Wysuń bezpiecznie");
  expect(host.textContent).toContain("crm-claude-1");
  expect(host.textContent).toContain("node (12)");
  // With a foreign program the disk would not go, so the sessions are not stopped for nothing.
  expect(button("Wstrzymaj sesje i wysuń")).toBeUndefined();
  users.mockResolvedValue({ sessions: ["crm-claude-1"], programs: [] });
  await press("Sprawdź ponownie");
  expect(eject).not.toHaveBeenCalled();
  await press("Wstrzymaj sesje i wysuń");
  expect(eject).toHaveBeenCalledWith(true);
  users.mockResolvedValue({ sessions: [], programs: [] });
  await press("Wysuń bezpiecznie");
  expect(eject).toHaveBeenLastCalledWith(false);
});

it("moves one worktree at a time, and never one that somebody works in", async () => {
  vi.spyOn(worktreeDisk, "movable").mockResolvedValue([
    { project: "/p/crm", path: "/p/crm-worktrees/a", branch: "a", bytes: 3e9, busy: null },
    { project: "/p/crm", path: "/p/crm-worktrees/b", branch: "b", bytes: 2e9, busy: "Pracuje w nim sesja." },
  ]);
  const move = vi.spyOn(worktreeDisk, "move").mockResolvedValue("/Volumes/agents/crm-worktrees/a");
  await show(<WorktreeDiskSection />, { ...HERE, mac: { ...mac, free: 1e10, low: true }, chosen, disks: [known] });
  expect(host.textContent).toContain("Na tym komputerze zostało mało miejsca: 10 GB.");
  expect(worktreeDisk.movable).not.toHaveBeenCalled();
  await press("Przenieś nieużywane worktree na dysk");
  const rows = [...host.querySelectorAll("button")].filter((b) => b.textContent === "Przenieś");
  expect(rows.map((b) => b.disabled)).toEqual([false, true]);
  await press("Przenieś");
  expect(move.mock.calls).toEqual([["/p/crm", "/p/crm-worktrees/a", true]]);
});

it("shows what waits for the disk and lets the owner do it here", async () => {
  const here = vi.spyOn(worktreeDisk, "here").mockImplementation(async () => { now = HERE; return task; });
  const notice = (locked = false) => <WorktreeDiskNotice locked={locked} onOptions={() => {}} />;
  await show(notice(), { ...HERE, tasks: [task, { ...task, id: "t2", kind: "step", branch: "wf/x" }] });
  expect(host.textContent).toContain("Czeka na dysk „agents”");
  expect(host.textContent).toContain("crm · feat/x");
  expect([...host.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Zrób na tym komputerze", "Nie rób tego", "Zrób na tym komputerze", "Później"]);
  await press("Zrób na tym komputerze");
  expect(here).toHaveBeenCalledWith("t1");
  expect(host.querySelector("article")).toBeNull();
  await show(notice(true), { ...HERE, tasks: [task] });
  expect(host.querySelector("article")).toBeNull();
});

it("tells of paused sessions and little space until the owner puts it away", async () => {
  const onOptions = vi.fn();
  await show(<WorktreeDiskNotice locked={false} onOptions={onOptions} />, {
    ...HERE, mac: { ...mac, free: 1e10, low: true }, chosen: { ...chosen, present: false }, disks: [{ ...known, present: false }],
    paused: [{ slug: "a", path: "/Volumes/agents/x", busy: true, disk: "A" }],
  });
  expect(host.textContent).toContain("Dysk „agents” jest odłączony");
  expect(host.textContent).toContain("Wstrzymane sesje: 1.");
  await press("Później");
  expect(host.textContent).not.toContain("jest odłączony");
  await press("Zobacz, co przenieść");
  expect(onOptions).toHaveBeenCalledOnce();
  expect(host.querySelector("article")).toBeNull();
});
