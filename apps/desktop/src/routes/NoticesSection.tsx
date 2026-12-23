import { useQuery, useQueryClient } from "@tanstack/react-query";
import { invoke } from "@tauri-apps/api/core";
import type { Layout, NoticeKind } from "@desk2/protocol";
import { api, isTauriRuntime } from "@/lib/api";
import { isMac } from "@/lib/platform";
import { isOn, KIND_IDS, KINDS, longText, noticeSettings, withKind, withMute, type NoticePlace } from "@/lib/notices";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/components/ui/toast";
import { useTr } from "@/dc/useTr";
import { useDesk } from "@/state/deskContext";
import { useNotices } from "@/state/notices";
import { storedSessionKey } from "@/state/sessionParity";
import { remoteNative, type PushEvent } from "./remoteNativeApi";
import "@/components/notices/notices.css";

/** The switches of „Zdalnie i telefon” from before there were eight kinds: off there is off here too. */
const CATEGORY: Record<NoticeKind, PushEvent> = {
  approval: "approval", question: "approval", mockup: "approval", failed: "finished",
  finished: "finished", summary: "finished", short: "finished", botReply: "botReply",
};
const LONG = [0, 60, 120, 300, 600];
const PLACES: NoticePlace[] = ["desk", "mac", "phone"];

