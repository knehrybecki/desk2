import { KeyRound, Loader2, X } from "lucide-react";
import { canLogin, endLogin, loginRefused, startLogin, useBrowserLogin } from "@/lib/browserLogin";
import { isTauriRuntime } from "@/lib/api";
import type { NativeTab } from "@/lib/nativeBrowser";
import { useT } from "@/state/prefs";
import "./links.css";

/** "Sign in with Chrome or Brave" for the page of `tab`. */
export function LoginButton({ tab, className }: { tab: NativeTab | null; className: string }) {
  const t = useT();
  const login = useBrowserLogin();
  return (
    <button type="button" className={className} title={t("link.login")} aria-label={t("link.login")}
      disabled={!isTauriRuntime() || !tab || !canLogin(tab.url) || (!!login && login.step !== "failed")} onClick={() => tab && void startLogin(tab.id)}><KeyRound size={14} /></button>
  );
}

/** The strip above a page while the person signs in elsewhere, or when Google refuses this browser. */
export function LoginBar({ tabs, active }: { tabs: NativeTab[]; active: NativeTab | null }) {
  const t = useT();
  const login = useBrowserLogin();
  if (login && tabs.some((tab) => tab.id === login.tab)) {
    return (
      <div className="login-bar" role={login.step === "failed" ? "alert" : "status"}>
        {login.step === "saving" ? <Loader2 size={14} className="session-browser-spin" /> : <KeyRound size={14} />}
        <span>{login.step === "failed" ? login.error : t(login.step === "saving" ? "link.loginSaving" : "link.loginOpen")}</span>
        {login.step === "open" && <button type="button" className="btn-primary btn-sm" onClick={() => endLogin(true)}>{t("link.loginDone")}</button>}
        {login.step === "failed" && <button type="button" className="btn-primary btn-sm" onClick={() => void startLogin(login.tab)}>{t("link.retry")}</button>}
        {login.step !== "saving" && <button type="button" className="icon-btn" title={t("link.loginCancel")} aria-label={t("link.loginCancel")} onClick={() => endLogin(false)}><X size={14} /></button>}
      </div>
    );
  }
  if (login || !active || !loginRefused(active.url)) return null;
  return (
    <div className="login-bar" role="status">
      <KeyRound size={14} />
      <span>{t("link.loginRefused")}</span>
      <button type="button" className="btn-primary btn-sm" onClick={() => void startLogin(active.id)}>{t("link.login")}</button>
    </div>
  );
}
