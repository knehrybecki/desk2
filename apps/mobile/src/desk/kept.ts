import { useEffect, useState } from 'react';

/** What was being written, for each computer, till the app is closed: a look at another computer must not cost it. */
const kept = new Map<string, Map<string, unknown>>();

/** State that belongs to one computer and is still there when that computer comes back on the screen. */
export function useKept<T>(node: string | null, name: string, start: T, again: (value: T) => T = (v) => v): [T, (change: T | ((old: T) => T)) => void] {
  const [value, setValue] = useState<T>(() => {
    const before = node ? kept.get(node) : undefined;
    return before?.has(name) ? again(before.get(name) as T) : start;
  });
  useEffect(() => {
    if (!node) return;
    const all = kept.get(node) ?? new Map<string, unknown>();
    kept.set(node, all.set(name, value));
  }, [name, node, value]);
  return [value, setValue];
}

export const forgetKept = (node: string) => { kept.delete(node); };
