import type { PhoneAction } from '@desk2/protocol';
import { DeskRemoteError } from '../irohTransport';
import {
  expoOfflineQueueStorage,
  type OfflineMessage,
  type OfflineQueueStorage,
  type OfflineRejectCode,
  type OfflineStatus,
  type QueuedAttachment,
} from './offlineQueueStore';
import { MAX_UPLOAD, upload } from './upload';

/** Default threshold after which a waiting offline message asks before sending (30 minutes). */
export const STALE_QUEUE_MS = 30 * 60 * 1000;

export type NonQueueableReason = 'new_talk' | 'terminal' | 'read_only' | 'approval' | 'question' | 'command';

export type QueueableResult = { ok: true } | { ok: false; reason: NonQueueableReason };

/**
 * Hard safety boundary: brake approvals, agent questions, terminal commands, read-only voice screens,
 * slash control commands, and creating a brand-new talk are NEVER queued offline.
 */
export function isQueueableChatTarget(opts: {
  slug: string | null;
  isNewTalk: boolean;
  isTerminal: boolean;
  isReadOnly: boolean;
  hasPendingApproval: boolean;
  hasPendingQuestion: boolean;
  text: string;
}): QueueableResult {
  if (opts.hasPendingApproval) return { ok: false, reason: 'approval' };
  if (opts.hasPendingQuestion) return { ok: false, reason: 'question' };
  if (opts.isTerminal) return { ok: false, reason: 'terminal' };
  if (opts.isReadOnly) return { ok: false, reason: 'read_only' };
  if (opts.isNewTalk || !opts.slug) return { ok: false, reason: 'new_talk' };
  if (opts.text.trimStart().startsWith('/')) return { ok: false, reason: 'command' };
  return { ok: true };
}

/** Editing or deleting is allowed ONLY when the message is guaranteed not to be in flight or sent. */
export function isEditableOfflineStatus(status: OfflineStatus): boolean {
  return status === 'pending' || status === 'needs_confirm' || status === 'rejected';
}

export interface PendingAttachmentInput {
  sourceUri: string;
  name: string;
  size: number;
  isImage: boolean;
}

export interface EnqueueInput {
  node: string;
  slug: string;
  text: string;
  quote?: string;
  attachments?: PendingAttachmentInput[];
}

export interface FlushContext {
  act: <R>(action: PhoneAction) => Promise<R>;
  /** True when the desktop advertises `messageDedup: true` in `Action::Computer`. */
  messageDedup: boolean;
  now?: () => number;
  onSent?: (msg: OfflineMessage) => void;
}

const randomHex32 = () =>
  Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join('');

const isTransientNetworkError = (e: unknown): boolean =>
  e instanceof DeskRemoteError && (e.code === 'unreachable' || e.code === 'timeout');

function classifyRejection(e: unknown): { code: OfflineRejectCode; message: string } {
  const message = e instanceof Error ? e.message : String(e);
  if (e instanceof DeskRemoteError) {
    if (e.code === 'locked') return { code: 'locked', message };
    if (e.code === 'forbidden') return { code: 'forbidden', message };
    if (e.code === 'unauthorized') return { code: 'unauthorized', message };
  }
  const lower = message.toLowerCase();
  if (lower.includes('tylko przeczytać') || lower.includes('read-only') || lower.includes('only read')) {
    return { code: 'read_only', message };
  }
  if (lower.includes('stale') || lower.includes('nie znaleziono') || lower.includes('not found') || lower.includes('closed')) {
    return { code: 'stale_session', message };
  }
  if (lower.includes('too large') || lower.includes('40 mb')) {
    return { code: 'too_large', message };
  }
  return { code: 'unknown', message };
}

export class OfflineQueueController {
  private items: OfflineMessage[] = [];
  private loaded = false;
  private listeners = new Set<() => void>();
  private flushingNodes = new Set<string>();
  private genId: () => string;
  private now: () => number;

