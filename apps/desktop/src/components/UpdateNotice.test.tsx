// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Update, UpdateCheckResult } from "@desk2/protocol";
import { api } from "@/lib/api";
import { setPrefs } from "@/state/prefs";
import { UpdateDialog } from "./overlays";
import { Rail } from "./Rail";
import { UpdateNotice, useUpdateNotice } from "./UpdateNotice";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const found = (version: string, more: Partial<Update> = {}): UpdateCheckResult => ({ status: "available", version, notes: "", url: "https://example.com", installable: true, ...more }) as UpdateCheckResult;
const MINUTE = 60_000;
let host: HTMLDivElement;
let root: Root;

/** Wired as in Shell: the card, the button on the rail and the dialog that both of them open. */
function Probe({ check }: { check: () => Promise<UpdateCheckResult> }) {
  const { update, notice, dismiss, skip, refresh } = useUpdateNotice(check, true);
  const [dialog, setDialog] = useState<Update | null>(null);
  const open = () => { if (update) { dismiss(); setDialog(update); refresh(); } };
  return (
    <>
      <Rail active="sesje" go={vi.fn()} onSearch={vi.fn()} onLock={vi.fn()} onQuit={vi.fn()} listening={false} onToggleListen={vi.fn()} update={update} onUpdate={open} />
      <UpdateNotice update={notice} locked={false} onOpen={open} onLater={dismiss} />
      {dialog && <UpdateDialog update={update ?? dialog} persistent onClose={() => setDialog(null)} onSkip={(v) => { skip(v); setDialog(null); }} toast={vi.fn()} />}
    </>
  );
}
const show = (check: () => Promise<UpdateCheckResult>) => act(async () => root.render(<Probe check={check} />));
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const press = (text: string, inside = "") => act(async () => [...host.querySelectorAll<HTMLButtonElement>(`${inside} button`)].find((b) => b.textContent === text)!.click());
const card = () => host.querySelector("article");
const onRail = () => host.querySelector<HTMLButtonElement>(".dk-update");
const dialog = () => host.querySelector<HTMLElement>('[role="dialog"]');
const comeBack = () => act(async () => { window.dispatchEvent(new Event("focus")); });

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  setPrefs({ lang: "pl" });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("tells about a new version, and keeps it on the rail after “later” and after a restart", async () => {
  const check = vi.fn(async () => found("2.0.25"));
  await show(check);
  expect(check).not.toHaveBeenCalled();
  await pass(16_000);
  expect(card()?.textContent).toContain("Nowa wersja: Desk 2.0.25");
  expect(onRail()?.title).toBe("Nowa wersja: Desk 2.0.25");
  await press("Później", "article");
  expect(card()).toBeNull();
  expect(onRail()).toBeTruthy();

  await act(async () => root.unmount());
  root = createRoot(host);
  setPrefs({ lang: "en" });
  await show(check);
  await pass(16_000);
  expect(card()).toBeNull();
  expect(onRail()?.getAttribute("aria-label")).toBe("New version: Desk 2.0.25");
  await act(async () => onRail()!.click());
  expect(dialog()?.textContent).toContain("New version: Desk 2.0.25");
});

it("finds a version that came out while Desk was open: within half an hour, or when the person comes back", async () => {
  const check = vi.fn<() => Promise<UpdateCheckResult>>(async () => ({ status: "upToDate" }));
  await show(check);
  await comeBack();
  expect(check).not.toHaveBeenCalled();
  await pass(16_000);
  for (let i = 0; i < 5; i++) await comeBack();
  expect(check).toHaveBeenCalledTimes(1);
  expect(onRail()).toBeNull();
  check.mockResolvedValue(found("2.0.25"));
  await pass(11 * MINUTE);
  expect(check).toHaveBeenCalledTimes(1);
  await comeBack();
  expect(check).toHaveBeenCalledTimes(2);
  expect(card()?.textContent).toContain("2.0.25");
  await press("Później", "article");
  check.mockResolvedValue(found("2.0.26"));
  await pass(36 * MINUTE);
  expect(check).toHaveBeenCalledTimes(3);
  expect(card()?.textContent).toContain("2.0.26");
});

it("hides a skipped version everywhere, also after a restart, and shows the next one", async () => {
  const check = vi.fn(async () => found("2.0.25"));
  await show(check);
  await pass(16_000);
  await press("Zobacz", "article");
  await press("Pomiń tę wersję", '[role="dialog"]');
  expect([dialog(), card(), onRail()]).toEqual([null, null, null]);
  await act(async () => root.unmount());
  root = createRoot(host);
  await show(check);
  await pass(16_000);
  expect([card(), onRail()]).toEqual([null, null]);
  check.mockResolvedValue(found("2.0.26"));
  await pass(36 * MINUTE);
  expect(card()?.textContent).toContain("2.0.26");
  expect(onRail()?.title).toContain("2.0.26");
});

it("says nothing without a network, keeps what it knew, and asks again sooner", async () => {
  const check = vi.fn<() => Promise<UpdateCheckResult>>(async () => ({ status: "unavailable", reason: "offline", releasesUrl: "" }));
  await show(check);
  await pass(16_000);
  expect([card(), onRail()]).toEqual([null, null]);
  check.mockResolvedValue(found("2.0.25"));
  await pass(15 * MINUTE);
  expect(check).toHaveBeenCalledTimes(2);
  expect(onRail()).toBeTruthy();
  check.mockRejectedValue(new Error("offline"));
  await pass(36 * MINUTE);
  expect(check).toHaveBeenCalledTimes(3);
  expect(onRail()?.title).toContain("2.0.25");
});

it("installs only after a click, and exactly the version that was agreed to", async () => {
  const install = vi.spyOn(api, "updateInstall").mockImplementation(() => new Promise(() => {}));
  const check = vi.fn(async () => found("2.0.25"));
  await show(check);
  await pass(16_000);
  await act(async () => onRail()!.click());
  expect(install).not.toHaveBeenCalled();
  await press("Pobierz i uruchom ponownie");
  expect(install).toHaveBeenCalledExactlyOnceWith("2.0.25", expect.any(Function));
  check.mockResolvedValue(found("2.0.26"));
  await pass(36 * MINUTE);
  expect(onRail()?.title).toContain("2.0.26");
  expect(dialog()?.textContent).toContain("2.0.25");
  expect(install).toHaveBeenCalledTimes(1);
});

it("gives the file of a .deb by its name, because Desk cannot replace itself there", async () => {
  const outside = vi.spyOn(api, "openExternal").mockResolvedValue(undefined as never);
  const install = vi.spyOn(api, "updateInstall");
  const url = "https://github.com/knehrybecki/desk2/releases/download/v2.0.25/Desk.2_2.0.25_amd64.deb";
  await show(async () => found("2.0.25", { installable: false, url }));
  await pass(16_000);
  await act(async () => onRail()!.click());
  await press("Pobierz plik");
  expect(outside).toHaveBeenCalledExactlyOnceWith(url);
  expect(install).not.toHaveBeenCalled();
});
