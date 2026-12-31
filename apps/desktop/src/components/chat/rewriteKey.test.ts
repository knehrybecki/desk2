// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { makeTr } from "@/i18n/tpl";
import { emptyChat } from "@/lib/chatModel";
import { setPrefs } from "@/state/prefs";
import { Component, type ChatPaneProps } from "./chat.logic";

type Vals = { draft: string; rewriteKey: string; improving: boolean; typeDraft: (e: unknown) => void; composerKey: (e: unknown) => void };

let n = 0;
function composer(keys?: Record<string, string>) {
  const improve = vi.fn(async () => "Dodaj eksport.");
  const actions = {
    send: vi.fn(), enqueue: vi.fn(), interrupt: vi.fn(), answer: vi.fn(), configure: vi.fn(() => true), setFolder: vi.fn(),
    pickFiles: vi.fn(async () => []), openFolder: vi.fn(), workflow: vi.fn(), improve,
  } as unknown as ChatPaneProps["actions"];
  const logic = new Component({
    thread: { meta: { id: `rewrite-${++n}`, title: "", modelIdx: 0, effort: 2, perm: "ask", cwd: "/p", projectPath: "/p", projectName: "p", started: true, createdAt: 0, tile: null, mirror: false }, chat: emptyChat() },
    files: [], skills: [], mcp: [], projects: [], cleanDir: "/empty", branch: null, tile: true, keys, actions, tr: makeTr("pl"), lang: "pl", toast: vi.fn(),
  });
  const vals = () => logic.renderVals() as unknown as Vals;
  vals().typeDraft({ target: { value: "dodaj eksport" } });
  const press = (mods: object) => {
    const e = { key: "g", code: "KeyG", preventDefault: vi.fn(), ...mods };
    vals().composerKey(e);
    return e.preventDefault.mock.calls.length > 0;
  };
  return { logic, improve, press, draft: () => vals().draft, shown: () => vals().rewriteKey, improving: () => vals().improving, type: (value: string) => vals().typeDraft({ target: { value } }) };
}

beforeAll(() => {
  setPrefs({ lang: "pl" });
  vi.stubGlobal("navigator", { ...navigator, platform: "MacIntel", userAgent: "Macintosh" });
});
afterAll(() => vi.unstubAllGlobals());

describe("the key that improves the prompt in a chat", () => {
  it.each([["Cmd+G", { metaKey: true }], ["Ctrl+G", { ctrlKey: true }]])("%s rewrites the draft", async (_, mods) => {
    const c = composer();
    expect(c.press(mods)).toBe(true);
    await vi.waitFor(() => expect(c.draft()).toBe("Dodaj eksport."));
    expect(c.improve).toHaveBeenCalledWith("dodaj eksport");
  });

  it("shows the improved text from its beginning", async () => {
    const c = composer();
    const field = document.createElement("textarea");
    field.scrollTop = 90;
    (c.logic as unknown as { setField: (el: HTMLTextAreaElement) => void }).setField(field);
    c.press({ metaKey: true });
    await vi.waitFor(() => expect(c.draft()).toBe("Dodaj eksport."));
    await vi.waitFor(() => expect(field.scrollTop).toBe(0));
  });

  it("shows that it works until the text is there, also after a failure", async () => {
    const c = composer();
    expect(c.improving()).toBe(false);
    c.press({ metaKey: true });
    expect(c.improving()).toBe(true);
    c.press({ metaKey: true });
    expect(c.improve).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(c.improving()).toBe(false));
    expect(c.draft()).toBe("Dodaj eksport.");
    c.improve.mockRejectedValueOnce(new Error("offline"));
    c.press({ metaKey: true });
    expect(c.improving()).toBe(true);
    await vi.waitFor(() => expect(c.improving()).toBe(false));
    expect(c.draft()).toBe("Dodaj eksport.");
  });

  it("stops showing it once the person writes on, and the new text can be improved at once", async () => {
    const c = composer();
    let first!: (text: string) => void;
    c.improve.mockImplementationOnce(() => new Promise<string>((done) => { first = done; }));
    c.press({ metaKey: true });
    c.type("dodaj eksport faktur");
    expect(c.improving()).toBe(false);
    let second!: (text: string) => void;
    c.improve.mockImplementationOnce(() => new Promise<string>((done) => { second = done; }));
    c.press({ metaKey: true });
    first("Stara odpowiedź.");
    await new Promise((r) => setTimeout(r, 0));
    expect(c.draft()).toBe("dodaj eksport faktur");
    expect(c.improving()).toBe(true);
    second("Dodaj eksport faktur.");
    await vi.waitFor(() => expect(c.draft()).toBe("Dodaj eksport faktur."));
    expect(c.improving()).toBe(false);
  });

  it("shows nothing for an empty field", () => {
    const c = composer();
    c.type("  ");
    c.press({ metaKey: true });
    expect(c.improving()).toBe(false);
    expect(c.improve).not.toHaveBeenCalled();
  });

  it("leaves the plain letter and other chords alone", () => {
    const c = composer();
    for (const mods of [{}, { metaKey: true, shiftKey: true }, { metaKey: true, altKey: true }]) expect(c.press(mods)).toBe(false);
    expect(c.improve).not.toHaveBeenCalled();
  });

  it("follows the shortcut chosen in Options, also with Enter, and shows it in the menu", async () => {
    expect(composer().shown()).toBe("⌘G");
    expect(composer({ polish: "" }).shown()).toBe("");
    const c = composer({ polish: "⌘↵" });
    expect(c.shown()).toBe("⌘↵");
    expect(c.press({ metaKey: true })).toBe(false);
    expect(c.press({ key: "Enter", code: "Enter", metaKey: true })).toBe(true);
    await vi.waitFor(() => expect(c.draft()).toBe("Dodaj eksport."));
  });
});

it("the message field grows with its text, also in a tile, whose own rule gives it a fixed height", () => {
  const css = readFileSync("../../packages/ui/src/styles/composer-base.css", "utf8") + readFileSync("src/styles/rozmowa.css", "utf8");
  expect(css).toMatch(/\n\.dc-talk \.composer textarea \{[^}]*field-sizing:content[^}]*max-height:/);
  expect(css).toMatch(/\.dc-talk\.chat-tile \.composer textarea \{[^}]*height:auto[^}]*max-height:/);
});
