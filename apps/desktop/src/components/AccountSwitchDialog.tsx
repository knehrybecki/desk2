import { useState } from "react";
import type { Account, SessionInfo } from "@desk2/protocol";
import { useT } from "@/state/prefs";
import { Dialog, DialogFoot } from "./ui/dialog";
import { ButtonSpinner } from "./ui/button";

export function AccountSwitchDialog({ session, accounts, title, onSwitch, onClose }: {
  session: SessionInfo; accounts: Account[]; title: string;
  onSwitch: (session: SessionInfo, account: string) => Promise<unknown>;
  onClose: () => void;
}) {
  const t = useT();
  const [target, setTarget] = useState<Account | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const choices = accounts.filter((a) => a.agent === "claude");
  const current = choices.find((a) => a.id === (session.account || "claude-default"));
  const close = () => { if (!busy) onClose(); };
  const submit = async () => {
    if (!target || busy) return;
    setBusy(true);
    setError("");
    try { await onSwitch(session, target.id); }
    catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  };
  return <Dialog onClose={close} label={t("account.switchTitle")}>
    <div className="between"><h2 className="subheading">{t("account.switchTitle")}</h2><button className="icon-btn" type="button" disabled={busy} onClick={close} aria-label={t("common.cancel")}>✕</button></div>
    <div className="stack">
      {target ? <p>{t("account.switchConfirm", { tile: title, to: target.name, from: current?.name ?? session.account ?? "Claude" })}</p>
        : <div className="stack" role="group" aria-label={t("account.switchTitle")}>
          {choices.length === 0 && <p role="status">{t("account.notLoaded")}</p>}
          {choices.map((a) => <button key={a.id} type="button" autoFocus={a.id === choices.find((choice) => choice.id !== current?.id)?.id} className="btn-ghost row" disabled={a.id === current?.id} onClick={() => setTarget(a)}>
            <span className="grow">{a.name}</span>{a.id === current?.id && <span className="muted">{t("account.current")}</span>}
          </button>)}
        </div>}
      {error && <p role="alert" style={{ color: "var(--rose)" }}>{error}</p>}
    </div>
    <DialogFoot>
      <button type="button" className="btn-quiet" disabled={busy} onClick={close}>{t("common.cancel")}</button>
      {target && (
        <button type="button" className="btn-primary" autoFocus disabled={busy} data-busy={busy ? "true" : undefined} onClick={() => void submit()}>
          {busy && <ButtonSpinner />}
          {t(busy ? "account.switching" : "account.switchAction")}
        </button>
      )}
    </DialogFoot>
  </Dialog>;
}
