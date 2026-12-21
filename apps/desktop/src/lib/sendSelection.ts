export interface SelectedLine {
  /** Line number in the file; null for a deleted diff line. */
  n: number | null;
  text: string;
  /** Diff sign (`+`, `-` or a space); absent for plain file lines. */
  sign?: string;
}

export interface SelectionRef {
  path: string;
  start: number;
  end: number;
  text: string;
}

/** Turns selected lines of one file (or diff) into a reference; null when there is nothing to send. */
export function selectionRef(path: string, lines: SelectedLine[]): SelectionRef | null {
  if (!path || lines.length === 0) return null;
  const nums = lines.map((l) => l.n).filter((n): n is number => n !== null);
  return {
    path,
    start: nums.length ? Math.min(...nums) : 0,
    end: nums.length ? Math.max(...nums) : 0,
    text: lines.map((l) => (l.sign !== undefined ? l.sign : "") + l.text).join("\n"),
  };
}

/** The prompt text: where the lines are, then the lines in a fence the text cannot close. */
export function formatSelection(ref: SelectionRef): string {
  const place = ref.start === 0 ? `${ref.path} (deleted lines)` : ref.start === ref.end ? `${ref.path}:${ref.start}` : `${ref.path}:${ref.start}-${ref.end}`;
  const longest = Math.max(2, ...(ref.text.match(/`+/g) ?? []).map((m) => m.length));
  const fence = "`".repeat(longest + 1);
  return `${place}\n${fence}\n${ref.text}\n${fence}\n`;
}

const NOT_AGENTS = new Set(["shell", "run"]);

/** Sessions that can take the selection into their prompt: the active one first, shells and runs left out. */
export function agentTargets<T extends { slug: string; agent: string }>(sessions: T[], activeSlug: string | null): T[] {
  const agents = sessions.filter((s) => !NOT_AGENTS.has(s.agent));
  return [...agents.filter((s) => s.slug === activeSlug), ...agents.filter((s) => s.slug !== activeSlug)];
}

/** Reads the current text selection when it lies on lines marked `data-sel-line` inside a `data-sel-path` container. */
export function readDomSelection(sel: Selection | null = typeof window === "undefined" ? null : window.getSelection()): SelectionRef | null {
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
  const range = sel.getRangeAt(0);
  const anchor = range.commonAncestorContainer;
  const el = anchor.nodeType === 1 ? (anchor as Element) : anchor.parentElement;
  const root = el?.closest<HTMLElement>("[data-sel-path]");
  if (!root) return null;
  const lines: SelectedLine[] = [];
  root.querySelectorAll<HTMLElement>("[data-sel-line]").forEach((line) => {
    if (!range.intersectsNode(line)) return;
    const raw = line.dataset.selLine ?? "";
    const code = line.querySelector<HTMLElement>(".rv-source");
    let text: string;
    if (code) text = code.textContent ?? "";
    else {
      const clone = line.cloneNode(true) as HTMLElement;
      clone.querySelectorAll(".ln").forEach((n) => n.remove());
      text = clone.textContent ?? "";
    }
    const sign = line.dataset.selSign;
    lines.push({ n: raw === "" ? null : Number(raw), text, ...(sign !== undefined ? { sign } : {}) });
  });
  return selectionRef(root.dataset.selPath ?? "", lines);
}
