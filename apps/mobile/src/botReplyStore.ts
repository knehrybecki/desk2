import type { RemoteBotReply } from '@desk2/protocol';
import * as SecureStore from 'expo-secure-store';

// Stored per paired host in the iOS Keychain (Android Keystore) via expo-secure-store,
// matching pairingStore.ts. Device-only so replies do not leave through backups.
const OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};
const MAX_BOT_REPLIES = 32;

export interface StoredBotReplyState {
  replies: RemoteBotReply[];
  lastAck: string | null;
}

export interface PersistBotRepliesResult {
  stored: RemoteBotReply[];
  newlyStored: RemoteBotReply[];
  /** Non-null only when the replies, index, and ack all succeeded in SecureStore. */
  lastAck: string | null;
}

function safeKey(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 64) || 'default';
}

function ackKey(host: string): string {
  return `desk2.botReplies.ack.${safeKey(host)}`;
}

function indexKey(host: string): string {
  return `desk2.botReplies.idx.${safeKey(host)}`;
}

function itemKey(host: string, id: string): string {
  return `desk2.botReply.${safeKey(host)}.${safeKey(id)}`;
}

function isBotReply(value: unknown): value is RemoteBotReply {
  if (typeof value !== 'object' || value === null) return false;
  const o = value as Record<string, unknown>;
  return (
    typeof o.id === 'string' &&
    typeof o.name === 'string' &&
    typeof o.failed === 'boolean' &&
    typeof o.summary === 'string' &&
    typeof o.ts === 'number' &&
    Number.isFinite(o.ts)
  );
}

export async function loadBotReplyState(host: string): Promise<StoredBotReplyState> {
  try {
    const [lastAck, rawIndex] = await Promise.all([
      SecureStore.getItemAsync(ackKey(host), OPTIONS),
      SecureStore.getItemAsync(indexKey(host), OPTIONS),
    ]);
    const ids: string[] = [];
    if (rawIndex) {
      const parsed: unknown = JSON.parse(rawIndex);
      if (Array.isArray(parsed)) {
        for (const id of parsed) {
          if (typeof id === 'string' && id) ids.push(id);
        }
      }
    }
    const replies: RemoteBotReply[] = [];
    for (const id of ids.slice(0, MAX_BOT_REPLIES)) {
      const raw = await SecureStore.getItemAsync(itemKey(host, id), OPTIONS);
      if (!raw) continue;
      try {
        const parsed: unknown = JSON.parse(raw);
        if (isBotReply(parsed)) replies.push(parsed);
      } catch {
        // Ignore a single corrupted entry and keep the rest.
      }
    }
    return { replies, lastAck: lastAck || null };
  } catch {
    return { replies: [], lastAck: null };
  }
}

/**
 * Persists a polled batch in order and returns the highest reply id that is
 * confirmed stored so the phone never acknowledges unstored replies.
 */
export async function persistBotReplies(
  host: string,
  existing: RemoteBotReply[],
  batch: RemoteBotReply[]
): Promise<PersistBotRepliesResult> {
  const known = new Set(existing.map((r) => r.id));
  let merged = existing;
  const newlyStored: RemoteBotReply[] = [];
  let confirmedAck: string | null = null;

  for (const reply of batch) {
    if (known.has(reply.id)) {
      confirmedAck = reply.id;
      continue;
    }
    try {
      await SecureStore.setItemAsync(itemKey(host, reply.id), JSON.stringify(reply), OPTIONS);
    } catch {
      // Stop at the first reply we could not store so the desktop retries it.
      break;
    }
    known.add(reply.id);
    newlyStored.push(reply);
    merged = [reply, ...merged];
    confirmedAck = reply.id;
  }

  const kept = newlyStored.length > 0 ? merged.slice(0, MAX_BOT_REPLIES) : existing;
  if (newlyStored.length > 0) {
    try {
      await SecureStore.setItemAsync(
        indexKey(host),
        JSON.stringify(kept.map((r) => r.id)),
        OPTIONS
      );
    } catch {
      await Promise.all(
        newlyStored.map((r) =>
          SecureStore.deleteItemAsync(itemKey(host, r.id), OPTIONS).catch(() => {})
        )
      );
      return { stored: existing, newlyStored: [], lastAck: null };
    }
  }

  let persistedAck: string | null = null;
  if (confirmedAck !== null) {
    try {
      await SecureStore.setItemAsync(ackKey(host), confirmedAck, OPTIONS);
      persistedAck = confirmedAck;
    } catch {
      persistedAck = null;
    }
  }

  if (newlyStored.length > 0 && merged.length > MAX_BOT_REPLIES) {
    const keptIds = new Set(kept.map((r) => r.id));
    await Promise.all(
      merged
        .slice(MAX_BOT_REPLIES)
        .filter((r) => !keptIds.has(r.id))
        .map((r) => SecureStore.deleteItemAsync(itemKey(host, r.id), OPTIONS).catch(() => {}))
    );
  }

  return { stored: kept, newlyStored, lastAck: persistedAck };
}

/** Everything that was kept of this computer. */
export async function forgetBotReplies(host: string): Promise<void> {
  const { replies } = await loadBotReplyState(host);
  await Promise.all([ackKey(host), indexKey(host), ...replies.map((r) => itemKey(host, r.id))].map((key) => SecureStore.deleteItemAsync(key, OPTIONS).catch(() => {})));
}