export function NoticesSection() {
  const tr = useTr();
  const toast = useToast();
  const qc = useQueryClient();
  const { layout, updateLayout, sessions, hiddenSessions } = useDesk();
  const { view } = useNotices();
  const push = useQuery({ queryKey: ["remote-push"], queryFn: remoteNative.push, enabled: isTauriRuntime(), retry: false });
  const bots = useQuery({ queryKey: ["automations"], queryFn: api.automationsList, retry: false });
  if (!layout) return null;

  const now = noticeSettings(layout);
  const failed = (e: unknown) => toast(String(e));
  const save = (patch: Partial<Layout> | ((l: Layout) => Partial<Layout>)) => void updateLayout(patch).catch(failed);
  const set = (patch: Partial<typeof now>) => save((l) => ({ notices: { ...noticeSettings(l), ...patch } }));
  const place: Record<NoticePlace, string> = { desk: "Desk", mac: isMac() || !isTauriRuntime() ? "Mac" : tr("Komputer"), phone: tr("Telefon") };

  const events = push.data?.preferences.events;
  const closed = (kind: NoticeKind) => !!events && !events.includes(CATEGORY[kind]);
  const on = (where: NoticePlace, kind: NoticeKind) => isOn(layout, where, kind) && !(where === "phone" && closed(kind));
  const toggle = async (where: NoticePlace, kind: NoticeKind, next: boolean) => {
    if (where !== "phone" || !next || !closed(kind) || !push.data) return save((l) => withKind(l, where, kind, next));
    // Its old common switch is off. It opens for this kind alone, so the others that stood behind it stay off.
    const others = KIND_IDS.filter((k) => k !== kind && CATEGORY[k] === CATEGORY[kind]);
    await updateLayout((l) => withKind({ ...l, notices: others.reduce((n, k) => withKind({ ...l, notices: n }, "phone", k, false).notices!, noticeSettings(l)) }, "phone", kind, true));
    const { server, preferences } = push.data;
    await remoteNative.savePush({ server, token: null, preferences: { ...preferences, events: [...preferences.events, CATEGORY[kind]] } });
    await qc.invalidateQueries({ queryKey: ["remote-push"] });
  };

  const long = longText(now.longAfter, tr);
  const hintOf = (kind: NoticeKind) => {
    const { hint } = KINDS[kind];
    if (!hint) return "";
    if (kind === "finished" && !now.longAfter) return tr("Każda skończona praca");
    if (kind === "short" && !now.longAfter) return tr("Nie ma ich: wisi karta każdej skończonej pracy");
    return tr(hint).replace("{time}", long);
  };
  const group = (title: string, hint: string, waits: boolean) => (
    <section className="stack" style={{ gap: 8 }}>
      <div className="no-row no-head">
        <div><h2 className="section">{title}</h2><span className="opt-hint">{hint}</span></div>
        {PLACES.map((p) => <span key={p} aria-hidden="true">{place[p]}</span>)}
      </div>
      <div className="surface list opt-list">
        {KIND_IDS.filter((k) => KINDS[k].waits === waits).map((kind) => {
          const label = tr(KINDS[kind].option ?? KINDS[kind].name);
          const hint = hintOf(kind);
          return (
            <div className="no-row" key={kind}>
              <div>{label}{hint && <span className="opt-hint">{hint}</span>}</div>
              {PLACES.map((p) => <Switch key={p} label={`${label} · ${place[p]}`} checked={on(p, kind)} onChange={(v) => void toggle(p, kind, v).catch(failed)} />)}
            </div>
          );
        })}
      </div>
    </section>
  );

  const muted = layout.muted ?? [];
  const nameOf = (key: string) => {
    if (key.startsWith("bot:")) return bots.data?.find((b) => `bot:${b.id}` === key)?.name ?? tr("Bot");
    const s = [...sessions, ...hiddenSessions].find((x) => x.slug === key);
    return layout.titles[key] ?? (s && layout.titles[storedSessionKey(s)]) ?? (view.rows.find((r) => r.chat === key)?.name || s?.title || key.split(/[\\/]/).filter(Boolean).at(-1) || key);
  };

  return (
    <section className="opt-panel" aria-label={tr("Powiadomienia")}>
      <div className="page view-fade">
        <h1 className="hero-title">{tr("Powiadomienia")}</h1>
        {group(tr("Czeka na Ciebie"), tr("Wisi, aż odpowiesz albo otworzysz."), true)}
        {group(tr("Skończone"), tr("Wisi, aż otworzysz albo zamkniesz."), false)}

        <section className="stack" style={{ gap: 8 }}>
          <h2 className="section">{tr("Kiedy")}</h2>
          <div className="surface list opt-list">
            <div className="between">
              <div>{tr("Karta wisi po pracy dłuższej niż")}<span className="opt-hint">{tr("Karta po krótszej pracy znika sama po 8 sekundach.")}</span></div>
              <select aria-label={tr("Karta wisi po pracy dłuższej niż")} className="field no-time" value={now.longAfter} onChange={(e) => set({ longAfter: Number(e.target.value) })}>
                {[...new Set([...LONG, now.longAfter])].sort((a, b) => a - b).map((s) => <option key={s} value={s}>{s ? longText(s, tr) : tr("zawsze wisi")}</option>)}
              </select>
            </div>
            <div className="between">
              <div>{tr("Telefon dzwoni także, gdy pracujesz w Desku")}<span className="opt-hint">{tr("Milczy tylko rozmowa, którą masz na ekranie.")}</span></div>
              <Switch label={tr("Telefon dzwoni także, gdy pracujesz w Desku")} checked={now.phoneWhileHere} onChange={(v) => set({ phoneWhileHere: v })} />
            </div>
            <div className="between">
              <div>{tr("Wyciszone dalej proszą o zgodę i pytają")}<span className="opt-hint">{tr("Bez odpowiedzi agent stoi. O końcu pracy wyciszona sesja milczy zawsze.")}</span></div>
              <Switch label={tr("Wyciszone dalej proszą o zgodę i pytają")} checked={now.mutedAsks} onChange={(v) => set({ mutedAsks: v })} />
            </div>
          </div>
        </section>

        <section className="stack" style={{ gap: 8 }}>
          <div><h2 className="section">{tr("Wyciszone")}</h2><span className="opt-hint">{tr("Bez kart i powiadomień. Zostaje w skrzynce i na liście.")}</span></div>
          <div className="surface list opt-list">
            {muted.length ? muted.map((key) => (
              <div className="between" key={key}>
                <span className="cut">{nameOf(key)}</span>
                <button type="button" className="btn-ghost btn-sm" aria-label={`${tr("Włącz")}: ${nameOf(key)}`} onClick={() => save((l) => withMute(l, key, false))}>{tr("Włącz")}</button>
              </div>
            )) : <div className="between"><span className="muted">{tr("Nic nie jest wyciszone. Sesję albo bota wyciszysz prawym przyciskiem na liście.")}</span></div>}
          </div>
        </section>

        {(isMac() || !isTauriRuntime()) && (
          <section className="stack" style={{ gap: 8 }}>
            <h2 className="section">Mac</h2>
            <div className="surface list opt-list">
              <div className="between">
                <div>{tr("Powiadomienia mają wisieć także na Macu")}<span className="opt-hint">{tr("macOS chowa je po kilku sekundach, dopóki w jego ustawieniach nie wybierzesz dla Deska stylu, który zostaje na ekranie.")}</span></div>
                <button type="button" className="btn-ghost btn-sm" onClick={() => { if (isTauriRuntime()) void invoke("open_notification_settings").catch(failed); }}>{tr("Otwórz ustawienia macOS")}</button>
              </div>
            </div>
          </section>
        )}
      </div>
    </section>
  );
}
