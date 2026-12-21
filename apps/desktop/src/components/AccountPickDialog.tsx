import type { AccountAsk } from "@/state/deskContext";
import { useT } from "@/state/prefs";
import { Dialog } from "./ui/dialog";

/** Which Claude account a new session uses (two or more accounts). The current one is first and focused: ↵ keeps it. */
export function AccountPickDialog({ ask }: { ask: AccountAsk }) {
  const t = useT();
  const ordered = [...ask.accounts.filter((a) => a.id === ask.current), ...ask.accounts.filter((a) => a.id !== ask.current)];
  const cancel = () => ask.answer(null);
  return <Dialog onClose={cancel} label={t("account.pickTitle", { project: ask.project })}>
    <div className="between"><h2 className="subheading">{t("account.pickTitle", { project: ask.project })}</h2><button className="icon-btn" type="button" onClick={cancel} aria-label={t("common.cancel")}>✕</button></div>
    <p className="muted">{t("account.pickHint")}</p>
    <div className="stack" role="group" aria-label={t("account.pickTitle", { project: ask.project })}>
      {ordered.map((a, i) => <button key={a.id} type="button" autoFocus={i === 0} className="btn-ghost row" onClick={() => ask.answer(a.id)}>
        <span className="grow">{a.name}</span>{a.id === ask.current && <span className="muted">{t("account.current")}</span>}
      </button>)}
    </div>
    <div className="row" style={{ justifyContent: "flex-end" }}>
      <button type="button" className="btn-ghost" onClick={cancel}>{t("common.cancel")}</button>
    </div>
  </Dialog>;
}
