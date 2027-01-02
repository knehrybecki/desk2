import { describe, expect, it } from 'vitest';
import { canAdoptSession, MANAGER_MAX_OPEN, statusLabelPl } from './managerLedger';

describe('managerLedger', () => {
  it('enforces same-project and 12-session limit before adopting a session', () => {
    expect(
      canAdoptSession({
        sessionSlug: 's-1',
        managerSlug: 'mgr-1',
        sameProject: true,
        openCount: 3,
        alreadyUnderManager: false,
      }),
    ).toEqual({ ok: true });

    const diffProj = canAdoptSession({
      sessionSlug: 's-1',
      managerSlug: 'mgr-1',
      sameProject: false,
      openCount: 3,
      alreadyUnderManager: false,
    });
    expect(diffProj.ok).toBe(false);

    const overLimit = canAdoptSession({
      sessionSlug: 's-1',
      managerSlug: 'mgr-1',
      sameProject: true,
      openCount: MANAGER_MAX_OPEN,
      alreadyUnderManager: false,
    });
    expect(overLimit.ok).toBe(false);
  });

  it('maps all ledger statuses to Polish labels', () => {
    expect(statusLabelPl('ordered')).toBe('Zlecone');
    expect(statusLabelPl('waiting')).toBe('Czeka na decyzję');
    expect(statusLabelPl('released')).toBe('Wydane');
  });
});
