import { useEffect, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import {
  addManagerRule,
  adoptSessionToManager,
  detachSessionFromManager,
  loadManagerLedger,
  MANAGER_LEDGER_EVENT,
  removeManagerRule,
  statusLabelPl,
  type ManagerLedgerView,
  type ManagerRuleScope,
} from '@/lib/managerLedger';

export interface ManagerLedgerPanelProps {
  managerSlug: string;
  projectPath: string;
}

export function ManagerLedgerPanel({ managerSlug, projectPath }: ManagerLedgerPanelProps) {
  const [view, setView] = useState<ManagerLedgerView | null>(null);
  const [tab, setTab] = useState<'tasks' | 'rules'>('tasks');
  const [ruleText, setRuleText] = useState('');
  const [scope, setScope] = useState<ManagerRuleScope>('managerAndSubsessions');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const refresh = () => {
      loadManagerLedger(managerSlug)
        .then((next) => { if (alive) setView(next); })
        .catch((err) => { if (alive) setError(String(err)); });
    };
    refresh();
    const unlisten =
      typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
        ? listen(MANAGER_LEDGER_EVENT, refresh).catch(() => () => {})
        : null;
    return () => {
      alive = false;
      void unlisten?.then((fn) => fn());
    };
  }, [managerSlug]);

  async function onAddRule() {
    setError(null);
    try {
      await addManagerRule(managerSlug, projectPath, ruleText, scope);
      setRuleText('');
      setView(await loadManagerLedger(managerSlug));
    } catch (err) {
      setError(String(err));
    }
  }

  async function onRemoveRule(ruleId: string) {
    setError(null);
    try {
      await removeManagerRule(managerSlug, ruleId);
      setView(await loadManagerLedger(managerSlug));
    } catch (err) {
      setError(String(err));
    }
  }

  async function onDetach(slug: string) {
    setError(null);
    try {
      setView(await detachSessionFromManager(slug, managerSlug));
    } catch (err) {
      setError(String(err));
    }
  }

  return (
    <aside className="ml-panel" aria-label="Lista zleceń i zasady Kierownika">
      <header className="ml-head">
        <strong>Kierownik</strong>
        <span className="badge mono">
          {view ? `${view.openCount} / ${view.limit}` : '0 / 12'}
        </span>
      </header>
      <div className="seg" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'tasks'} onClick={() => setTab('tasks')}>
          Lista zleceń ({view?.tasks.length ?? 0})
        </button>
        <button type="button" role="tab" aria-selected={tab === 'rules'} onClick={() => setTab('rules')}>
          Zasady ({view?.rules.length ?? 0})
        </button>
      </div>
      {error ? <p className="field-err" role="alert">{error}</p> : null}
      {tab === 'tasks' ? (
        <div className="ml-list">
          {view?.tasks.length ? (
            view.tasks.map((task) => (
              <div key={task.id} className="ml-card">
                <div className="ml-row">
                  <span>{task.title}</span>
                  <span className="badge">{statusLabelPl(task.status)}</span>
                </div>
                <div className="ml-meta mono">
                  <span>{task.agent}</span>
                  {task.adopted ? <span className="badge">Oddana</span> : null}
                  {task.adopted ? (
                    <button type="button" className="btn-quiet" onClick={() => onDetach(task.slug)}>
                      Odłącz od Kierownika
                    </button>
                  ) : null}
                </div>
              </div>
            ))
          ) : (
            <p className="muted">Brak zleceń na liście Kierownika.</p>
          )}
        </div>
      ) : (
        <div className="ml-rules">
          <div className="ml-rule-form">
            <input
              className="field"
              value={ruleText}
              onChange={(e) => setRuleText(e.target.value)}
              placeholder="Od teraz…"
              maxLength={180}
            />
            <div className="seg">
              <button
                type="button"
                aria-pressed={scope === 'managerOnly'}
                onClick={() => setScope('managerOnly')}
              >
                Tylko Kierownik
              </button>
              <button
                type="button"
                aria-pressed={scope === 'managerAndSubsessions'}
                onClick={() => setScope('managerAndSubsessions')}
              >
                Kierownik i podsesje
              </button>
            </div>
            <button type="button" className="btn-primary" onClick={onAddRule} disabled={!ruleText.trim()}>
              Zapisz zasadę
            </button>
          </div>
          {view?.rules.map((rule) => (
            <div key={rule.id} className="ml-card">
              <p>{rule.text}</p>
              <div className="ml-meta">
                <span className="badge">
                  {rule.scope === 'managerOnly' ? 'Tylko Kierownik' : 'Kierownik i podsesje'}
                </span>
                <button type="button" className="btn-quiet" onClick={() => onRemoveRule(rule.id)}>
                  Usuń
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </aside>
  );
}

export { adoptSessionToManager, detachSessionFromManager };
