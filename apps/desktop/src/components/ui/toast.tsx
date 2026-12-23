import * as React from "react";

interface ToastItem {
  id: number;
  text: string;
  actLabel?: string;
  run?: () => void;
  more?: ToastAction;
}

export interface ToastAction {
  label: string;
  run: () => void;
}

/** `more`: a second thing to do, after the first one. */
type ToastFn = (text: string, actLabel?: string, run?: () => void, more?: ToastAction) => void;

const ToastContext = React.createContext<ToastFn>(() => {});

export function useToast(): ToastFn {
  return React.useContext(ToastContext);
}

/** Toast stack (.toast-stack > .toast.surface): last 3, each fades after 5 s. Place it inside `.app2`. */
export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = React.useState<ToastItem[]>([]);
  const nextId = React.useRef(0);
  const timers = React.useRef<number[]>([]);

  React.useEffect(() => () => timers.current.forEach((t) => window.clearTimeout(t)), []);

  const dismiss = React.useCallback((id: number) => setItems((s) => s.filter((x) => x.id !== id)), []);

  const toast = React.useCallback<ToastFn>((text, actLabel, run, more) => {
    const id = ++nextId.current;
    setItems((s) => [...s, { id, text, actLabel, run, more }].slice(-3));
    timers.current.push(window.setTimeout(() => dismiss(id), 5000));
  }, [dismiss]);

  return (
    <ToastContext.Provider value={toast}>
      {children}
      <ToastStack items={items} onDismiss={dismiss} onAction={(id, run) => { dismiss(id); run?.(); }} />
    </ToastContext.Provider>
  );
}

function ToastStack({
  items,
  onAction,
  onDismiss,
}: {
  items: ToastItem[];
  onAction: (id: number, run?: () => void) => void;
  onDismiss: (id: number) => void;
}) {
  return (
    <div className="toast-stack">
      {items.map((n) => (
        <div key={n.id} className="toast surface" role="status">
          <span>{n.text}</span>
          {n.actLabel ? (
            <button type="button" className="btn-ghost btn-sm" onClick={() => onAction(n.id, n.run)}>
              {n.actLabel}
            </button>
          ) : null}
          {n.more ? (
            <button type="button" className="btn-ghost btn-sm" onClick={() => onAction(n.id, n.more?.run)}>
              {n.more.label}
            </button>
          ) : null}
          <button
            type="button"
            className="icon-btn"
            style={{ width: 22, height: 22, marginLeft: 4 }}
            aria-label="Zamknij powiadomienie"
            title="Zamknij"
            onClick={() => onDismiss(n.id)}
          >
            ✕
          </button>
        </div>
      ))}
    </div>
  );
}
