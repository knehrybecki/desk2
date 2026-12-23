/** What the person folded in the work tree of Sessions: `host:<id>`, `project:<path>`, `branch:<folder>`, `session:<slug>`. */
export type TreeFolds = ReadonlySet<string>;

const KEY = "desk.tree-folds";

export function withFolds(folds: TreeFolds, keys: readonly string[], shut: boolean): TreeFolds {
  const next = new Set(folds);
  for (const key of keys) if (shut) next.add(key); else next.delete(key);
  return next;
}

export function readFolds(): TreeFolds {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return new Set(Array.isArray(saved) ? saved.filter((key) => typeof key === "string") : []);
  } catch {
    return new Set();
  }
}

/** Changes only these keys, so another window of Desk does not lose its own. */
export function storeFolds(keys: readonly string[], shut: boolean): void {
  try {
    localStorage.setItem(KEY, JSON.stringify([...withFolds(readFolds(), keys, shut)]));
  } catch { /* the tree is folded, just not remembered */ }
}
