import type { Directory as ExpoDirectory, File as ExpoFile, Paths as ExpoPaths } from 'expo-file-system';
import type { PhoneFileSource } from './upload';

interface ExpoFsModule {
  Directory: typeof ExpoDirectory;
  File: typeof ExpoFile;
  Paths: typeof ExpoPaths;
}

function loadFs(): ExpoFsModule | null {
  try {
    // Lazy load so pure Node Vitest suites (e.g. offlineQueue.test.ts, shell.test.tsx)
    // never crash on react-native's Flow entry point when expo-file-system is unmocked.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('expo-file-system') as Partial<ExpoFsModule>;
    if (mod && mod.Directory && mod.File && mod.Paths) return mod as ExpoFsModule;
    return null;
  } catch {
    return null;
  }
}

export type OfflineStatus = 'pending' | 'needs_confirm' | 'sending' | 'sent' | 'rejected';

export type OfflineRejectCode =
  | 'locked'
  | 'forbidden'
  | 'unauthorized'
  | 'stale_session'
  | 'read_only'
  | 'ambiguous_legacy'
  | 'too_large'
  | 'unknown';

export interface QueuedAttachment {
  localId: string;
  name: string;
  localUri: string;
  size: number;
  isImage: boolean;
  /** Filled once `Action::Upload` succeeds on the desktop. */
  remotePath?: string;
}

export interface OfflineMessage {
  /** Stable idempotency key sent as `Action::Say.clientMessageId`. */
  clientMessageId: string;
  /** Paired computer node ID (`PairedHost.node`). */
  node: string;
  /** Existing conversation or session slug on `node`. */
  slug: string;
  text: string;
  quote?: string;
  attachments: QueuedAttachment[];
  createdAt: number;
  updatedAt: number;
  status: OfflineStatus;
  attempts: number;
  /** True once a network send attempt was started for this message. */
  attemptedSend?: boolean;
  /** Owner explicitly approved sending after the 30-minute stale threshold. */
  confirmedAfterStale?: boolean;
  lastError?: string;
  rejectCode?: OfflineRejectCode;
}

export interface OfflineQueueStorage {
  readIndex(): Promise<OfflineMessage[]>;
  writeIndex(items: OfflineMessage[]): Promise<void>;
  copyAttachment(sourceUri: string, localId: string, name: string): Promise<string>;
  deleteAttachment(localUri: string): Promise<void>;
  openAttachment(att: QueuedAttachment): PhoneFileSource;
}

const safeName = (name: string) => name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 64) || 'file';

function queueDir(fs: ExpoFsModule): ExpoDirectory {
  const dir = new fs.Directory(fs.Paths.document, 'offline-queue');
  if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
  return dir;
}

function filesDir(fs: ExpoFsModule): ExpoDirectory {
  const dir = new fs.Directory(queueDir(fs), 'files');
  if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
  return dir;
}

function parseIndex(raw: string): OfflineMessage[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is OfflineMessage =>
        !!item &&
        typeof item === 'object' &&
        typeof (item as OfflineMessage).clientMessageId === 'string' &&
        typeof (item as OfflineMessage).node === 'string' &&
        typeof (item as OfflineMessage).slug === 'string' &&
        typeof (item as OfflineMessage).text === 'string' &&
        Array.isArray((item as OfflineMessage).attachments),
    );
  } catch {
    return [];
  }
}

/** Durable on-disk storage in `Paths.document/offline-queue/` via `expo-file-system`. */
export const expoOfflineQueueStorage: OfflineQueueStorage = {
  async readIndex(): Promise<OfflineMessage[]> {
    try {
      const fs = loadFs();
      if (!fs) return [];
      const file = new fs.File(queueDir(fs), 'queue.json');
      if (!file.exists) return [];
      return parseIndex(await file.text());
    } catch {
      return [];
    }
  },

  async writeIndex(items: OfflineMessage[]): Promise<void> {
    const fs = loadFs();
    if (!fs) return;
    const dir = queueDir(fs);
    const tmp = new fs.File(dir, 'queue.json.tmp');
    const target = new fs.File(dir, 'queue.json');
    tmp.write(JSON.stringify(items));
    if (target.exists) target.delete();
    tmp.move(target);
  },

  async copyAttachment(sourceUri: string, localId: string, name: string): Promise<string> {
    const fs = loadFs();
    if (!fs) return sourceUri;
    const dest = new fs.File(filesDir(fs), `${safeName(localId)}_${safeName(name)}`);
    const src = new fs.File(sourceUri);
    if (dest.exists) dest.delete();
    src.copy(dest);
    return dest.uri;
  },

  async deleteAttachment(localUri: string): Promise<void> {
    try {
      const fs = loadFs();
      if (!fs) return;
      const file = new fs.File(localUri);
      if (file.exists) file.delete();
    } catch {
      // Best-effort cleanup of already removed files.
    }
  },

  openAttachment(att: QueuedAttachment): PhoneFileSource {
    const fs = loadFs();
    if (!fs) throw new Error('File system unavailable');
    const file = new fs.File(att.localUri);
    const handle = file.open();
    return {
      name: att.name,
      size: file.size ?? handle.size ?? att.size,
      ...(att.isImage && { image: att.localUri }),
      read: (length) => handle.readBytes(length),
      close: () => handle.close(),
    };
  },
};

/** In-memory storage for deterministic unit tests (no native FS required). */
export function createMemoryOfflineStorage(initial: OfflineMessage[] = []): OfflineQueueStorage & {
  files: Map<string, Uint8Array>;
} {
  let saved = initial.map((m) => ({ ...m, attachments: m.attachments.map((a) => ({ ...a })) }));
  const files = new Map<string, Uint8Array>();
  return {
    files,
    async readIndex() {
      return saved.map((m) => ({ ...m, attachments: m.attachments.map((a) => ({ ...a })) }));
    },
    async writeIndex(items) {
      saved = items.map((m) => ({ ...m, attachments: m.attachments.map((a) => ({ ...a })) }));
    },
    async copyAttachment(sourceUri, localId, name) {
      const uri = `mem://offline-queue/files/${safeName(localId)}_${safeName(name)}`;
      files.set(uri, files.get(sourceUri) ?? new Uint8Array([1, 2, 3, 4]));
      return uri;
    },
    async deleteAttachment(localUri) {
      files.delete(localUri);
    },
    openAttachment(att) {
      const bytes = files.get(att.localUri) ?? new Uint8Array(0);
      let pos = 0;
      return {
        name: att.name,
        size: bytes.length,
        ...(att.isImage && { image: att.localUri }),
        read: async (length) => {
          const slice = bytes.slice(pos, pos + length);
          pos += slice.length;
          return slice;
        },
        close: () => {},
      };
    },
  };
}
