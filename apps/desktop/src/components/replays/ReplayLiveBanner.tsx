// Active recording and playback cards rendered inside the "Powtórki" tab.
// Follows docs/UI.md: Latarnia consent card with 700 ms settle delay (never "Zawsze"), honest stop states.
import { useEffect, useState } from "react";
import {
  formatStepCount,
  REPLAY_CONSENT_WAIT_MS,
  riskActionCopy,
  stepPrimaryName,
  stepTitle,
  stopWhyCopy,
  type PlayStatus,
  type RecordState,
  type Replay,
  type Tr,
} from "@/lib/replay";
import { IconDone, IconGlobe, IconLock, IconLost, IconPlay, IconPoint, IconSend, IconShield, IconStop } from "./ReplayIcons";

export function RecordingLiveCard({
  state,
  busy,
  tr,
  onFinish,
  onCancel,
}: {
  state: RecordState;
  busy: boolean;
  tr: Tr;
  onFinish: () => void;
  onCancel: () => void;
}) {
  return (
    <section className="pw-live" data-tone="work" aria-label={tr("Nagrywanie kroków")}>
      <div className="pw-live-head">
        <div className="pw-live-who">
          <span className="dot dot--emerald is-work" aria-hidden="true" />
          <span>{tr("Nagrywam")}</span>
          <span className="badge num">{formatStepCount(state.stepCount, tr)}</span>
        </div>
        <div className="pw-acts">
          <button type="button" className="btn-quiet" disabled={busy} onClick={onCancel}>
            {tr("Anuluj")}
          </button>
          <button type="button" className="btn-primary" disabled={busy} data-busy={busy} onClick={onFinish}>
            <IconDone />
            {tr("Zakończ i zapisz")}
          </button>
        </div>
      </div>

      <p className="pw-live-note">
        {state.lastNotice ||
          tr("Zrób to raz w swoim programie. Hasła, pola chronione, menedżery haseł i terminale są pomijane. Dwa razy Esc kończy nagrywanie.")}
      </p>

      {state.steps.length > 0 && (
        <ol className="pw-live-steps" aria-label={tr("Przechwycone kroki")}>
          {state.steps.map((item) => (
            <li key={item.index}>
              <span className="badge num">{item.index + 1}</span>
              <span>
                {item.step
                  ? stepTitle(item.step, tr)
                  : item.note || tr("Nie udało się rozpoznać celu — wskaż go po nagraniu")}
              </span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

export function PlaybackLiveCard({
  status,
  replay,
  busy,
  tr,
  onAgree,
  onDidIt,
  onStop,
  onRetry,
  onRepick,
  onAskAgent,
  onOpenBrowserTab,
  onDismiss,
}: {
  status: PlayStatus;
  replay: Replay | undefined;
  busy: boolean;
  tr: Tr;
  onAgree: () => void;
  onDidIt: () => void;
  onStop: () => void;
  onRetry: () => void;
  onRepick: (stepIndex: number) => void;
  onAskAgent: (stepIndex: number) => void;
  onOpenBrowserTab?: () => void;
  onDismiss: () => void;
}) {
  const { turn } = status;
  const currentStep = replay?.steps[status.at];
  const stepNum = Math.min(status.at + 1, Math.max(1, status.total));

  // Safety brake buttons unlock only after 700 ms (matches Rust `CONSENT_WAIT` and docs/UI.md).
  const [settled, setSettled] = useState(turn.turn !== "ask");
  useEffect(() => {
    if (turn.turn !== "ask") {
      setSettled(true);
      return;
    }
    setSettled(false);
    const id = setTimeout(() => setSettled(true), REPLAY_CONSENT_WAIT_MS);
    return () => clearTimeout(id);
  }, [turn.turn, status.at, status.id]);

  if (turn.turn === "ask") {
    const copy = riskActionCopy(turn.kind, turn.label, tr);
    return (
      <section className="kw-card kw-consent" data-brake="" data-new="true" aria-label={copy.title}>
        <div className="kw-lamp" aria-hidden="true">
          <i />
          <i />
          <i />
        </div>
        <header className="kw-ask">
          <span className="kw-medal" aria-hidden="true">
            <IconSend size={20} />
          </span>
          <div className="kw-two">
            <b>{copy.title}</b>
            <span className="kw-soft kw-where">
              {tr("Powtórka · krok {at} z {total}")
                .replace("{at}", String(stepNum))
                .replace("{total}", String(status.total))}
            </span>
          </div>
          <span className="kw-brake">
            <IconShield size={13} />
            {tr("Hamulec")}
          </span>
        </header>
        <div className="kw-what">
          <h4>{tr("Co się stanie")}</h4>
          <ul>
            <li>
              <IconShield size={15} />
              <span>{copy.summary}</span>
              {turn.window && <span className="kw-code">{turn.window}</span>}
            </li>
          </ul>
          <pre tabIndex={0} aria-label={tr("Czego dotyczy prośba")}>
            {[
              turn.window ? tr("Okno: {win}").replace("{win}", turn.window) : "",
              tr("Przycisk: {name}").replace("{name}", turn.label || tr("bez nazwy")),
            ]
              .filter(Boolean)
              .join("\n")}
          </pre>
          <p className="kw-soft">{tr("Zgoda jest na ten jeden raz.")}</p>
        </div>
        <footer className="kw-answers">
          <button
            type="button"
            className="btn-primary"
            disabled={!settled || busy}
            data-busy={busy}
            onClick={onAgree}
          >
            {tr("Zezwól")}
          </button>
          <button type="button" className="btn-ghost" disabled={!settled || busy} onClick={onStop}>
            {tr("Odrzuć")}
          </button>
        </footer>
      </section>
    );
  }

  if (turn.turn === "yourself") {
    const fieldName = currentStep ? stepPrimaryName(currentStep, tr) : tr("hasło");
    return (
      <section className="pw-live" data-tone="ask" aria-label={tr("Twoja kolej")}>
        <div className="pw-live-head">
          <div className="pw-live-who">
            <span className="dot dot--amber is-ask" aria-hidden="true" />
            <IconLock size={15} />
            <span>{tr("Twoja kolej: {name}").replace("{name}", fieldName)}</span>
            <span className="badge num">
              {tr("{at} z {total}").replace("{at}", String(stepNum)).replace("{total}", String(status.total))}
            </span>
          </div>
          <div className="pw-acts">
            <button type="button" className="btn-primary" disabled={busy} data-busy={busy} onClick={onDidIt}>
              {tr("Kontynuuj")}
            </button>
            <button type="button" className="btn-ghost" disabled={busy} onClick={onStop}>
              {tr("Zatrzymaj")}
            </button>
          </div>
        </div>
        <p className="pw-live-note">
          {tr("Desk nie widzi, co wpisujesz. Gdy skończysz, kliknij „Kontynuuj”.")}
        </p>
      </section>
    );
  }

  if (turn.turn === "stop") {
    const info = stopWhyCopy(turn, currentStep, tr);
    const isBrowser = replay?.engine === "browser";
    return (
      <section className="pw-live" data-tone="bad" role="alert" aria-label={info.title}>
        <div className="pw-live-head">
          <div className="pw-live-who">
            <span className="dot dot--rose is-bad" aria-hidden="true" />
            <span>
              {tr("Zatrzymano na kroku {n}").replace("{n}", String(stepNum))} · {info.title}
            </span>
          </div>
          <div className="pw-acts">
            {info.canRepick && (
              <button type="button" className="btn-primary" onClick={() => onRepick(status.at)}>
                <IconPoint />
                {isBrowser ? tr("Wskaż na stronie") : tr("Pokaż nowy przycisk")}
              </button>
            )}
            {info.canRepick && (
              <button type="button" className="btn-ghost" onClick={() => onAskAgent(status.at)}>
                {isBrowser ? tr("Zapytaj agenta") : tr("Poproś agenta")}
              </button>
            )}
            {info.canOpenTab && onOpenBrowserTab && (
              <button type="button" className="btn-primary" disabled={busy} onClick={onOpenBrowserTab}>
                <IconGlobe size={14} />
                {tr("Otwórz kartę przeglądarki")}
              </button>
            )}
            {!info.canRepick && !info.canOpenTab && (
              <button type="button" className="btn-primary" disabled={busy} onClick={onRetry}>
                <IconPlay />
                {tr("Kontynuuj")}
              </button>
            )}
            <button type="button" className="btn-quiet" onClick={onDismiss}>
              {tr("Zamknij")}
            </button>
          </div>
        </div>
        <p className="pw-live-note">{info.detail}</p>
      </section>
    );
  }

  if (turn.turn === "done") {
    return (
      <section className="pw-live" data-tone="work" role="status" aria-label={tr("Gotowe")}>
        <div className="pw-live-head">
          <div className="pw-live-who">
            <IconDone size={16} strokeWidth={2.2} />
            <span>{tr("Gotowe")}</span>
            <span className="badge num">{formatStepCount(status.total, tr)}</span>
          </div>
          <button type="button" className="btn-quiet" onClick={onDismiss}>
            {tr("Zamknij")}
          </button>
        </div>
        <p className="pw-live-note">{tr("Powtórka zakończyła się bez udziału agenta.")}</p>
      </section>
    );
  }

  // turn === "next" (running)
  const ratio = status.total > 0 ? Math.min(1, status.at / status.total) : 0;
  return (
    <section className="pw-live" data-tone="work" aria-label={tr("Powtarzam")}>
      <div className="pw-live-head">
        <div className="pw-live-who">
          <span className="dot dot--emerald is-work" aria-hidden="true" />
          <span>{tr("Powtarzam")}</span>
          <span className="badge num">
            {tr("{at} z {total}").replace("{at}", String(stepNum)).replace("{total}", String(status.total))}
          </span>
        </div>
        <button type="button" className="btn-ghost" disabled={busy} onClick={onStop}>
          <IconStop />
          {tr("Zatrzymaj")} <kbd className="kbd">Esc Esc</kbd>
        </button>
      </div>
      <p className="pw-live-note">
        {currentStep ? stepTitle(currentStep, tr) : tr("Kończę…")}
      </p>
      <div className="pw-live-progress" aria-hidden="true">
        <i style={{ transform: `scaleX(${ratio})` }} />
      </div>
    </section>
  );
}
