// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "@desk2/protocol";
import { Palette, type PaletteAction } from "./Palette";

const project = (name: string): Project => ({ path: `/p/${name}`, name, lastActiveMs: 0, isGit: true, worktreeOf: null, claudeSessions: 0 });
const onOpenProject = vi.fn();
const onToggleAuto = vi.fn();
const onNewProject = vi.fn();
let root: Root;

const input = () => document.querySelector("input")!;
const type = async (text: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), text);
  input().dispatchEvent(new Event("input", { bubbles: true }));
});
const enter = async (metaKey = false) => act(async () => {
  input().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey, bubbles: true }));
});

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(
    <Palette
      projects={[project("crm")]} hiddenProjects={[project("mmcad")]} sessions={[]} states={[]} colors={{}}
      autostart={[]} agents={[]} actions={[]} onOpenProject={onOpenProject} onToggleAuto={onToggleAuto}
      onKill={() => {}} onNewProject={onNewProject} onClose={() => {}}
    />,
  ));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

describe("a project removed from the list in the palette", () => {
  it("is found by name and opens, instead of offering a new project", async () => {
    expect(document.body.textContent).not.toContain("mmcad");
    await type("mmcad");
    expect(document.body.textContent).toContain("/p/mmcad");
    await enter();
    expect(onOpenProject).toHaveBeenCalledExactlyOnceWith("/p/mmcad", "claude", expect.any(String));
    expect(onNewProject).not.toHaveBeenCalled();
  });

  it("has no autostart until it is back", async () => {
    await type("mmcad");
    await enter(true);
    expect(onToggleAuto).not.toHaveBeenCalled();
    expect(document.querySelector("[aria-pressed]")).toBeNull();
  });
});

describe("the arrows in the palette", () => {
  const onKill = vi.fn();
  const runs = [vi.fn(), vi.fn()];
  const actions: PaletteAction[] = [
    { id: "a", label: "Zablokuj", key: "", run: runs[0] },
    { id: "b", label: "Kawa", key: "", run: runs[1] },
  ];
  const key = async (name: string, init: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...init });
    await act(async () => { input().dispatchEvent(event); });
    return event;
  };
  const selected = () => [...document.querySelectorAll('[aria-selected="true"]')].map((row) => row.textContent);

  beforeEach(async () => act(async () => root.render(
    <Palette
      projects={[project("crm"), project("shop"), project("shop-api")]} sessions={[]} states={[]} colors={{}}
      autostart={[]} agents={[]} actions={actions} onOpenProject={onOpenProject} onToggleAuto={onToggleAuto}
      onKill={onKill} onNewProject={onNewProject} onClose={() => {}}
    />,
  )));

  it("pick the row that Enter opens, and leave the caret where it is", async () => {
    expect(selected()).toEqual([expect.stringContaining("/p/crm")]);
    expect((await key("ArrowDown")).defaultPrevented).toBe(true);
    expect(selected()).toEqual([expect.stringContaining("/p/shop")]);
    await enter();
    expect(onOpenProject).toHaveBeenCalledExactlyOnceWith("/p/shop", "claude", expect.any(String));
  });

  it("go on to the actions and around both ends", async () => {
    await key("ArrowUp");
    expect(selected()).toEqual([expect.stringContaining("Kawa")]);
    await enter();
    expect(runs[1]).toHaveBeenCalledOnce();
    await key("ArrowDown");
    expect(selected()).toEqual([expect.stringContaining("/p/crm")]);
  });

  it("choose the project for autostart and for ending its session", async () => {
    await key("ArrowDown");
    await enter(true);
    expect(onToggleAuto).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: "shop" }));
    await key("Backspace", { metaKey: true });
    expect(onKill).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: "shop" }));
  });

  it("start again from the first row after typing", async () => {
    await key("ArrowDown");
    await key("ArrowDown");
    await type("shop");
    expect(selected()).toEqual([expect.stringContaining("/p/shop")]);
    await key("ArrowDown");
    expect(selected()).toEqual([expect.stringContaining("/p/shop-api")]);
  });
});
