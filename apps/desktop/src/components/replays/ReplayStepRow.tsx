// Single step row on the vertical thread line, with inline editor and Stage 4 target replacement.
import { useEffect, useState } from "react";
import {
  isStepRisky,
  isTypableText,
  replaceStepTargetName,
  stepCropLabel,
  stepPrimaryName,
  stepSubtitle,
  stepTargetSummary,
  stepTitle,
  type BrowserControlHint,
  type ReplayStep,
  type Tr,
} from "@/lib/replay";
import { IconAsk, IconDone, IconDown, IconEdit, IconGlobe, IconLock, IconLost, IconPoint, IconShield, IconTrash, IconUp } from "./ReplayIcons";

export function ReplayStepRow({
  step,
  index,
  total,
  open,
  repickOpen,
  failed,
  active,
  disabled,
  tr,
  onToggleOpen,
  onToggleRepick,
  onUpdate,
  onMoveUp,
  onMoveDown,
  onDelete,
  loadBrowserControls,
}: {
  step: ReplayStep;
  index: number;
  total: number;
  open: boolean;
  repickOpen: boolean;
  failed: boolean;
  active: boolean;
  disabled: boolean;
  tr: Tr;
  onToggleOpen: () => void;
  onToggleRepick: (next: boolean) => void;
  onUpdate: (next: ReplayStep) => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onDelete: () => void;
  loadBrowserControls?: (site?: string) => Promise<BrowserControlHint[]>;
}) {
  const risky = isStepRisky(step);
  const canHaveTarget = step.do === "press" || step.do === "type" || step.do === "select" || step.do === "yourself";
  const canRepick = step.do === "press" || step.do === "type" || step.do === "select";
  const isWebTarget = canRepick && Boolean(step.target.web);
  const currentName = stepPrimaryName(step, tr);

  const [labelDraft, setLabelDraft] = useState(step.label ?? "");
  const [textDraft, setTextDraft] = useState(
    step.do === "type" ? step.text : step.do === "select" ? step.value : "",
  );
  const [verifyDraft, setVerifyDraft] = useState(
    step.do === "verify"
      ? step.expect.kind === "text"
        ? step.expect.text
        : step.expect.kind === "urlPath"
          ? step.expect.path
          : step.expect.ext ?? ""
      : "",
  );
  const [textErr, setTextErr] = useState("");
  const [repickName, setRepickName] = useState("");
  const [repickConfirm, setRepickConfirm] = useState<string | null>(null);
  const [liveControls, setLiveControls] = useState<BrowserControlHint[]>([]);

  useEffect(() => {
    if (!repickOpen || !isWebTarget || !loadBrowserControls) {
      setLiveControls([]);
      return;
    }
    const site = step.do === "press" || step.do === "type" || step.do === "select"
      ? (step.target.site && typeof step.target.site === "object" && "at" in step.target.site ? step.target.site.at : undefined)
      : undefined;
    let alive = true;
    void loadBrowserControls(site)
      .then((list) => {
        if (alive) setLiveControls(list.filter((c) => !c.disabled).slice(0, 12));
      })
      .catch(() => {
        if (alive) setLiveControls([]);
      });
    return () => {
      alive = false;
    };
  }, [repickOpen, isWebTarget, loadBrowserControls, step]);

  const commitLabel = (value: string) => {
    setLabelDraft(value);
    const trimmed = value.trim();
    if (!trimmed) {
      const { label: _dropped, ...rest } = step;
      onUpdate(rest);
    } else {
      onUpdate({ ...step, label: trimmed });
    }
  };

  const commitText = (value: string) => {
    setTextDraft(value);
    if (step.do !== "type" && step.do !== "select") return;
    if (!isTypableText(value)) {
      setTextErr(tr("Tekst nie może zawierać znaków nowej linii ani przekraczać 2000 znaków."));
      return;
    }
    setTextErr("");
    if (step.do === "type") onUpdate({ ...step, text: value });
    else onUpdate({ ...step, value });
  };

  const commitVerify = (value: string) => {
    setVerifyDraft(value);
    if (step.do !== "verify") return;
    const trimmed = value.trim();
    if (!trimmed && step.expect.kind !== "download") return;
    if (step.expect.kind === "text") onUpdate({ ...step, expect: { kind: "text", text: trimmed } });
    else if (step.expect.kind === "urlPath") onUpdate({ ...step, expect: { kind: "urlPath", path: trimmed } });
    else onUpdate({ ...step, expect: { kind: "download", ext: trimmed } });
  };

  const toggleAsk = () => {
    if (step.do !== "type" && step.do !== "select") return;
    const { label: _dropped, ...rest } = step;
    setLabelDraft("");
    onUpdate({ ...rest, ask: !step.ask });
  };

  const toggleReuseTab = () => {
    if (step.do !== "navigate") return;
    onUpdate({ ...step, reuseTab: !step.reuseTab });
  };

  const toggleReplace = () => {
    if (step.do !== "type") return;
    onUpdate({ ...step, replace: !step.replace });
  };

  const proposeNewTarget = () => {
    const trimmed = repickName.trim();
    if (!trimmed) return;
    setRepickConfirm(trimmed);
  };

  const confirmNewTarget = () => {
    if (!repickConfirm) return;
    onUpdate(replaceStepTargetName(step, repickConfirm));
    setLabelDraft("");
    setRepickName("");
    setRepickConfirm(null);
    onToggleRepick(false);
  };

  return (
    <li
      className="pw-step"
      data-row={index}
      data-bad={failed ? "true" : undefined}
      data-active={active ? "true" : undefined}
      data-open={open ? "true" : undefined}
    >
      <div className="pw-line">
        <span className="pw-num">{index + 1}</span>
        <span className="pw-crop" data-k={step.do} aria-hidden="true">
          {step.do === "open" ? (
            <i>{stepCropLabel(step)}</i>
          ) : step.do === "navigate" ? (
            <IconGlobe size={14} />
          ) : step.do === "verify" ? (
            <IconDone size={14} strokeWidth={2.2} />
          ) : step.do === "yourself" ? (
            <IconLock size={14} />
          ) : (
            <b>{stepCropLabel(step)}</b>
          )}
        </span>

        <div className="pw-two">
          <b>{stepTitle(step, tr)}</b>
          <span className="pw-sub">
            <span>
              {failed ? (
                <span className="t-rose">{tr("Tu stanęła: nie było takiego celu")}</span>
              ) : (
                stepSubtitle(step, tr)
              )}
            </span>
            {(step.do === "type" || step.do === "select") && step.ask && (
              <span className="badge">
                <IconAsk size={12} strokeWidth={2} />
                {tr("Zapytaj przed startem")}
              </span>
            )}
            {step.do === "verify" && (
              <span className="badge badge--emerald">
                <IconDone size={12} strokeWidth={2.2} />
                {tr("Weryfikacja efektu")}
              </span>
            )}
            {risky && (
              <span className="badge">
                <IconShield size={12} strokeWidth={2} />
                {tr("Zawsze pyta o zgodę")}
              </span>
            )}
            {step.do === "yourself" && (
              <span className="badge">
                <IconLock size={12} strokeWidth={2} />
                {tr("Twój krok")}
              </span>
            )}
          </span>
        </div>

        <div className="pw-tools">
          <button
            type="button"
            className="icon-btn"
            disabled={disabled || index === 0}
            aria-label={tr("Przesuń krok wyżej: {n}").replace("{n}", String(index + 1))}
            title={tr("Przesuń wyżej")}
            onClick={onMoveUp}
          >
            <IconUp />
          </button>
          <button
            type="button"
            className="icon-btn"
            disabled={disabled || index === total - 1}
            aria-label={tr("Przesuń krok niżej: {n}").replace("{n}", String(index + 1))}
            title={tr("Przesuń niżej")}
            onClick={onMoveDown}
          >
            <IconDown />
          </button>
          <button
            type="button"
            className="icon-btn"
            disabled={disabled}
            aria-label={tr("Zmień krok: {n}").replace("{n}", String(index + 1))}
            title={tr("Zmień krok")}
            aria-expanded={open}
            onClick={() => {
              setLabelDraft(step.label ?? "");
              setTextDraft(step.do === "type" ? step.text : step.do === "select" ? step.value : "");
              setVerifyDraft(
                step.do === "verify"
                  ? step.expect.kind === "text"
                    ? step.expect.text
                    : step.expect.kind === "urlPath"
                      ? step.expect.path
                      : step.expect.ext ?? ""
                  : "",
              );
              setTextErr("");
              onToggleOpen();
            }}
          >
            <IconEdit />
          </button>
          <button
            type="button"
            className="icon-btn"
            disabled={disabled}
            aria-label={tr("Usuń krok: {n}").replace("{n}", String(index + 1))}
            title={tr("Usuń krok")}
            onClick={onDelete}
          >
            <IconTrash />
          </button>
        </div>
      </div>

      {open && (
        <div className="pw-edit">
          <label>
            <span className="pw-lab">{tr("Opis kroku")}</span>
            <input
              className="field"
              value={labelDraft}
              placeholder={stepTitle({ ...step, label: undefined }, tr)}
              onChange={(e) => commitLabel(e.target.value)}
            />
          </label>

          {step.do === "navigate" && (
            <label className="check pw-target">
              <input type="checkbox" checked={Boolean(step.reuseTab)} onChange={toggleReuseTab} />
              {tr("Użyj już otwartej karty tej samej strony")}
            </label>
          )}

          {(step.do === "type" || step.do === "select") && (
            <>
              <label>
                <span className="pw-lab">{step.ask ? tr("Podpowiedź") : tr("Tekst")}</span>
                <input
                  className="field"
                  value={textDraft}
                  aria-invalid={textErr ? "true" : undefined}
                  onChange={(e) => commitText(e.target.value)}
                />
              </label>

              {textErr && (
                <p className="field-err" role="alert">
                  <IconLost size={14} />
                  {textErr}
                </p>
              )}

              <div className="pw-switch">
                <button
                  type="button"
                  className="switch"
                  role="switch"
                  aria-checked={Boolean(step.ask)}
                  aria-labelledby={`pw-ask-${index}`}
                  onClick={toggleAsk}
                />
                <div id={`pw-ask-${index}`}>
                  <b>{tr("Zapytaj przed startem")}</b>
                  <span>{tr("Desk pokaże pole z ostatnią wartością, zanim zacznie.")}</span>
                </div>
              </div>

              {step.do === "type" && (
                <label className="check pw-target">
                  <input type="checkbox" checked={Boolean(step.replace)} onChange={toggleReplace} />
                  {tr("Zastąp tekst, który już stoi w polu")}
                </label>
              )}
            </>
          )}

          {step.do === "verify" && (
            <label className="pw-target">
              <span className="pw-lab">
                {step.expect.kind === "text"
                  ? tr("Oczekiwany tekst potwierdzenia na stronie")
                  : step.expect.kind === "urlPath"
                    ? tr("Oczekiwana ścieżka adresu po zapisie")
                    : tr("Oczekiwane rozszerzenie pobranego pliku")}
              </span>
              <input
                className="field"
                value={verifyDraft}
                onChange={(e) => commitVerify(e.target.value)}
              />
            </label>
          )}

          {canHaveTarget && (
            <div className="pw-target">
              <span className="pw-lab">{tr("Czego Desk szuka")}</span>
              <p>{stepTargetSummary(step, tr)}</p>
            </div>
          )}

          {risky && (
            <p className="pw-note">
              <IconShield size={14} />
              <span>{tr("Desk zapyta Cię o zgodę przy każdej powtórce. Tego nie da się wyłączyć.")}</span>
            </p>
          )}

          {canRepick && repickOpen && (
            <div className="pw-repick" role="region" aria-label={isWebTarget ? tr("Wskaż na stronie") : tr("Pokaż nowy przycisk")}>
              <span className="pw-lab">
                {isWebTarget
                  ? tr("Wybierz element z otwartej strony albo wpisz jego nową nazwę")
                  : tr("Nowa nazwa przycisku lub pola w programie")}
              </span>
              {!repickConfirm && liveControls.length > 0 && (
                <div className="pw-repick-chips">
                  {liveControls.map((ctrl, idx) => (
                    <button
                      key={`${ctrl.name}-${idx}`}
                      type="button"
                      className="chip"
                      onClick={() => setRepickConfirm(ctrl.name)}
                    >
                      {ctrl.name}
                    </button>
                  ))}
                </div>
              )}
              {!repickConfirm ? (
                <div className="pw-repick-row">
                  <input
                    className="field"
                    autoFocus
                    value={repickName}
                    placeholder={tr("np. Pobierz CSV")}
                    aria-label={tr("Nowa nazwa celu")}
                    onChange={(e) => setRepickName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        proposeNewTarget();
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="btn-ghost"
                    disabled={!repickName.trim()}
                    onClick={proposeNewTarget}
                  >
                    {tr("Sprawdź zmianę")}
                  </button>
                  <button
                    type="button"
                    className="btn-quiet"
                    onClick={() => {
                      setRepickName("");
                      onToggleRepick(false);
                    }}
                  >
                    {tr("Anuluj")}
                  </button>
                </div>
              ) : (
                <div className="pw-repick-row">
                  <span>
                    {tr("„{next}” zamiast „{prev}”?")
                      .replace("{next}", repickConfirm)
                      .replace("{prev}", currentName)}
                  </span>
                  <button type="button" className="btn-primary" onClick={confirmNewTarget}>
                    {tr("Zapamiętaj")}
                  </button>
                  <button type="button" className="btn-quiet" onClick={() => setRepickConfirm(null)}>
                    {tr("Wskaż inny")}
                  </button>
                </div>
              )}
            </div>
          )}

          <div className="pw-acts">
            <button
              type="button"
              className="btn-ghost"
              onClick={() => {
                onToggleRepick(false);
                onToggleOpen();
              }}
            >
              {tr("Gotowe")}
            </button>
            {canRepick && !repickOpen && (
              <button
                type="button"
                className="btn-quiet"
                onClick={() => {
                  setRepickName("");
                  setRepickConfirm(null);
                  onToggleRepick(true);
                }}
              >
                <IconPoint />
                {tr("Wskaż cel od nowa")}
              </button>
            )}
          </div>
        </div>
      )}
    </li>
  );
}
