import * as React from "react";
import { Check, CircleAlert, X } from "lucide-react";
import { identity, type Translate } from "../translate";

export type ToastTone = "ok" | "bad";

interface ToastItem {
  id: number;
  text: string;
  tone: ToastTone;
  actLabel?: string;
  run?: () => void;
  more?: ToastAction;
}

export interface ToastAction {
  label: string;
  run: () => void;
}

/** `more`: a second thing to do, after the first one. `tone`: explicit tone override, falling back to PL/EN error detection. */
type ToastFn = (text: string, actLabel?: string, run?: () => void, more?: ToastAction, tone?: ToastTone) => void;

const ToastContext = React.createContext<ToastFn>(() => {});

export function useToast(): ToastFn {
  return React.useContext(ToastContext);
}

const BAD_TOAST_START = /^(nie udało|nie można|nie da się|nie skopiowano|nie znaleziono|nie ma już|nieprawidłow|błąd\b|brak połączenia|brak działającej|could not\b|couldn't\b|cannot\b|can't\b|failed\b|error\b|unable to\b|invalid\b|no connection\b|no running\b|search error\b|docker error\b)/i;
const BAD_TOAST_PHRASE = /\b(could not be|couldn't be|failed to|timed out|permission denied|connection refused|no longer exists|przez błąd|niedozwolone znaki|jest już nieaktualn|no longer waiting|nie powiodł)/i;

export const toastTone = (text: string): ToastTone => {
  const clean = text.trim();
  return BAD_TOAST_START.test(clean) || BAD_TOAST_PHRASE.test(clean) ? "bad" : "ok";
};

/** Toast stack (.toast-stack > .toast.surface): last 3, each fades after 5 s. Place it inside `.app2`. */
export function ToastProvider({ children, tr = identity }: { tr?: Translate; children: React.ReactNode }) {
  const [items, setItems] = React.useState<ToastItem[]>([]);
  const nextId = React.useRef(0);
  const timers = React.useRef<number[]>([]);

  React.useEffect(() => () => timers.current.forEach((t) => window.clearTimeout(t)), []);

  const dismiss = React.useCallback((id: number) => setItems((s) => s.filter((x) => x.id !== id)), []);

  const toast = React.useCallback<ToastFn>((text, actLabel, run, more, tone) => {
    const id = ++nextId.current;
    setItems((s) => [...s, { id, text, tone: tone ?? toastTone(text), actLabel, run, more }].slice(-3));
    timers.current.push(window.setTimeout(() => dismiss(id), 5000));
  }, [dismiss]);

  return (
    <ToastContext.Provider value={toast}>
      {children}
      <div className="toast-stack">
        {items.map(({ id, ...item }) => <Toast key={id} {...item} tr={tr} onDismiss={() => dismiss(id)} />)}
      </div>
    </ToastContext.Provider>
  );
}

export function Toast({ tr = identity, onDismiss, ...n }: Omit<ToastItem, "id"> & {
  tr?: Translate;
  onDismiss: () => void;
}) {
  const act = (run?: () => void) => { onDismiss(); run?.(); };
  return (
    <div className="toast surface" data-tone={n.tone} role="status">
      {n.tone === "bad" ? <CircleAlert size={15} aria-hidden="true" /> : <Check size={15} aria-hidden="true" />}
      <span>{n.text}</span>
      {n.actLabel ? (
        <button type="button" className="btn-ghost" onClick={() => act(n.run)}>
          {n.actLabel}
        </button>
      ) : null}
      {n.more ? (
        <button type="button" className="btn-ghost" onClick={() => act(n.more?.run)}>
          {n.more.label}
        </button>
      ) : null}
      <button
        type="button"
        className="icon-btn"
        aria-label={tr("Zamknij powiadomienie")}
        title={tr("Zamknij")}
        onClick={onDismiss}
      >
        <X size={14} aria-hidden="true" />
      </button>
    </div>
  );
}
