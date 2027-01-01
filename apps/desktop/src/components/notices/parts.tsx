import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { BellOff, Check, CircleAlert, Download, HardDrive, MessageSquare, MoreHorizontal, RotateCw, ShieldCheck } from "lucide-react";
import type { AvatarState, Notice } from "@desk2/protocol";
import { api } from "@/lib/api";
import { answersOf, canMute, KINDS, nameOf, noticeTone, openNotice, openText, placeOf, spokenOrder } from "@/lib/notices";
import { useTr } from "@/dc/useTr";
import { ageText } from "@/routes/sessionsModel";
import { useNotices } from "@/state/notices";
import { AgentAvatar } from "../AgentAvatar";
import { useToast } from "../ui/toast";
import { IconMockup, IconWorkflow } from "../icons";
import "./notices.css";

/** The age of a notice, renewed while it is on the screen. */
export function Age({ at }: { at: number }) {
  const tr = useTr();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => {
      if (!document.hidden) setNow(Date.now());
    }, 20_000);
    return () => window.clearInterval(id);
  }, []);
  return <span className="mono muted nz-age">{ageText(Math.max(now, Date.now()) - at * 1000, tr)}</span>;
}

const THINGS: [string, ReactNode][] = [
  ["mockup:", <IconMockup key="m" width={16} height={16} />],
  ["flow:", <IconWorkflow key="f" width={16} height={16} />],
  ["disk:", <HardDrive key="d" size={16} />],
  ["guardian:", <ShieldCheck key="g" size={16} />],
  ["update:", <Download key="u" size={16} />],
  ["restart:", <RotateCw key="r" size={16} />],
];

/** Whose notice it is: the agent, the bot with its own face, or a thing: a mockup, a workflow, a disk, Guardian. */
export function Face({ n, size = 28, state, once }: { n: Pick<Notice, "chat" | "agent"> & Partial<Pick<Notice, "part" | "kind">>; size?: number; state?: AvatarState; once?: boolean }) {
  const bot = n.chat.startsWith("bot:");
  const { data } = useQuery({ queryKey: ["automations"], queryFn: api.automationsList, enabled: bot, staleTime: 60_000, retry: false });
  const thing = THINGS.find(([of]) => n.chat.startsWith(of));
  const tone = n.kind || n.part ? noticeTone({ kind: n.kind ?? "finished", part: n.part ?? "finished" }) : undefined;
  if (thing) {
    const vars = size !== 28 ? ({ "--nz-s": `${size}px` } as CSSProperties) : undefined;
    return <span className="nz-face" data-tone={tone} style={vars} aria-hidden="true">{thing[1]}</span>;
  }
  const face = bot ? data?.find((b) => `bot:${b.id}` === n.chat)?.avatar || (n.agent.startsWith("bot-") ? n.agent : "bot-blob-yellow") : n.agent || "claude";
  const resolved: AvatarState = state
    ?? (n.kind === "failed"
      ? "error"
      : n.part === "waiting"
        ? "waiting-for-approval"
        : n.part === "finished"
          ? "done"
          : "idle");
  return <span className="nz-face-agent" data-once={once || undefined} aria-hidden="true"><AgentAvatar id={face} size={size} state={resolved} /></span>;
}

export function KindLine({ n }: { n: Notice }) {
  const tr = useTr();
  const tone = noticeTone(n);
  return (
    <span className="nz-kind" data-tone={tone}>
      {tone === "bad" ? <CircleAlert size={13} aria-hidden="true" /> : tone === "wait" ? <i aria-hidden="true" /> : <Check size={13} aria-hidden="true" />}
      {tr(KINDS[n.kind].name)}
    </span>
  );
}

/** A click meant for a request that has just gone cannot answer the one that took its place. */
const SETTLE_MS = 700;

