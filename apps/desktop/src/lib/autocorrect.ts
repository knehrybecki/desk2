import { invoke } from "@tauri-apps/api/core";
import { readPrefs } from "@/state/prefs";

/**
 * Corrects typos while the owner writes, like the system does in its own apps. The words come from the system spell
 * checker (`autocorrect.rs`); here is what it may touch. A word is corrected once it is finished: after a space or
 * a new line, and before Enter or a click sends the text.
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

export const plain = (word: string) => word.toLowerCase().replace(/ł/g, "l").normalize("NFD").replace(/[\u0300-\u036f]/g, "");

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

function replace(el: Field, start: number, end: number, text: string) {
  const caret = (el.selectionStart ?? end) + text.length - (end - start);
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
  let last: { el: Field; start: number; word: string; fixed: string; text: string } | null = null;
  let own = false;

  const kept = (): string[] => {
    try { return JSON.parse(localStorage.getItem(KEPT_KEY) ?? "[]"); } catch { return []; }
  };
  const keep = (word: string) => {
    last = null;
    try { localStorage.setItem(KEPT_KEY, JSON.stringify([...new Set([...kept(), word.toLowerCase()])].slice(-KEPT_LIMIT))); } catch { /* full storage */ }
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

  const put = (el: Field, at: NonNullable<ReturnType<typeof wordBefore>>, fixed: string | null | undefined) => {
    const end = at.start + at.word.length;
    if (!fixed || !isSafe(at.word, fixed, at.sentenceStart)) return;
    // The answer may come late: the text can be sent or changed by then.
    if (document.activeElement !== el || el.selectionStart !== el.selectionEnd || (el.selectionStart ?? 0) < end || el.value.slice(at.start, end) !== at.word) return;
    // Written again in the same place after a correction: the owner means it.
    if (last?.el === el && last.start === at.start && last.word === at.word) return keep(at.word);
    if (kept().includes(at.word.toLowerCase())) return;
    own = true;
    try { replace(el, at.start, end, fixed); } finally { own = false; }
    last = { el, start: at.start, word: at.word, fixed, text: el.value };
  };

  const onInput = (e: Event) => {
    if (own || !writesProse(e.target)) return;
    const el = e.target;
    const { inputType = "", data = null, isComposing = false } = e as InputEvent;
    clearTimeout(timer);
    writing = null;
    if (inputType === "historyUndo" && last?.el === el && el.value.startsWith(last.word, last.start)) return keep(last.word);
    const line = inputType === "insertLineBreak" || inputType === "insertParagraph";
    if (isComposing || (!line && (inputType !== "insertText" || data?.length !== 1))) return;
    const { lang, autocorrect } = readPrefs();
    const caret = el.selectionStart;
    if (!autocorrect || caret === null) return;
    const finished = line || /\s/.test(data ?? "");
    const at = wordBefore(el.value, finished ? caret - 1 : caret);
    if (!finished) {
      writing = el;
      if (at) timer = setTimeout(() => void look(at.word, lang), 40);
    } else if (at) {
      const now = ready.get(`${lang}:${at.word}`);
      if (now !== undefined) put(el, at, now);
      else void look(at.word, lang).then((fixed) => put(el, at, fixed));
    }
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
    // Right after a correction Cmd+Z takes back only that; the editor alone would undo all the typing since the one before.
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "z" && last && e.target === last.el && last.el.value === last.text) {
      e.preventDefault();
      const { el, start, word, fixed } = last;
      own = true;
      try { replace(el, start, start + fixed.length, word); } finally { own = false; }
      return keep(word);
    }
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing && writing && e.target === writing) beforeSend(writing);
  };
  const onPointer = (e: Event) => {
    if (writing && e.target !== writing) beforeSend(writing);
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
