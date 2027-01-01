import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls = vi.hoisted(() => ({
  last: null as unknown,
  deliver: (_response: unknown) => {},
  categories: [] as { id: string; actions: { identifier: string }[] }[],
  handler: null as null | { handleNotification: (n: object) => Promise<{ shouldShowBanner: boolean; shouldPlaySound: boolean }> },
}));

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
vi.mock('expo-crypto', () => ({ getRandomValues: (b: Uint8Array) => b }));
vi.mock('expo-local-authentication', () => ({}));
vi.mock('expo-notifications', () => ({
  addNotificationResponseReceivedListener: (listener: typeof calls.deliver) => { calls.deliver = listener; return { remove() {} }; },
  getLastNotificationResponse: () => calls.last,
  clearLastNotificationResponse: () => { calls.last = null; },
  AndroidImportance: { HIGH: 4 },
  AndroidNotificationVisibility: { PRIVATE: 0 },
  setNotificationChannelAsync: async () => {},
  setNotificationHandler: (h: typeof calls.handler) => { calls.handler = h; },
  setNotificationCategoryAsync: async (id: string, actions: { identifier: string }[]) => {
    calls.categories.push({ id, actions });
  },
}));

beforeEach(() => {
  calls.categories.length = 0;
});

describe('while the app is in front', () => {
  it('shows what came from Desk, not what the app says on its screen itself', async () => {
    const { configureApprovalNotificationHandler } = await import('./approvalNotificationService');
    configureApprovalNotificationHandler();
    const shown = async (data: unknown) => {
      const a = await calls.handler!.handleNotification({ request: { content: { data } } });
      return [a.shouldShowBanner, a.shouldPlaySound];
    };
    expect(await shown({ kind: 'desk_push' })).toEqual([true, true]);
    for (const data of [{ kind: 'approval_request' }, { kind: 'botReply' }, {}, null]) expect(await shown(data)).toEqual([false, false]);
  });
});

describe('approval notification category', () => {
  it('offers Reject only: no notification action can approve', async () => {
    const { registerApprovalNotificationCategory } = await import('./approvalNotificationService');
    await registerApprovalNotificationCategory({ reject: 'Reject', channelName: 'Approvals', reply: 'Reply', send: 'Send', message: 'Message' });
    expect(calls.categories).toHaveLength(2);
    expect(calls.categories[0].actions.map((a) => a.identifier)).toEqual(['reject']);
    expect(calls.categories[1]).toMatchObject({ id: 'desk_message', actions: [{
      identifier: 'desk_reply', textInput: { submitButtonTitle: 'Send', placeholder: 'Message' },
      options: { isAuthenticationRequired: true, opensAppToForeground: false },
    }] });
  });

  it('takes a mirrored text reply once across startup and listener delivery, never from a consent or a generic push', async () => {
    const { subscribeToNoticeReplies } = await import('./approvalNotificationService');
    const receive = vi.fn();
    const date = Date.now(), from = 'a'.repeat(16), reply = 'b'.repeat(32);
    const action = (more = {}, userText = ' Yes ', categoryIdentifier = 'desk_message', at = date) => ({
      actionIdentifier: 'desk_reply', userText,
      notification: { date: at, request: { content: { categoryIdentifier, data: { kind: 'desk_push', what: 'finished', from, reply, ...more } } } },
    });
    calls.last = action();
    const stop = subscribeToNoticeReplies(receive);
    expect(calls.last).toBeNull();
    calls.deliver(action());
    const next = { reply: 'c'.repeat(32) };
    for (const other of [action({ ...next, what: 'approval' }), action({ ...next, kind: 'permission_request' }),
      action({ ...next, from: null }), action({ reply: undefined }), action(next, ' ', 'desk_message'),
      action(next, '/allow'), action(next, 'Yes', 'approval_request'), action(next, 'Yes', 'desk_message', date - 1800000)]) calls.deliver(other);
    expect(receive.mock.calls).toEqual([[{ from, reply, text: 'Yes', date }]]);
    calls.deliver(action({ ...next, what: 'botReply' }));
    expect(receive).toHaveBeenCalledTimes(2);
    stop();
  });
});
