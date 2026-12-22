// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "@desk2/protocol";
import { Palette } from "./Palette";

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
