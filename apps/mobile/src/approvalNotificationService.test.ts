import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls = vi.hoisted(() => ({
  categories: [] as { id: string; actions: { identifier: string }[] }[],
  handler: null as null | { handleNotification: (n: object) => Promise<{ shouldShowBanner: boolean; shouldPlaySound: boolean }> },
}));

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
vi.mock('expo-crypto', () => ({ getRandomValues: (b: Uint8Array) => b }));
vi.mock('expo-local-authentication', () => ({}));
vi.mock('expo-notifications', () => ({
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
    await registerApprovalNotificationCategory({ reject: 'Reject', channelName: 'Approvals' });
    expect(calls.categories).toHaveLength(1);
    expect(calls.categories[0].actions.map((a) => a.identifier)).toEqual(['reject']);
  });
});
