import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls = vi.hoisted(() => ({ categories: [] as { id: string; actions: { identifier: string }[] }[] }));

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
vi.mock('expo-crypto', () => ({ getRandomValues: (b: Uint8Array) => b }));
vi.mock('expo-local-authentication', () => ({}));
vi.mock('expo-notifications', () => ({
  AndroidImportance: { HIGH: 4 },
  AndroidNotificationVisibility: { PRIVATE: 0 },
  setNotificationChannelAsync: async () => {},
  setNotificationCategoryAsync: async (id: string, actions: { identifier: string }[]) => {
    calls.categories.push({ id, actions });
  },
}));

beforeEach(() => {
  calls.categories.length = 0;
});

describe('approval notification category', () => {
  it('offers Reject only: no notification action can approve', async () => {
    const { registerApprovalNotificationCategory } = await import('./approvalNotificationService');
    await registerApprovalNotificationCategory({ reject: 'Reject', channelName: 'Approvals' });
    expect(calls.categories).toHaveLength(1);
    expect(calls.categories[0].actions.map((a) => a.identifier)).toEqual(['reject']);
  });
});