  constructor(
    private readonly storage: OfflineQueueStorage = expoOfflineQueueStorage,
    opts: { genId?: () => string; now?: () => number } = {},
  ) {
    this.genId = opts.genId ?? randomHex32;
    this.now = opts.now ?? Date.now;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit() {
    for (const l of this.listeners) l();
  }

  private async persist() {
    await this.storage.writeIndex(this.items);
    this.emit();
  }

  async load(): Promise<OfflineMessage[]> {
    if (this.loaded) return this.snapshot();
    const raw = await this.storage.readIndex();
    // If the app was killed while a message was in `sending`, move it back to `pending` while keeping
    // `attemptedSend: true` so legacy desktops without `messageDedup` will never auto-retry blindly.
    this.items = raw.map((item) =>
      item.status === 'sending' ? { ...item, status: 'pending', attemptedSend: true } : item,
    );
    this.loaded = true;
    await this.persist();
    return this.snapshot();
  }

  snapshot(): OfflineMessage[] {
    return this.items.map((m) => ({ ...m, attachments: m.attachments.map((a) => ({ ...a })) }));
  }

  listForChat(node: string | null, slug: string | null): OfflineMessage[] {
    if (!node || !slug) return [];
    return this.items
      .filter((m) => m.node === node && m.slug === slug)
      .map((m) => ({ ...m, attachments: m.attachments.map((a) => ({ ...a })) }));
  }

  countWaitingForNode(node: string): number {
    return this.items.filter(
      (m) => m.node === node && (m.status === 'pending' || m.status === 'needs_confirm' || m.status === 'rejected'),
    ).length;
  }

  countWaitingForChat(node: string, slug: string): number {
    return this.items.filter(
      (m) =>
        m.node === node &&
        m.slug === slug &&
        (m.status === 'pending' || m.status === 'needs_confirm' || m.status === 'rejected'),
    ).length;
  }

  async enqueue(input: EnqueueInput): Promise<OfflineMessage> {
    if (!this.loaded) await this.load();
    const text = input.text.trim();
    const rawAttachments = input.attachments ?? [];
    if (!text && !rawAttachments.length) {
      throw new Error('Cannot queue an empty message');
    }
    for (const att of rawAttachments) {
      if (att.size > MAX_UPLOAD) {
        throw new Error('Attachment exceeds 40 MB limit');
      }
    }
    const clientMessageId = this.genId();
    const copied: QueuedAttachment[] = [];
    try {
      for (const att of rawAttachments) {
        const localId = this.genId();
        const localUri = await this.storage.copyAttachment(att.sourceUri, localId, att.name);
        copied.push({
          localId,
          name: att.name,
          localUri,
          size: att.size,
          isImage: att.isImage,
        });
      }
    } catch (e) {
      for (const done of copied) await this.storage.deleteAttachment(done.localUri);
      throw e;
    }

    const ts = this.now();
    const msg: OfflineMessage = {
      clientMessageId,
      node: input.node,
      slug: input.slug,
      text,
      ...(input.quote ? { quote: input.quote } : {}),
      attachments: copied,
      createdAt: ts,
      updatedAt: ts,
      status: 'pending',
      attempts: 0,
    };
    this.items = [...this.items, msg];
    await this.persist();
    return { ...msg, attachments: msg.attachments.map((a) => ({ ...a })) };
  }

  /**
   * Edits a queued message ONLY if it has not entered `sending` or `sent`.
   * Returns false if the message is missing or locked in flight.
   */
  async edit(clientMessageId: string, nextText: string): Promise<boolean> {
    const idx = this.items.findIndex((m) => m.clientMessageId === clientMessageId);
    if (idx < 0) return false;
    const current = this.items[idx];
    if (!isEditableOfflineStatus(current.status)) return false;
    const trimmed = nextText.trim();
    if (!trimmed && current.attachments.length === 0) return false;
    const ts = this.now();
    this.items[idx] = {
      ...current,
      text: trimmed,
      status: 'pending',
      createdAt: ts,
      updatedAt: ts,
      confirmedAfterStale: false,
      lastError: undefined,
      rejectCode: undefined,
    };
    await this.persist();
    return true;
  }

  /**
   * Removes a queued message ONLY if it has not entered `sending` or `sent`.
   * Cleans up any persisted local attachment copies.
   */
  async remove(clientMessageId: string): Promise<boolean> {
    const idx = this.items.findIndex((m) => m.clientMessageId === clientMessageId);
    if (idx < 0) return false;
    const current = this.items[idx];
    if (!isEditableOfflineStatus(current.status)) return false;
    this.items.splice(idx, 1);
    for (const att of current.attachments) {
      await this.storage.deleteAttachment(att.localUri);
    }
    await this.persist();
    return true;
  }

  /** Approves sending a stale (`needs_confirm`) or retries a `rejected` message. */
  async confirmSendNow(clientMessageId: string): Promise<boolean> {
    const idx = this.items.findIndex((m) => m.clientMessageId === clientMessageId);
    if (idx < 0) return false;
    const current = this.items[idx];
    if (current.status !== 'needs_confirm' && current.status !== 'rejected') return false;
    this.items[idx] = {
      ...current,
      status: 'pending',
      confirmedAfterStale: true,
      attemptedSend: false,
      lastError: undefined,
      rejectCode: undefined,
      updatedAt: this.now(),
    };
    await this.persist();
    return true;
  }

  async clearSent(node: string, slug: string): Promise<void> {
    const before = this.items.length;
    this.items = this.items.filter((m) => !(m.node === node && m.slug === slug && m.status === 'sent'));
    if (this.items.length !== before) await this.persist();
  }

  /** Removes all queued messages and copied attachments for a disconnected computer. */
  async purgeNode(node: string): Promise<void> {
    const removed = this.items.filter((m) => m.node === node);
    if (!removed.length) return;
    this.items = this.items.filter((m) => m.node !== node);
    for (const msg of removed) {
      for (const att of msg.attachments) {
        await this.storage.deleteAttachment(att.localUri);
      }
    }
    await this.persist();
  }

  /**
   * Flushes queued messages for one paired computer (`node`) strictly FIFO per conversation (`slug`).
   * Never touches messages belonging to other computers.
   */
  async flushNode(node: string, ctx: FlushContext): Promise<void> {
    if (!this.loaded) await this.load();
    if (this.flushingNodes.has(node)) return;
    this.flushingNodes.add(node);
    const clock = ctx.now ?? this.now;
    try {
      const slugs = [...new Set(this.items.filter((m) => m.node === node && m.status !== 'sent').map((m) => m.slug))];
      for (const slug of slugs) {
        let keepGoing = true;
        while (keepGoing) {
          keepGoing = false;
          const head = this.items.find((m) => m.node === node && m.slug === slug && m.status !== 'sent');
          if (!head || head.status !== 'pending') break;

          const ts = clock();
          // Stale check (> 30 min): pause and ask owner before sending.
          if (!head.confirmedAfterStale && ts - head.createdAt >= STALE_QUEUE_MS) {
            head.status = 'needs_confirm';
            head.updatedAt = ts;
            await this.persist();
            break;
          }

          // Legacy desktop without `messageDedup`: never auto-retry a message that may already have landed.
          if (head.attemptedSend && !ctx.messageDedup) {
            head.status = 'rejected';
            head.rejectCode = 'ambiguous_legacy';
            head.lastError = 'Previous send attempt timed out on an older Desk without deduplication.';
            head.updatedAt = ts;
            await this.persist();
            break;
          }

          // Lock message into `sending` on disk BEFORE any network call (blocks edit/delete).
          head.status = 'sending';
          head.attempts += 1;
          head.attemptedSend = true;
          head.updatedAt = ts;
          await this.persist();

          try {
            const remotePaths: string[] = [];
            for (const att of head.attachments) {
              if (!att.remotePath) {
                // Fresh 32-hex uploadId per attempt avoids `create_new(true)` collision in `phone::upload`.
                const uploadId = this.genId();
                const source = this.storage.openAttachment(att);
                att.remotePath = await upload(ctx.act, uploadId, source);
                await this.persist();
              }
              remotePaths.push(att.remotePath);
            }

            await ctx.act({
              kind: 'say',
              slug: head.slug,
              text: head.text,
              files: remotePaths,
              clientMessageId: head.clientMessageId,
            });

            head.status = 'sent';
            head.updatedAt = clock();
            head.lastError = undefined;
            head.rejectCode = undefined;
            for (const att of head.attachments) {
              await this.storage.deleteAttachment(att.localUri);
            }
            await this.persist();
            ctx.onSent?.({ ...head, attachments: head.attachments.map((a) => ({ ...a })) });
            keepGoing = true;
          } catch (e) {
            if (isTransientNetworkError(e)) {
              if (ctx.messageDedup) {
                head.status = 'pending';
                head.updatedAt = clock();
                await this.persist();
              } else {
                head.status = 'rejected';
                head.rejectCode = 'ambiguous_legacy';
                head.lastError = e instanceof Error ? e.message : String(e);
                head.updatedAt = clock();
                await this.persist();
              }
              return;
            }
            const { code, message } = classifyRejection(e);
            head.status = 'rejected';
            head.rejectCode = code;
            head.lastError = message;
            head.updatedAt = clock();
            await this.persist();
            break;
          }
        }
      }
    } finally {
      this.flushingNodes.delete(node);
    }
  }
}

export const offlineQueue = new OfflineQueueController();
