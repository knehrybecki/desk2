import { describe, expect, it } from 'vitest';
import type { PhoneAction } from '@desk2/protocol';
import { DeskRemoteError } from '../irohTransport';
import { isQueueableChatTarget, OfflineQueueController, STALE_QUEUE_MS } from './offlineQueue';
import { createMemoryOfflineStorage } from './offlineQueueStore';

function makeController(startMs = 1_000_000) {
  let now = startMs;
  let seq = 1;
  const storage = createMemoryOfflineStorage();
  const controller = new OfflineQueueController(storage, {
    now: () => now,
    genId: () => String(seq++).padStart(32, '0'),
  });
  return {
    storage,
    controller,
    advance: (ms: number) => {
      now += ms;
    },
    getNow: () => now,
  };
}

describe('offlineQueue', () => {
  it('enforces hard safety boundary: never queues approvals, questions, terminal, commands, read-only or new talk', () => {
    const base = {
      slug: 'sess-1',
      isNewTalk: false,
      isTerminal: false,
      isReadOnly: false,
      hasPendingApproval: false,
      hasPendingQuestion: false,
      text: 'Popraw test płatności',
    };
    expect(isQueueableChatTarget(base)).toEqual({ ok: true });
    expect(isQueueableChatTarget({ ...base, hasPendingApproval: true })).toEqual({ ok: false, reason: 'approval' });
    expect(isQueueableChatTarget({ ...base, hasPendingQuestion: true })).toEqual({ ok: false, reason: 'question' });
    expect(isQueueableChatTarget({ ...base, isTerminal: true })).toEqual({ ok: false, reason: 'terminal' });
    expect(isQueueableChatTarget({ ...base, isReadOnly: true })).toEqual({ ok: false, reason: 'read_only' });
    expect(isQueueableChatTarget({ ...base, isNewTalk: true })).toEqual({ ok: false, reason: 'new_talk' });
    expect(isQueueableChatTarget({ ...base, text: '/model opus' })).toEqual({ ok: false, reason: 'command' });
  });

  it('isolates queues per paired computer and conversation, and purges only the disconnected computer', async () => {
    const { controller, storage } = makeController();
    storage.files.set('file:///tmp/a.jpg', new Uint8Array([1, 2, 3]));
    storage.files.set('file:///tmp/b.jpg', new Uint8Array([4, 5, 6]));

    await controller.enqueue({
      node: 'node-mac',
      slug: 'sess-shared',
      text: 'Do Maca',
      attachments: [{ sourceUri: 'file:///tmp/a.jpg', name: 'a.jpg', size: 3, isImage: true }],
    });
    await controller.enqueue({
      node: 'node-pc',
      slug: 'sess-shared',
      text: 'Do PC',
      attachments: [{ sourceUri: 'file:///tmp/b.jpg', name: 'b.jpg', size: 3, isImage: true }],
    });

    const sentToMac: PhoneAction[] = [];
    await controller.flushNode('node-mac', {
      messageDedup: true,
      act: async <R,>(action: PhoneAction): Promise<R> => {
        sentToMac.push(action);
        if (action.kind === 'upload') return { path: `/uploads/${action.id}/a.jpg` } as R;
        return {} as R;
      },
    });

    expect(sentToMac.filter((a) => a.kind === 'say')).toHaveLength(1);
    expect((sentToMac.find((a) => a.kind === 'say') as Extract<PhoneAction, { kind: 'say' }>).text).toBe('Do Maca');
    // PC queue is completely untouched.
    expect(controller.listForChat('node-pc', 'sess-shared')).toHaveLength(1);
    expect(controller.listForChat('node-pc', 'sess-shared')[0].status).toBe('pending');

    await controller.purgeNode('node-pc');
    expect(controller.listForChat('node-pc', 'sess-shared')).toHaveLength(0);
  });

  it('locks edit and delete once a message enters sending (in-flight race protection)', async () => {
    const { controller } = makeController();
    const queued = await controller.enqueue({ node: 'node-mac', slug: 's1', text: 'Oryginał' });

    let releaseSend!: () => void;
    const sendGate = new Promise<void>((r) => {
      releaseSend = r;
    });

    const flushPromise = controller.flushNode('node-mac', {
      messageDedup: true,
      act: async <R,>(): Promise<R> => {
        await sendGate;
        return {} as R;
      },
    });

    // Wait a microtask so flushNode persists `sending` before hitting `act`.
    await Promise.resolve();
    await Promise.resolve();

    expect(controller.listForChat('node-mac', 's1')[0].status).toBe('sending');
    expect(await controller.edit(queued.clientMessageId, 'Zmieniona w locie')).toBe(false);
    expect(await controller.remove(queued.clientMessageId)).toBe(false);

    releaseSend();
    await flushPromise;
    expect(controller.listForChat('node-mac', 's1')[0].status).toBe('sent');
  });

  it('pauses messages older than 30 min in needs_confirm and preserves FIFO order until confirmed', async () => {
    const { controller, advance } = makeController(10_000);
    const oldMsg = await controller.enqueue({ node: 'node-mac', slug: 's1', text: 'Starsza wiadomość' });
    advance(STALE_QUEUE_MS + 1_000);
    await controller.enqueue({ node: 'node-mac', slug: 's1', text: 'Nowsza wiadomość' });

    const sentTexts: string[] = [];
    const act = async <R,>(action: PhoneAction): Promise<R> => {
      if (action.kind === 'say') sentTexts.push(action.text);
      return {} as R;
    };

    await controller.flushNode('node-mac', { messageDedup: true, act });
    // Neither message may be sent yet: oldMsg needs confirmation and blocks FIFO head.
    expect(sentTexts).toEqual([]);
    expect(controller.listForChat('node-mac', 's1')[0].status).toBe('needs_confirm');
    expect(controller.listForChat('node-mac', 's1')[1].status).toBe('pending');

    expect(await controller.confirmSendNow(oldMsg.clientMessageId)).toBe(true);
    await controller.flushNode('node-mac', { messageDedup: true, act });
    expect(sentTexts).toEqual(['Starsza wiadomość', 'Nowsza wiadomość']);
  });

  it('reuses clientMessageId with fresh uploadId on dedup desktop, and never auto-retries ambiguous legacy timeout', async () => {
    const { controller, storage } = makeController();
    storage.files.set('file:///tmp/pic.jpg', new Uint8Array([9, 8, 7]));
    const msg = await controller.enqueue({
      node: 'node-dedup',
      slug: 's1',
      text: 'Ze zdjęciem',
      attachments: [{ sourceUri: 'file:///tmp/pic.jpg', name: 'pic.jpg', size: 3, isImage: true }],
    });

    const uploadIds: string[] = [];
    const sayIds: string[] = [];
    let failFirstUpload = true;
    await controller.flushNode('node-dedup', {
      messageDedup: true,
      act: async <R,>(action: PhoneAction): Promise<R> => {
        if (action.kind === 'upload') {
          uploadIds.push(action.id);
          if (failFirstUpload) {
            failFirstUpload = false;
            throw new DeskRemoteError('timeout', 'network dropped');
          }
          return { path: `/uploads/${action.id}/pic.jpg` } as R;
        }
        if (action.kind === 'say' && action.clientMessageId) sayIds.push(action.clientMessageId);
        return {} as R;
      },
    });
    // Transient timeout on dedup-capable desktop returns to `pending`.
    expect(controller.listForChat('node-dedup', 's1')[0].status).toBe('pending');

    await controller.flushNode('node-dedup', {
      messageDedup: true,
      act: async <R,>(action: PhoneAction): Promise<R> => {
        if (action.kind === 'upload') {
          uploadIds.push(action.id);
          return { path: `/uploads/${action.id}/pic.jpg` } as R;
        }
        if (action.kind === 'say' && action.clientMessageId) sayIds.push(action.clientMessageId);
        return {} as R;
      },
    });
    expect(uploadIds).toHaveLength(2);
    expect(uploadIds[0]).not.toBe(uploadIds[1]);
    expect(sayIds).toEqual([msg.clientMessageId]);
    expect(controller.listForChat('node-dedup', 's1')[0].status).toBe('sent');

    // Legacy desktop without `messageDedup`: timeout must NOT auto-retry blindly.
    await controller.enqueue({ node: 'node-legacy', slug: 's2', text: 'Do starego Deska' });
    await controller.flushNode('node-legacy', {
      messageDedup: false,
      act: async () => {
        throw new DeskRemoteError('timeout', 'lost ack');
      },
    });
    const legacy = controller.listForChat('node-legacy', 's2')[0];
    expect(legacy.status).toBe('rejected');
    expect(legacy.rejectCode).toBe('ambiguous_legacy');
  });
});
