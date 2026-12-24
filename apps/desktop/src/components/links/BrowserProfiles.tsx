import { KeyRound, Loader2, LogOut, UserRound } from "lucide-react";
import { canLogin, startLogin, useBrowserLogin } from "@/lib/browserLogin";
import { signOut, takeProfile, useBrowserProfiles, type BrowserProfile } from "@/lib/browserProfile";
import type { NativeTab } from "@/lib/nativeBrowser";
import { whenSaved } from "@/routes/artifacts/mockupList";
import { useTr } from "@/dc/useTr";
import { usePrefs, useT } from "@/state/prefs";
import { LoginButton } from "./LoginBar";
import "./links.css";

function Face({ name, at }: { name: string; at: number }) {
  return <span className="profile-face" data-tone={Math.max(at, 0) % 3} aria-hidden="true">{[...name.trim()][0]?.toLocaleUpperCase()}</span>;
}

/** Opens the choice of a profile in place of the page. Its circle says whose sign-ins the pages use. */
export function ProfileButton({ session, tab, open, onToggle, className }: { session: string; tab: NativeTab | null; open: boolean; onToggle: () => void; className: string }) {
  const t = useT();
  const { data } = useBrowserProfiles(session);
  if (data && !data.supported) return <LoginButton tab={tab} className={className} />;
  const used = data?.used;
  const label = used ? `${t("link.profile")}: ${used.name}` : t("link.profile");
  return (
    <button type="button" className={`${className} profile-button`} title={label} aria-label={label} aria-expanded={open} onClick={onToggle}>
      {used ? <Face name={used.name} at={data.profiles.findIndex((p) => p.sourceId === used.sourceId)} /> : <UserRound size={15} />}
    </button>
  );
}

function Rows({ session, onUsed }: { session: string; onUsed?: () => void }) {
  const t = useT();
  const tr = useTr();
  const { lang } = usePrefs();
  const { data, busy, error } = useBrowserProfiles(session);
  const used = data?.used;
  const row = (p: BrowserProfile, at: number) => {
    const mine = used?.sourceId === p.sourceId;
    const action = t(mine ? "link.profileRefresh" : "link.profileUse");
    return (
      <div key={p.sourceId} className="profile-row" data-used={mine || undefined}>
        <Face name={p.name} at={at} />
        <div>
          <strong>{p.name}</strong>
          <small>{mine ? t("link.profileUsed", { when: whenSaved(used.at, lang, tr) }) : `${p.email ?? t("link.profileNoAccount")} · ${p.browserName}`}</small>
        </div>
        <button type="button" className={mine ? "profile-again" : "profile-use"} aria-label={`${action}: ${p.name}`} disabled={!!busy}
          onClick={() => void takeProfile(session, p.sourceId).then((done) => done && onUsed?.())}>
          {busy === p.sourceId ? <Loader2 size={14} className="session-browser-spin" /> : action}
        </button>
      </div>
    );
  };
  return (
    <>
      <div className="profile-rows">{data?.profiles.map(row)}</div>
      {error && <p className="profile-note" role="alert">{error}</p>}
    </>
  );
}

/** The profiles on the start page. */
export function ProfileStart({ session }: { session: string }) {
  const t = useT();
  return (
    <>
      <div className="profile-head"><h3>{t("link.profileStart")}</h3><p>{t("link.profileStartHint")}</p></div>
      <Rows session={session} />
    </>
  );
}

/** Stands in place of the page. */
export function ProfilePanel({ session, tab, onClose }: { session: string; tab: NativeTab | null; onClose: () => void }) {
  const t = useT();
  const login = useBrowserLogin();
  const { busy } = useBrowserProfiles(session);
  return (
    <div className="profile-panel">
      <section className="profile-card" aria-label={t("link.profile")}>
        <div className="profile-head"><h3>{t("link.profile")}</h3><p>{t("link.profileHint")}</p></div>
        <Rows session={session} onUsed={onClose} />
        <hr />
        <div>
          <button type="button" className="profile-action" disabled={!tab || !canLogin(tab.url) || (!!login && login.step !== "failed")}
            onClick={() => { if (tab) void startLogin(tab.id); onClose(); }}><KeyRound size={15} />{t("link.profileWindow")}</button>
          <button type="button" className="profile-action" disabled={!!busy} onClick={() => void signOut(session).then((done) => done && onClose())}>
            {busy === "out" ? <Loader2 size={15} className="session-browser-spin" /> : <LogOut size={15} />}{t("link.profileSignOut")}</button>
        </div>
        <p className="profile-note">{t("link.profileGoogle")}</p>
      </section>
    </div>
  );
}
