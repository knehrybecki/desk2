// Dialogs for the "Powtórki" tab: pre-recording intro + permissions, pre-start value prompt, and delete confirmation.
import { useEffect, useState, type FormEvent } from "react";
import type { ScreenPermissions } from "@desk2/protocol";
import { isStepRisky, isTypableText, stepPrimaryName, type Replay, type Tr } from "@/lib/replay";
import { IconDone, IconLock, IconLost, IconPlay, IconRec, IconShield, IconTrash } from "./ReplayIcons";

export function RecordIntroDialog({
  permissions,
  busy,
  error,
  tr,
  onOpenSettings,
  onStart,
  onClose,
}: {
  permissions?: ScreenPermissions;
  busy: boolean;
  error: string;
  tr: Tr;
  onOpenSettings: (pane: "accessibility" | "screenRecording" | "inputMonitoring") => void;
  onStart: () => void;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const isWayland = Boolean(permissions?.session?.startsWith("wayland"));
  const isMacPlatform = permissions?.platform ? permissions.platform === "macos" : true;
  const unsupported = permissions ? !permissions.supported || isWayland : false;
  const missingPane: "accessibility" | "inputMonitoring" | null =
    permissions && !unsupported && isMacPlatform
      ? !permissions.accessibility
        ? "accessibility"
        : permissions.inputMonitoring === false
          ? "inputMonitoring"
          : null
      : null;

  const permBadges: { label: string; ok: boolean }[] = [
    { label: tr("Dostępność"), ok: permissions ? permissions.accessibility : true },
    { label: tr("Monitorowanie wejścia"), ok: permissions ? permissions.inputMonitoring !== false : true },
    { label: tr("Nagrywanie ekranu"), ok: permissions ? permissions.screenRecording : true },
  ];

  return (
    <div className="scrim" onClick={onClose}>
      <div
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-label={tr("Zanim zaczniesz nagrywać")}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="dlg-head">
          <div className="dlg-head-copy">
            <h2 className="dlg-title">{tr("Zanim zaczniesz nagrywać")}</h2>
            <p className="dlg-sub">{tr("Zrób wszystko tak jak zwykle. Desk zapisze, co klikasz, a nie gdzie.")}</p>
          </div>
        </div>

        <ul className="pw-facts">
          <li>
            <IconDone size={16} strokeWidth={2} />
            <span>
              <b>{tr("Zapisze")}</b>{" "}
              {tr("nazwy przycisków i pól, wpisany tekst, skróty i mały obrazek celu")}
            </span>
          </li>
          <li>
            <IconLock size={16} />
            <span>
              <b>{tr("Nie zapisze")}</b>{" "}
              {tr("haseł, zawartości schowka, menedżera haseł ani terminala")}
            </span>
          </li>
          <li>
            <IconShield size={16} />
            <span>
              <b>{tr("Zostaje na tym komputerze.")}</b>{" "}
              {tr("Żaden agent tego nie dostaje, dopóki nie poprosisz go o pomoc")}
            </span>
          </li>
        </ul>

        <div className="pw-perm">
          {permBadges.map((item) => (
            <span key={item.label} className={`badge ${item.ok ? "badge--emerald" : "badge--amber"}`}>
              {item.ok ? <IconDone size={12} strokeWidth={2.4} /> : <IconLost size={12} strokeWidth={2.4} />}
              {item.ok ? item.label : tr("{name}: brak").replace("{name}", item.label)}
            </span>
          ))}
          <span className="muted">
            {unsupported
              ? permissions?.reason || tr("Nagrywanie kroków nie jest obsługiwane na tym systemie.")
              : missingPane
                ? tr("Bez tej zgody Desk nie widzi Twoich kliknięć w innych programach.")
                : tr("Zgody systemowe są włączone")}
          </span>
        </div>

        {error && (
          <p className="field-err" role="alert">
            <IconLost size={14} />
            {error}
          </p>
        )}

        <div className="dlg-foot">
          <button type="button" className="btn-quiet" disabled={busy} onClick={onClose}>
            {tr("Anuluj")}
          </button>
          {missingPane ? (
            <button type="button" className="btn-primary" autoFocus onClick={() => onOpenSettings(missingPane)}>
              {tr("Otwórz ustawienia macOS")}
            </button>
          ) : (
            <button
              type="button"
              className="btn-primary"
              autoFocus
              disabled={busy || unsupported}
              data-busy={busy}
              onClick={onStart}
            >
              <IconRec />
              {tr("Zacznij nagrywać")}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export function BeforeStartDialog({
  replay,
  busy,
  error,
  tr,
  onRun,
  onClose,
}: {
  replay: Replay;
  busy: boolean;
  error: string;
  tr: Tr;
  onRun: (given: Record<number, string>) => void;
  onClose: () => void;
}) {
  const askSteps = replay.steps
    .map((step, index) => ({ step, index }))
    .filter(
      (
        entry,
      ): entry is {
        step: Extract<Replay["steps"][number], { do: "type" | "select" }>;
        index: number;
      } => (entry.step.do === "type" || entry.step.do === "select") && Boolean(entry.step.ask),
    );

  const [values, setValues] = useState<Record<number, string>>(() =>
    Object.fromEntries(
      askSteps.map(({ step, index }) => [index, step.do === "select" ? step.value : step.text]),
    ),
  );
  const [localError, setLocalError] = useState("");

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const ownIdx = replay.steps.findIndex((s) => s.do === "yourself");
  const riskyIdx = replay.steps.findIndex((s) => isStepRisky(s));
  const hints = [
    ownIdx >= 0 ? tr("W kroku {n} wpiszesz hasło.").replace("{n}", String(ownIdx + 1)) : "",
    riskyIdx >= 0 ? tr("Przed krokiem {n} Desk poprosi o zgodę.").replace("{n}", String(riskyIdx + 1)) : "",
  ]
    .filter(Boolean)
    .join(" ");

  const submit = (e: FormEvent) => {
    e.preventDefault();
    for (const { index } of askSteps) {
      const val = values[index] ?? "";
      if (!isTypableText(val)) {
        setLocalError(tr("Tekst nie może zawierać znaków nowej linii ani przekraczać 2000 znaków."));
        return;
      }
    }
    setLocalError("");
    onRun(values);
  };

  return (
    <div className="scrim" onClick={onClose}>
      <form
        className="dialog"
        data-small="true"
        role="dialog"
        aria-modal="true"
        aria-label={tr("Przed startem")}
        onClick={(e) => e.stopPropagation()}
        onSubmit={submit}
      >
        <div className="dlg-head">
          <div className="dlg-head-copy">
            <h2 className="dlg-title">{tr("Przed startem")}</h2>
            <p className="dlg-sub">
              {replay.engine === "browser"
                ? tr("{name} · działa bez modelu").replace("{name}", replay.name)
                : replay.name}
            </p>
          </div>
          {replay.origin?.kind === "agent" && <span className="badge badge--accent">{tr("Z agenta")}</span>}
        </div>

        {askSteps.map(({ step, index }, i) => {
          const isEmptyDefault = step.do === "type" ? !step.text : !step.value;
          return (
            <label key={index} className="pw-ask">
              <span className="pw-lab-row">
                <span className="pw-lab">{stepPrimaryName(step, tr)}</span>
                {isEmptyDefault && <span className="badge badge--amber">{tr("niezapisane")}</span>}
              </span>
              {step.do === "select" && step.options && step.options.length > 0 ? (
                <select
                  className="field"
                  autoFocus={i === 0}
                  value={values[index] ?? ""}
                  onChange={(e) => {
                    setLocalError("");
                    setValues((prev) => ({ ...prev, [index]: e.target.value }));
                  }}
                >
                  {!step.options.includes(values[index] ?? "") && (
                    <option value={values[index] ?? ""}>{values[index] || tr("Wybierz opcję…")}</option>
                  )}
                  {step.options.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  className="field"
                  autoFocus={i === 0}
                  value={values[index] ?? ""}
                  onChange={(e) => {
                    setLocalError("");
                    setValues((prev) => ({ ...prev, [index]: e.target.value }));
                  }}
                  placeholder={tr("Wpisz wartość dla kroku {n}").replace("{n}", String(index + 1))}
                />
              )}
            </label>
          );
        })}

        {hints && <p className="muted">{hints}</p>}

        {(localError || error) && (
          <p className="field-err" role="alert">
            <IconLost size={14} />
            {localError || error}
          </p>
        )}

        <div className="dlg-foot">
          <button type="button" className="btn-quiet" disabled={busy} onClick={onClose}>
            {tr("Anuluj")}
          </button>
          <button type="submit" className="btn-primary" disabled={busy} data-busy={busy}>
            <IconPlay />
            {tr("Uruchom")}
          </button>
        </div>
      </form>
    </div>
  );
}

export function DeleteReplayDialog({
  replay,
  busy,
  error,
  tr,
  onConfirm,
  onClose,
}: {
  replay: Replay;
  busy: boolean;
  error: string;
  tr: Tr;
  onConfirm: () => void;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  return (
    <div className="scrim" onClick={() => !busy && onClose()}>
      <div
        className="dialog"
        data-small="true"
        data-tone="bad"
        role="dialog"
        aria-modal="true"
        aria-label={tr("Usunąć powtórkę?")}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="dlg-head">
          <span className="dlg-sign" aria-hidden="true">
            <IconTrash size={18} />
          </span>
          <div className="dlg-head-copy">
            <h2 className="dlg-title">{tr("Usunąć powtórkę?")}</h2>
            <p className="dlg-sub">{replay.name}</p>
          </div>
        </div>

        <ul className="dlg-will">
          <li>
            {tr("Nagrane kroki")}
            <b>{replay.steps.length}</b>
          </li>
          {replay.keys && (
            <li>
              {tr("Skrót")}
              <b>{replay.keys}</b>
            </li>
          )}
          {replay.voice && (
            <li>
              {tr("Komenda głosowa")}
              <b>1</b>
            </li>
          )}
        </ul>

        {error && (
          <p className="field-err" role="alert">
            <IconLost size={14} />
            {error}
          </p>
        )}

        <div className="dlg-foot">
          <button type="button" className="btn-quiet" autoFocus disabled={busy} onClick={onClose}>
            {tr("Anuluj")}
          </button>
          <button type="button" className="btn-danger-solid" disabled={busy} data-busy={busy} onClick={onConfirm}>
            {tr("Usuń")}
          </button>
        </div>
      </div>
    </div>
  );
}
