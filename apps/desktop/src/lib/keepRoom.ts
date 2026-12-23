/** A conversation in the storage: a tile's or a loose one (`keptChats.ts`), or a bot's (`botThread.ts`). */
const CONVERSATION = /^desk2\.(?:loose|bot\.chat)\./;

/** Half of the shown history, the older one, goes away. Null: there is none left, or this is no conversation. */
function shorter(value: string): string | null {
  try {
    const record = JSON.parse(value) as { turns?: unknown[] };
    if (!Array.isArray(record.turns) || !record.turns.length) return null;
    return JSON.stringify({ ...record, turns: record.turns.slice(Math.ceil(record.turns.length / 2)) });
  } catch {
    return null;
  }
}

/**
 * Writes also into a full storage (5 MB for the whole page): the longest conversations give up a part of their shown
 * history, this one too. A record that is not written would keep the old state, without the agent session that the
 * conversation goes on with. False: there is no room at all.
 */
export function keepRoom(storage: Pick<Storage, "getItem" | "setItem" | "key" | "length">, key: string, value: string): boolean {
  let now = value;
  const spent = new Set<string>();
  for (;;) {
    try {
      storage.setItem(key, now);
      return true;
    } catch { /* full */ }
    let longest: { key: string; value: string } | undefined = spent.has(key) || !CONVERSATION.test(key) ? undefined : { key, value: now };
    for (let i = 0; i < storage.length; i++) {
      const other = storage.key(i);
      if (!other || other === key || spent.has(other) || !CONVERSATION.test(other)) continue;
      const text = storage.getItem(other) ?? "";
      if (!longest || text.length > longest.value.length) longest = { key: other, value: text };
    }
    if (!longest) return false;
    const less = shorter(longest.value);
    if (less === null) spent.add(longest.key);
    else if (longest.key === key) now = less;
    else try { storage.setItem(longest.key, less); } catch { spent.add(longest.key); }
  }
}
