import { invoke } from "@tauri-apps/api/core";
import { readPrefs } from "@/state/prefs";
import { missingComma, missingEnd, plain } from "./punctuation";

/**
 * Corrects typos while the owner writes, like the system does in its own apps. The words come from the system spell
 * checker (`autocorrect.rs`); here is what it may touch. A word is corrected once it is finished: after a space or
 * a new line, and before Enter or a click sends the text. The commas and the mark at the end come from `punctuation.ts`:
 * a comma when the word it stands before is finished, the end mark only when the text is sent.
 */
type Field = HTMLTextAreaElement | HTMLInputElement;
type Lang = "pl" | "en";
export type AskChecker = (word: string, lang: Lang) => Promise<string | null>;

const KEPT_KEY = "desk2.autocorrect-kept";
const KEPT_LIMIT = 500;

/** Written without Polish letters they are words too, so the checker leaves them; here they are practically always these. */
const COMMON: Record<string, string> = {
  juz: "już", tez: "też", wiec: "więc", cos: "coś", ktos: "ktoś", gdzies: "gdzieś", jakis: "jakiś", musze: "muszę", sa: "są", polaczenie: "połączenie",
};
/** Words of this work that a dictionary would turn into others ("apka" into "arka"). */
const TERM = /^(?:apk|apce|apek|prompt|commit|merg|repo|branch|pull|push|deploy|build|token|worktree|front|back|desk|tmux|claude|codex|gemini|tauri|rust|react|json|yaml|toml|log|tag|bug|fix|test|skill|hook|agent|sesj|plugin|script|skrypt|api|cli|ssh|git|npm|pnpm|vite|expo)/;

/** One letter added, missing or changed, or two neighbours swapped. */
function oneSlip(a: string, b: string): "swap" | "letter" | null {
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  if (a.length === b.length) {
    if (a.slice(i + 1) === b.slice(i + 1)) return "letter";
    return a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2) ? "swap" : null;
  }
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  return long.length - short.length === 1 && short.slice(i) === long.slice(i + 1) ? "letter" : null;
}

/** Whether the checker's word is a safe replacement: missing Polish letters always, other slips only when it is clear. */
export function isSafe(word: string, fixed: string, sentenceStart: boolean): boolean {
  if (fixed === word || !/^\p{L}+$/u.test(fixed)) return false;
  const [a, b] = [plain(word), plain(fixed)];
  if (a === b) return true;
  if (TERM.test(a) || !/[aeiouy]/.test(a)) return false;
  // A capital letter inside a sentence is a name.
  if (/^\p{Lu}/u.test(word) && !sentenceStart) return false;
  const slip = oneSlip(a, b);
  return slip === "swap" ? a.length >= 4 : slip === "letter" && a.length >= 5;
}

/** Known without the checker; null: ask it. */
function known(word: string, lang: Lang): string | null {
  if (lang !== "pl") return null;
  const low = word.toLowerCase();
  let fixed = COMMON[low] ?? low.replace(/^promt/, "prompt");
  if (TERM.test(fixed)) fixed = fixed.replace(/ow$/, "ów");
  if (fixed === low) return null;
  return word === low ? fixed : fixed[0].toUpperCase() + fixed.slice(1);
}

