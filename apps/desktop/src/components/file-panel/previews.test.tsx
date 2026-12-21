// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DataOutline, parseOutline } from "./DataOutline";
import { SessionNote, sessionNoteKey } from "./SessionNote";

vi.mock("@/state/prefs", () => ({ useT: () => (key: string) => key }));
vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

describe("JSON and YAML previews", () => {
  it("renders nested mappings and arrays as collapsible, escaped text", () => {
    const html = renderToStaticMarkup(<DataOutline path="input.json" text='{"names":["<img>"],"enabled":true}' />);
    expect(html).toContain("<details open");
    expect(html).toContain("<strong>names</strong>");
    expect(html).toContain("&lt;img&gt;");
    expect(html).toContain("true");
    expect(html).not.toContain("<img");
  });

  it("reads multiple YAML documents and bounds recursive aliases", () => {
    const outline = parseOutline("input.yaml", "alpha: 1\n---\nloop: &self\n  - *self\n");
    expect(JSON.stringify(outline)).toContain('"kind":"limit"');
    expect(JSON.stringify(outline)).toContain('"key":"alpha"');
    expect(JSON.stringify(outline)).toContain('"key":"loop"');
  });

  it("reports invalid sources and treats an empty document as an empty outline", () => {
    expect(renderToStaticMarkup(<DataOutline path="input.json" text="{" />)).toContain("fp.outlineError");
    expect(parseOutline("input.yaml", "")).toEqual({ kind: "branch", key: "", size: 0, children: [] });
  });
});

describe("pinned session notes", () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it("saves Markdown on the current session and displays it on return", () => {
    act(() => root.render(<SessionNote key="one" root="/project" session="one" />));
    act(() => host.querySelector("button")!.click());
    const input = host.querySelector("textarea")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, "# Keep this");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => host.querySelector<HTMLButtonElement>('[type="submit"]')!.click());
    expect(localStorage.getItem(sessionNoteKey("/project", "one"))).toBe("# Keep this");
    act(() => root.render(<SessionNote key="two" root="/project" session="two" />));
    expect(host.querySelector("h1")).toBeNull();
    act(() => root.render(<SessionNote key="one" root="/project" session="one" />));
    expect(host.querySelector("h1")?.textContent).toBe("Keep this");
  });

  it("recovers a note when a conversation is reopened under a different tab ID", () => {
    localStorage.setItem(sessionNoteKey("/project", "first-tab"), "**Pinned**");
    act(() => root.render(<SessionNote root="/project" session="first-tab" conversation="agent-session" />));
    expect(localStorage.getItem(sessionNoteKey("/project", "first-tab"))).toBeNull();
    act(() => root.render(<SessionNote key="new-tab" root="/project" session="new-tab" conversation="agent-session" />));
    expect(host.querySelector("strong")?.textContent).toBe("Pinned");
  });
});
