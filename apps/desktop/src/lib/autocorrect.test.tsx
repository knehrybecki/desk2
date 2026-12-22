// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isSafe, startAutocorrect, wordBefore, writesProse } from "./autocorrect";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const WORDS: Record<string, string> = { iwesz: "wiesz", poprawe: "poprawę", wszedzie: "wszędzie", pnpm: "ppm", apka: "arka", sposb: "sposób" };
const ask = vi.fn(async (word: string) => WORDS[word] ?? null);
const sent = vi.fn();
let root: Root, field: HTMLTextAreaElement, stop: () => void;

function Composer() {
  const [text, setText] = useState("");
  return <textarea value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") sent(text); }} />;
}
const set = (value: string, inputType: string, data: string | null) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, value);
  field.setSelectionRange(value.length, value.length);
  field.dispatchEvent(new InputEvent("input", { bubbles: true, inputType, data }));
});
const type = async (text: string) => { for (const c of text) await set(field.value + c, "insertText", c); };
const enter = () => act(async () => void field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
const pause = () => act(async () => void await new Promise((done) => setTimeout(done, 60)));

beforeEach(async () => {
  localStorage.clear();
  localStorage.setItem("desk2.prefs", JSON.stringify({ lang: "pl" }));
  ask.mockClear(); sent.mockClear();
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(<Composer />));
  field = host.querySelector("textarea")!;
  field.focus();
  stop = startAutocorrect(ask);
});
afterEach(async () => { stop(); await act(async () => root.unmount()); document.body.innerHTML = ""; });

describe("autocorrect", () => {
  it("corrects a finished word and keeps the caret where the owner writes", async () => {
    await type("a iwesz co wszedzie, ");
    expect(field.value).toBe("a wiesz co wszędzie, ");
    expect(field.selectionStart).toBe(field.value.length);
  });

  it("corrects the last word before Enter sends it", async () => {
    await type("to do poprawe");
    await pause();
    await enter();
    expect(sent).toHaveBeenCalledWith("to do poprawę");
  });

  it("leaves technical words, code, paths and names", async () => {
    const text = "pnpm apka `iwesz poprawe` src/poprawe @iwesz poprawe.ts --iwesz ";
    await type(text);
    expect(field.value).toBe(text);
  });

  it("fixes words of this work without the checker", async () => {
    await type("promtow juz ");
    expect(field.value).toBe("promptów już ");
  });

  it("does not insist after an undo or when the word is written again", async () => {
    await type("sposb ");
    expect(field.value).toBe("sposób ");
    await act(async () => void field.dispatchEvent(new KeyboardEvent("keydown", { key: "z", metaKey: true, bubbles: true })));
    expect(field.value).toBe("sposb ");
    expect(field.selectionStart).toBe(6);
    await type("sposb ");
    expect(field.value).toBe("sposb sposb ");
    await set("", "deleteContentBackward", null);
    await type("iwesz ");
    await set("", "deleteContentBackward", null);
    await type("iwesz iwesz ");
    expect(field.value).toBe("iwesz iwesz ");
  });

  it("is quiet when it is off, and after a paste", async () => {
    await set("iwesz ", "insertFromPaste", null);
    expect(field.value).toBe("iwesz ");
    localStorage.setItem("desk2.prefs", JSON.stringify({ lang: "pl", autocorrect: false }));
    await set("", "deleteContentBackward", null);
    await type("iwesz juz ");
    expect(field.value).toBe("iwesz juz ");
    expect(ask).not.toHaveBeenCalled();
  });

  it("does not touch a text that changed before the answer came", async () => {
    let answer!: (word: string) => void;
    ask.mockImplementationOnce(() => new Promise((done) => { answer = done; }));
    await type("iwesz ");
    await set("", "deleteContentBackward", null);
    await act(async () => answer("wiesz"));
    expect(field.value).toBe("");
  });

  it("knows which fields hold prose", () => {
    const make = (html: string) => { const d = document.createElement("div"); d.innerHTML = html; return d.firstElementChild; };
    expect(writesProse(make("<textarea class='field'></textarea>"))).toBe(true);
    expect(writesProse(make("<input data-autocorrect='on' spellcheck='false'>"))).toBe(true);
    for (const html of ["<input>", "<textarea spellcheck='false'></textarea>", "<textarea class='field mono'></textarea>", "<textarea class='code'></textarea>", "<textarea readonly></textarea>"]) expect(writesProse(make(html))).toBe(false);
  });

  it("accepts only clear corrections", () => {
    expect(isSafe("wszedzie", "wszędzie", false)).toBe(true);
    expect(isSafe("jset", "jest", false)).toBe(true);
    expect(isSafe("kawa", "kara", false)).toBe(false);
    expect(isSafe("Iwesz", "Wiesz", false)).toBe(false);
    expect(isSafe("Iwesz", "Wiesz", true)).toBe(true);
    expect(isSafe("promtow", "promów", false)).toBe(true);
    expect(isSafe("naprawde", "na prawdę", false)).toBe(false);
    expect(wordBefore("Hej. („Iwesz”)", 14)).toMatchObject({ word: "Iwesz", start: 7, sentenceStart: true });
    expect(wordBefore("wersja USA", 10)).toBeNull();
  });
});