/** The finished word before `end`, unless it is a path, an address, a command, a name in code or an abbreviation. */
export function wordBefore(text: string, end: number): { word: string; start: number; sentenceStart: boolean } | null {
  const before = text.slice(0, end);
  const token = /\S+$/.exec(before)?.[0] ?? "";
  const [, open, word] = /^([("„'«]*)(\p{L}+)[.,!?;:)"”'»]*$/u.exec(token) ?? [];
  if (!word || word.length < 2 || /\p{Lu}/u.test(word.slice(1))) return null;
  const start = end - token.length + open.length;
  const lead = text.slice(0, start);
  if ((lead.match(/```/g)?.length ?? 0) % 2 || (lead.slice(lead.lastIndexOf("\n") + 1).match(/`/g)?.length ?? 0) % 2) return null;
  return { word, start, sentenceStart: /(?:^|[.!?\n])\s*["(„'«]*$/.test(lead) };
}

/** Longer texts are corrected, and one-line fields that ask for it. Code, addresses and terminals say no themselves. */
export function writesProse(el: EventTarget | null): el is Field {
  if (!(el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) || el.readOnly || el.disabled) return false;
  if (el.dataset.autocorrect === "on") return true;
  return el instanceof HTMLTextAreaElement && el.getAttribute("spellcheck") !== "false" && el.getAttribute("autocorrect") !== "off"
    && !/(?:^|\s)(?:mono|code|xterm-helper-textarea)(?:\s|$)/.test(el.className);
}

/** The button that sends or saves what is written in the field. */
function sends(target: EventTarget | null, el: Field): boolean {
  const button = target instanceof Element ? target.closest(".send, .btn-primary, [type=submit]") : null;
  if (!button || button.matches(":disabled")) return false;
  let form: Element | null = el;
  for (let up = 0; up < 5 && form; up++) form = form.parentElement;
  return (el.closest(".composer, form") ?? form ?? document.body).contains(button);
}

function replace(el: Field, start: number, end: number, text: string) {
  const at = el.selectionStart ?? end;
  // Text put in behind the caret does not move it.
  const caret = at < end || (start === end && at === end && el.value.length > end) ? at : at + text.length - (end - start);
  el.setSelectionRange(start, end);
  // Goes through the editor, so the undo history stays whole.
  if (!document.execCommand?.("insertText", false, text)) {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, el.value.slice(0, start) + text + el.value.slice(end));
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }
  el.setSelectionRange(caret, caret);
}

const askSystem: AskChecker = (word, lang) => invoke<string | null>("autocorrect", { word, lang });

/** Starts correcting in this window. Returns the way to stop. */
export function startAutocorrect(ask: AskChecker = askSystem): () => void {
  const answers = new Map<string, Promise<string | null>>();
  /** What the checker has already said: Enter cannot wait for it. */
  const ready = new Map<string, string | null>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let writing: Field | null = null;
  /** The field the owner has typed in since the last message; the mark at the end is for typed text. */
  let typed: Field | null = null;
  /** The corrections in this text, the newest last. `before` became `after` at `start`; an undo is remembered by `key`. */
  let done: { el: Field; start: number; before: string; after: string; key: string | null; text: string }[] = [];
  /** The text as the last event left it. When it differs, the app changed it: sent it, or put in a file. */
  let seen = "";
  /** The text whose end mark was taken back. */
  let bare: string | null = null;
  let own = false;

  const kept = (): string[] => {
    try { return JSON.parse(localStorage.getItem(KEPT_KEY) ?? "[]"); } catch { return []; }
  };
  /** `key` null is the mark at the end: it is only left out of this text. */
  const keep = (key: string | null, text = "") => {
    if (key === null) { bare = text; return; }
    try { localStorage.setItem(KEPT_KEY, JSON.stringify([...new Set([...kept(), key.toLowerCase()])].slice(-KEPT_LIMIT))); } catch { /* full storage */ }
  };

  const look = (word: string, lang: Lang): Promise<string | null> => {
    const key = `${lang}:${word}`;
    let answer = answers.get(key);
    if (!answer) {
      if (answers.size > 2_000) { answers.clear(); ready.clear(); }
      const sure = known(word, lang);
      if (sure) ready.set(key, sure);
      answer = sure ? Promise.resolve(sure) : ask(word, lang).then((fixed) => { ready.set(key, fixed); return fixed; }, () => { answers.delete(key); return null; });
      answers.set(key, answer);
    }
    return answer;
  };

  const change = (el: Field, start: number, before: string, after: string, key: string | null) => {
    // Written again in the same place after a correction: the owner means it.
    if (key !== null && before === key && done.some((d) => d.el === el && d.start === start && d.key === key)) {
      done = done.filter((d) => d.start !== start);
      return keep(key);
    }
    if (key !== null && kept().includes(key.toLowerCase())) return;
    own = true;
    try { replace(el, start, start + before.length, after); } finally { own = false; }
    seen = el.value;
    done = [...done.slice(-20), { el, start, before, after, key, text: el.value }];
  };

  const put = (el: Field, at: NonNullable<ReturnType<typeof wordBefore>>, fixed: string | null | undefined) => {
    const end = at.start + at.word.length;
    if (!fixed || !isSafe(at.word, fixed, at.sentenceStart)) return;
    // The answer may come late: the text can be sent or changed by then.
    if (document.activeElement !== el || el.selectionStart !== el.selectionEnd || (el.selectionStart ?? 0) < end || el.value.slice(at.start, end) !== at.word) return;
    change(el, at.start, at.word, fixed, at.word);
  };

  /** The comma in front of the word that has just been finished, behind which the owner writes on. */
  const comma = (el: Field, wordStart: number) => {
    if (document.activeElement !== el || el.selectionStart !== el.selectionEnd) return;
    const end = wordStart + (/^\S+/.exec(el.value.slice(wordStart))?.[0].length ?? 0);
    if ((el.selectionStart ?? 0) <= end) return;
    const found = missingComma(el.value, end);
    if (found) change(el, found.at, " ", ", ", found.key);
  };

  const onInput = (e: Event) => {
    if (own || !writesProse(e.target)) return;
    const el = e.target;
    const { inputType = "", data = null, isComposing = false } = e as InputEvent;
    clearTimeout(timer);
    writing = null;
    const caret = el.selectionStart;
    const typing = caret !== null && caret > 0 && el.value.slice(0, caret - 1) + el.value.slice(caret);
    if (typing !== false && inputType.startsWith("insert") && typing !== seen) done = [];
    // The comma alone deleted by hand says the same as an undo.
    const dropped = inputType.startsWith("delete") && done.find((d) => d.el === el && d.after === ", " && seen === `${el.value.slice(0, d.start)},${el.value.slice(d.start)}`);
    if (dropped) keep(dropped.key);
    seen = el.value;
    if (inputType === "historyUndo") {
      const last = done.at(-1);
      if (last?.el === el && el.value.startsWith(last.before, last.start) && !el.value.startsWith(last.after, last.start)) {
        done.pop();
        keep(last.key, el.value);
      }
      return;
    }
    if (inputType === "insertText") typed = el;
    else if (inputType.startsWith("insertFrom")) typed = null;
    const line = inputType === "insertLineBreak" || inputType === "insertParagraph";
    if (isComposing || (!line && (inputType !== "insertText" || data?.length !== 1))) return;
    const { lang, autocorrect } = readPrefs();
    if (!autocorrect || caret === null) return;
    const finished = line || /\s/.test(data ?? "");
    const at = wordBefore(el.value, finished ? caret - 1 : caret);
    if (!finished) {
      writing = el;
      if (at) timer = setTimeout(() => void look(at.word, lang), 40);
    } else {
      const word = caret - 1 - (/\S+$/.exec(el.value.slice(0, caret - 1))?.[0].length ?? 0);
      const now = at ? ready.get(`${lang}:${at.word}`) : null;
      if (at && now === undefined) {
        // The comma does not wait for the checker, only looks again when the checker changed the word.
        comma(el, word);
        void look(at.word, lang).then((fixed) => {
          const before = el.value;
          // A comma put in meanwhile has moved the word.
          const moved = before.startsWith(at.word, at.start) ? 0 : 1;
          put(el, { ...at, start: at.start + moved }, fixed);
          if (el.value !== before) comma(el, word + moved);
        });
      } else {
        if (at) put(el, at, now);
        comma(el, word);
      }
    }
  };

  /** The mark at the end of a text that goes out now. */
  const finish = (el: Field) => {
    if (typed !== el || !readPrefs().autocorrect || el.dataset.sentenceEnd === "off") return;
    if (document.activeElement !== el || el.selectionStart !== el.selectionEnd) return;
    // Dictated or put in by the app after the last key: not the owner's typing.
    if (el.value !== seen) return;
    if (bare !== null && el.value.startsWith(bare)) return;
    bare = null;
    const end = missingEnd(el.value);
    if (end) change(el, end.at, "", end.mark, null);
  };

  /** The text is about to be sent: only what is known already. */
  const beforeSend = (el: Field) => {
    if (writing !== el) return;
    writing = null;
    const { lang, autocorrect } = readPrefs();
    const at = autocorrect && el.selectionStart === el.value.length && wordBefore(el.value, el.value.length);
    if (at) put(el, at, known(at.word, lang) ?? ready.get(`${lang}:${at.word}`));
  };
  const onKey = (e: KeyboardEvent) => {
    const last = done.at(-1);
    // Right after a correction Cmd+Z takes back only that; the editor alone would undo all the typing since the one before.
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "z" && last && e.target === last.el && last.el.value === last.text) {
      e.preventDefault();
      const { el, start, before, after, key } = last;
      own = true;
      try { replace(el, start, start + after.length, before); } finally { own = false; }
      done.pop();
      seen = el.value;
      return keep(key, el.value);
    }
    if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
    if (writing && e.target === writing) beforeSend(writing);
    // Elsewhere plain Enter only starts a new line. A list of commands or people takes Enter for itself.
    if (typed && e.target === typed && (e.metaKey || e.ctrlKey || typed.closest(".composer")) && !typed.getAttribute("aria-activedescendant")) finish(typed);
  };
  const onPointer = (e: Event) => {
    if (writing && e.target !== writing) beforeSend(writing);
    if (typed && sends(e.target, typed)) finish(typed);
  };

  window.addEventListener("input", onInput, true);
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("pointerdown", onPointer, true);
  return () => {
    clearTimeout(timer);
    window.removeEventListener("input", onInput, true);
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("pointerdown", onPointer, true);
  };
}

/** Turning the correction off and on starts it afresh. */
export function forgetKeptWords() {
  try { localStorage.removeItem(KEPT_KEY); } catch { /* no storage */ }
}