/** Whether these requests, in this order, have stood still long enough to be answered. */
export function useSettled(list: readonly { id: string }[], shown = true): boolean {
  const now = shown ? list.map((n) => n.id).join("\n") : "";
  const [state, setState] = useState(() => ({ key: now, token: 0, settled: -1 }));
  let { token } = state;
  if (state.key !== now) {
    token = state.token + 1;
    setState({ key: now, token, settled: state.settled });
  }
  useEffect(() => {
    if (!now) return;
    const id = window.setTimeout(() => setState((s) => (s.token === token ? { ...s, settled: token } : s)), SETTLE_MS);
    return () => window.clearTimeout(id);
  }, [now, token]);
  return now !== "" && state.key === now && state.settled === token;
}

export interface NoticeButton { text: string; does: "allow" | "deny" | "ready" | "run" | "open"; disabled: boolean; press: () => void }

/** The buttons of a notice; the last one opens its conversation. `ready`: from `useSettled`. */
export function useNoticeButtons(n: Notice, ready: boolean): NoticeButton[] {
  const tr = useTr();
  const toast = useToast();
  const { open, answer } = useNotices();
  const [busy, setBusy] = useState(false);
  const can = answersOf(n);
  const disabled = busy || !ready;
  const say = (how: Parameters<typeof answer>[1]) => {
    setBusy(true);
    void answer(n, how).finally(() => setBusy(false));
  };
  // A routine that failed or was skipped is started again from here (the same rule as the banner of macOS).
  const bot = n.kind === "failed" && n.id.startsWith("bot:run-") ? n.chat.slice("bot:".length) : null;
  const run = () => {
    setBusy(true);
    void api.automationsRunNow(bot!, n.id.slice("bot:".length)).then(() => open(n.chat)).catch((e) => toast(e instanceof Error ? e.message : String(e))).finally(() => setBusy(false));
  };
  return [
    ...(can.allow ? [{ text: tr("Zezwól"), does: "allow" as const, disabled, press: () => say({ allow: true }) }] : []),
    ...(can.deny ? [{ text: tr("Odrzuć"), does: "deny" as const, disabled, press: () => say({ allow: false }) }] : []),
    ...can.ready.map((text) => ({ text, does: "ready" as const, disabled, press: () => say({ text }) })),
    ...(bot ? [{ text: tr("Uruchom teraz"), does: "run" as const, disabled, press: run }] : []),
    { text: tr(bot ? "Otwórz" : openText(n)), does: "open", disabled: false, press: () => openNotice(open, n) },
  ];
}

/** Why the whole request cannot be read here; null: all of it is here. */
export function useCutText(n: Notice): string | null {
  const tr = useTr();
  const can = answersOf(n);
  if (!can.cut) return null;
  return can.allow ? tr("Nie widać całej treści: jest za długa albo ukryto w niej klucz.") : tr("Nie widać tu całej prośby. Otwórz, żeby się zgodzić.");
}

/** What it is about, its command, and the buttons. `actions`: false where the row itself opens. `ready`: from `useSettled`. */
export function Body({ n, actions = true, ready }: { n: Notice; actions?: boolean; ready: boolean }) {
  const tr = useTr();
  const buttons = useNoticeButtons(n, ready);
  const cut = useCutText(n);
  const order = spokenOrder(n);
  const kindOf = (b: NoticeButton): "btn-primary" | "btn-ghost" | "btn-quiet" => {
    if (b.does === "allow" || b.does === "run" || (b.does === "open" && buttons.length === 1 && n.kind !== "approval" && n.kind !== "question")) return "btn-primary";
    if (b.does === "open" && buttons.length > 1 && ((n.kind === "approval" && !cut) || (n.kind === "question" && buttons.some((x) => x.does === "ready")))) return "btn-quiet";
    return "btn-ghost";
  };
  return (
    <>
      <KindLine n={n} />
      <p>{n.text}</p>
      {order && (
        <>
          <p className="muted">{tr("Desk nie usłyszał od Ciebie tego polecenia.")}</p>
          <p className="nz-to"><MessageSquare size={14} aria-hidden="true" /><span>{tr("Do sesji")}</span><strong>{order.session}</strong></p>
        </>
      )}
      {n.command && <pre className="mono" tabIndex={0} aria-label={tr("Treść prośby")}>{order ? order.text : n.command}</pre>}
      {cut && <p className="nz-cut" role="note">{cut}</p>}
      {actions && (
        <div className="row nz-acts">
          {buttons.map((b) => <button key={b.does + b.text} type="button" className={`${kindOf(b)} btn-sm`} disabled={b.disabled} onClick={b.press}>{b.text}</button>)}
        </div>
      )}
    </>
  );
}

