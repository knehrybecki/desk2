import { invoke } from '@tauri-apps/api/core';

export type LedgerTaskStatus =
  | 'ordered'
  | 'working'
  | 'waiting'
  | 'error'
  | 'done'
  | 'merged'
  | 'released';

export type ManagerRuleScope = 'managerOnly' | 'managerAndSubsessions';

export interface LedgerTask {
  id: string;
  slug: string;
  title: string;
  branch: string;
  agent: string;
  model: string;
  status: LedgerTaskStatus;
  adopted: boolean;
  summary: string;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface ManagerRule {
  id: string;
  text: string;
  scope: ManagerRuleScope;
  createdAtMs: number;
}

export interface ManagerLedgerView {
  managerSlug: string;
  tasks: LedgerTask[];
  rules: ManagerRule[];
  openCount: number;
  limit: number;
  contextBytes: number;
  maxContextBytes: number;
}

export const MANAGER_LEDGER_EVENT = 'manager-ledger://changed';
export const MANAGER_MAX_OPEN = 12;

export function canAdoptSession(opts: {
  sessionSlug: string;
  managerSlug: string;
  sameProject: boolean;
  openCount: number;
  alreadyUnderManager: boolean;
}): { ok: true } | { ok: false; reason: string } {
  if (!opts.sessionSlug || !opts.managerSlug || opts.sessionSlug === opts.managerSlug) {
    return { ok: false, reason: 'Nie można oddać sesji samej sobie.' };
  }
  if (opts.alreadyUnderManager) {
    return { ok: false, reason: 'Ta sesja jest już pod opieką tego Kierownika.' };
  }
  if (!opts.sameProject) {
    return { ok: false, reason: 'Można oddać tylko sesję z tego samego projektu co Kierownik.' };
  }
  if (opts.openCount >= MANAGER_MAX_OPEN) {
    return { ok: false, reason: `Kierownik ma już ${opts.openCount} otwartych sesji (limit ${MANAGER_MAX_OPEN}).` };
  }
  return { ok: true };
}

export function statusLabelPl(status: LedgerTaskStatus): string {
  switch (status) {
    case 'ordered': return 'Zlecone';
    case 'working': return 'W trakcie';
    case 'waiting': return 'Czeka na decyzję';
    case 'error': return 'Błąd';
    case 'done': return 'Gotowe';
    case 'merged': return 'Scalone';
    case 'released': return 'Wydane';
  }
}

export function loadManagerLedger(managerSlug: string): Promise<ManagerLedgerView> {
  return invoke<ManagerLedgerView>('manager_ledger_view', { managerSlug });
}

export function addManagerRule(
  managerSlug: string,
  projectPath: string,
  text: string,
  scope: ManagerRuleScope,
): Promise<ManagerRule> {
  return invoke<ManagerRule>('manager_rule_add', { managerSlug, projectPath, text, scope });
}

export function removeManagerRule(managerSlug: string, ruleId: string): Promise<void> {
  return invoke<void>('manager_rule_remove', { managerSlug, ruleId });
}

export function adoptSessionToManager(
  sessionSlug: string,
  managerSlug: string,
  summary?: string,
): Promise<ManagerLedgerView> {
  return invoke<ManagerLedgerView>('adopt_session_to_manager', {
    sessionSlug,
    managerSlug,
    summary: summary ?? null,
  });
}

export function detachSessionFromManager(
  sessionSlug: string,
  managerSlug: string,
): Promise<ManagerLedgerView> {
  return invoke<ManagerLedgerView>('detach_session_from_manager', {
    sessionSlug,
    managerSlug,
  });
}