/** A small menu under a button; it closes on Escape, on a click elsewhere and when the focus leaves it. */
export function Menu({ label, icon, children }: { label: string; icon: ReactNode; children: (close: () => void) => ReactNode }) {
  const [on, setOn] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const close = () => setOn(false);
  useEffect(() => {
    if (!on) return;
    box.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus();
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOn(false); };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [on]);
  const onKey = (e: KeyboardEvent) => {
    if (!on) return;
    if (e.key === "Escape") {
      // The window under it stays open.
      e.preventDefault();
      e.stopPropagation();
      setOn(false);
      button.current?.focus();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const items = [...box.current!.querySelectorAll<HTMLElement>("[role=menuitem]")];
      const at = items.indexOf(document.activeElement as HTMLElement);
      items[(at + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
    }
  };
  return (
    <span className="nz-menu-root" ref={box} onKeyDown={onKey} onBlur={(e) => { if (on && e.relatedTarget && !box.current?.contains(e.relatedTarget as Node)) setOn(false); }}>
      <button ref={button} type="button" className="icon-btn" aria-label={label} aria-haspopup="menu" aria-expanded={on} onClick={() => setOn(!on)}>{icon}</button>
      {on && <div className="menu nz-menu" role="menu" aria-label={label}>{children(close)}</div>}
    </span>
  );
}

/** Mute this conversation, or go to the settings. */
export function NoticeMenu({ n, onSettings }: { n: Notice; onSettings: () => void }) {
  const tr = useTr();
  const { mute } = useNotices();
  const name = nameOf(n, tr);
  const muting = canMute(n.chat);
  return (
    <Menu label={tr("Więcej: {name}").replace("{name}", () => name)} icon={<MoreHorizontal size={14} aria-hidden="true" />}>
      {(close) => (
        <>
          {muting && <button type="button" role="menuitem" onClick={() => { close(); mute(n.chat, !n.muted); }}>{n.muted ? tr("Włącz powiadomienia") : tr("Wycisz: {name}").replace("{name}", () => name)}</button>}
          <button type="button" role="menuitem" onClick={() => { close(); onSettings(); }}>{tr("Ustawienia powiadomień")}</button>
        </>
      )}
    </Menu>
  );
}

export function MutedMark() {
  const tr = useTr();
  return <span className="nz-muted" role="img" aria-label={tr("Powiadomienia wyciszone")} title={tr("Powiadomienia wyciszone")}><BellOff size={13} aria-hidden="true" /></span>;
}

/** A row of the list under the bell. */
export function NoticeRow({ n, ready, onSettings }: { n: Notice; ready: boolean; onSettings: () => void }) {
  const tr = useTr();
  const { open } = useNotices();
  const old = n.part === "earlier";
  const place = placeOf(n, tr);
  const tone = old ? undefined : noticeTone(n);
  return (
    <div className="ns" data-old={old || undefined} data-tone={tone} data-chat={n.chat}>
      <Face n={n} once />
      <div className="ns-text">
        <div className="ns-head">
          <button type="button" className="ns-name cut" onClick={() => openNotice(open, n)}>{nameOf(n, tr)}</button>
          {place && <span className="muted cut">{place}</span>}
          <span className="grow" />
          {n.muted && <MutedMark />}
          <Age at={n.at} />
        </div>
        {old ? <p className="muted">{n.done || n.text}</p> : <Body n={n} ready={ready} actions={n.part === "waiting"} />}
      </div>
      {n.part === "finished" && <button type="button" className="btn-ghost btn-sm" onClick={() => openNotice(open, n)} aria-label={`${tr("Otwórz")}: ${nameOf(n, tr)}`}>{tr("Otwórz")}</button>}
      <NoticeMenu n={n} onSettings={onSettings} />
    </div>
  );
}
