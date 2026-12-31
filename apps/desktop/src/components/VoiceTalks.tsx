import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { AgentAvatar, BranchThread, Button, Input, listMotion, ThreadRow, UserMessageText } from "@desk2/ui";
import type { HistorySession } from "@desk2/protocol";
import { useTr } from "@/dc/useTr";
import { plural } from "@/lib/answerParts";
import { api } from "@/lib/api";
import { getHistoryWindow, subscribeHistoryWindow } from "@/lib/chatHistory";
import { conversationTime, dayGroup, useToday, type DayGroup } from "@/lib/conversationList";
import { isLoose, SHOW_VOICE, takeVoice, TRANSCRIPT_ROW } from "@/lib/keptChats";
import { SCREEN_ROUTE } from "@/lib/nav";
import { loadHistory, type LiveStep } from "@/lib/screenLive";
import { pastChat } from "@/lib/sessionHistory";
import { hiddenVoice, hideVoice, STEP_WORD, voiceLines, voiceTalks, watchHiddenVoice, type VoiceLine, type VoiceTalk } from "@/lib/voiceTalks";
import { useChatsCore, useChatThread, useQuietChats } from "@/state/chats";
import { useDesk } from "@/state/deskContext";
import { useResumeSession } from "@/state/resume";
import { ChatPane } from "./chat/ChatPane";
import { RichMarkdown } from "./chat/RichMarkdown";
import { useToast } from "./ui/toast";

type Tr = (text: string) => string;

const DAYS: [DayGroup, string][] = [["today", "Dzisiaj"], ["yesterday", "Wczoraj"], ["week", "Ostatnie 7 dni"], ["older", "Starsze"]];
const storage = () => (typeof localStorage === "undefined" ? null : localStorage);

const actionsText = (n: number, tr: Tr) => tr(plural(n, "{n} czynność", "{n} czynności", "{n} czynności")).replace("{n}", String(n));

/** "6 min · 14 czynności" of a live session; "" when nobody wrote it down. */
export function talkWork({ durationMs, actions }: VoiceTalk, tr: Tr): string {
  if (durationMs === undefined && actions === undefined) return "";
  const ms = durationMs ?? 0;
  if (!actions && ms < 30_000) return tr("zakończona od razu");
  return `${Math.max(1, Math.round(ms / 60_000))} ${tr("min")} · ${actionsText(actions ?? 0, tr)}`;
}

/**
 * Głos → Rozmowy głosowe: every conversation held by voice (Ekran na żywo, held Fn, calls), with what was said in it.
 * They never stand in Rozmowy (owner 2026-12-30).
 */
export function VoiceTalks() {
  const tr = useTr();
  const toast = useToast();
  const resume = useResumeSession();
  const { kept, threads } = useQuietChats();
  const { layout } = useDesk();
  const today = useToday();
  const records = useSyncExternalStore(kept.subscribe, kept.loose);
  const { data: history } = useQuery({ queryKey: ["session-history"], queryFn: () => api.sessionHistoryListing(false) });
  const [hidden, setHidden] = useState(() => hiddenVoice(storage()));
  useEffect(() => watchHiddenVoice(setHidden), []);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState("");
  const root = useRef<HTMLDivElement>(null);

  // One asked for elsewhere: said with the held Fn key, from a notification, from the history of sessions.
  useEffect(() => {
    const show = () => {
      const id = takeVoice();
      if (!id) return;
      setQuery("");
      setPicked(id);
    };
    show();
    window.addEventListener(SHOW_VOICE, show);
    return () => window.removeEventListener(SHOW_VOICE, show);
  }, []);

  // The panel stands under the state of the voice control: in a low window it would open out of sight.
  // Newer engines give a promise back, which React would take for the way to clean up.
  useEffect(() => { void root.current?.scrollIntoView?.({ block: "nearest" }); }, [picked]);

  const talks = useMemo(() => {
    const saved = new Map(Object.values(layout?.saved ?? {}).flatMap((names) => Object.entries(names)));
    return voiceTalks({
      threads: threads.filter(isLoose), records, sessions: history?.sessions ?? [], botSessions: new Set(history?.botSessions), hidden, saved, log: loadHistory(storage()),
    });
  }, [threads, records, history, hidden, layout?.saved]);

  const shown = useMemo(() => {
    const words = query.trim().toLowerCase();
    // A session that has just started has nothing to show yet, unless it is the one on the screen.
    const begun = talks.filter((t) => t.sessionId || t.title || t.id === picked);
    return words ? begun.filter((t) => `${t.title}\n${t.preview}\n${t.screen ? tr("Ekran na żywo") : ""}`.toLowerCase().includes(words)) : begun;
  }, [talks, query, picked, tr]);
  const groups = useMemo(() => {
    const now = Date.now();
    return DAYS.map(([day, label]) => ({ label, rows: shown.filter((t) => dayGroup(t.at, now) === day).map((t) => ({ ...t, time: conversationTime(t.at, now) })) })).filter((g) => g.rows.length);
    // `today`: after midnight the same conversations fall into other days.
  }, [shown, today]); // eslint-disable-line react-hooks/exhaustive-deps

  const open = talks.find((t) => t.id === picked);
  const session = open?.id.startsWith(TRANSCRIPT_ROW) ? history?.sessions.find((s) => s.id === open.sessionId) : undefined;
  const busy = threads.some((t) => t.meta.id === open?.id && t.chat.busy);
  const nameOf = (t: VoiceTalk) => t.title || tr("Bez polecenia");

  const remove = (talk: VoiceTalk) => {
    const undo = talk.id.startsWith(TRANSCRIPT_ROW) ? undefined : kept.remove(talk.id);
    // Its transcript stays with the agent's program, and would come back here as a row of its own.
    if (talk.sessionId) hideVoice(storage(), talk.sessionId, true);
    setPicked("");
    toast(tr("Usunięto rozmowę"), tr("Cofnij"), () => {
      undo?.();
      if (talk.sessionId) hideVoice(storage(), talk.sessionId, false);
    });
  };

  return (
    <div className="vt dc-talk" ref={root} data-open={!!open}>
      <aside className="vt-side" aria-label={tr("Rozmowy głosowe")}>
        <div className="vt-find">
          <Input type="search" aria-label={tr("Szukaj rozmowy")} placeholder={tr("Szukaj rozmowy…")} value={query} spellCheck={false}
            onChange={(e) => setQuery(e.target.value)} />
        </div>
        <div className="c-list vt-list" ref={ROWS}>
          {groups.map((g) => (
            <BranchThread as="section" className="c-sec" key={g.label}>
              <h4>{tr(g.label)}</h4>
              {g.rows.map((t) => (
                <ThreadRow variant="conversation" key={t.id} data-row={t.id} active={t.id === picked} agent={t.agent}>
                  <button type="button" className="conv-main c-it" aria-current={t.id === picked} title={nameOf(t)} onClick={() => setPicked(t.id)}>
                    <span className="conv-face"><AgentAvatar id={t.agent} size="sm" /></span>
                    <span className="c-tx">
                      <span className="c-l1"><b className="cut">{nameOf(t)}</b><time className="conv-time">{t.time}</time></span>
                      <span className="c-l2"><span className="cut">{rowDetail(t, tr)}</span></span>
                    </span>
                  </button>
                </ThreadRow>
              ))}
            </BranchThread>
          ))}
          {!groups.length && (
            <div className="c-none">
              <AgentAvatar id="bot-blob-blue" size={48} state={query ? "asleep" : "idle"} />
              <p>{tr(query ? "Brak pasujących rozmów." : "Tu pojawią się Twoje rozmowy głosowe.")}</p>
              {query && <Button onClick={() => setQuery("")}>{tr("Wyczyść szukanie")}</Button>}
            </div>
          )}
        </div>
      </aside>
      <section className="sheet vt-view"aria-label={tr("Podgląd rozmowy głosowej")}>
        {open ? (
          <>
            <header className="vt-head">
              <Button variant="quiet" size="sm" className="vt-back" onClick={() => setPicked("")}>{tr("Wróć do listy")}</Button>
              <div className="vt-name">
                <h2 className="cut" title={nameOf(open)}>{nameOf(open)}</h2>
                <small className="cut">{[conversationTime(open.at, Date.now()), open.screen ? tr("Ekran na żywo") : "", talkWork(open, tr)].filter(Boolean).join(" · ")}</small>
              </div>
              {session && !open.screen && (
                <Button size="sm" onClick={() => void resume(session, "chat").catch((e) => toast(String(e)))}>{tr("Pisz dalej")}</Button>
              )}
              <Button variant="destructive" size="sm" disabled={busy} onClick={() => remove(open)}>{tr("Usuń")}</Button>
            </header>
            {session ? <TranscriptTalk key={open.id} session={session} screen={open.screen} tr={tr} />
              : open.screen ? <KeptTalk key={open.id} id={open.id} tr={tr} />
              : <ChatTalk key={open.id} id={open.id} />}
          </>
        ) : (
          <div className="c-none vt-pick"><AgentAvatar id="bot-blob-blue" size={48} state="idle" /><p>{tr("Wybierz rozmowę, żeby zobaczyć jej przebieg.")}</p></div>
        )}
      </section>
    </div>
  );
}

const ROWS = listMotion(".c-row");

/** Puts a kept conversation in memory. `leave`: it goes from there with the preview, when nobody else had it open. */
function useKept(id: string, leave: boolean): boolean {
  const { store, kept } = useChatsCore();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let here = true;
    const mine = !store.get(id);
    kept.open(id);
    void kept.ensureLoaded(id).catch(() => {}).then(() => here && setReady(true));
    return () => {
      here = false;
      if (leave && mine && !store.get(id)?.chat.busy) void store.close(id);
    };
  }, [store, kept, id, leave]);
  return ready;
}

/** A held-Fn question or a call: an ordinary chat, so the person can write on in it. */
function ChatTalk({ id }: { id: string }) {
  const navigate = useNavigate();
  useKept(id, false);
  return useChatThread(id)
    ? <div className="chat-host vt-chat"><ChatPane threadId={id} go={(to) => void navigate({ to: to === "pliki" ? SCREEN_ROUTE.pliki : SCREEN_ROUTE.workflow })} /></div>
    : null;
}

/** Ekran na żywo: its messages are instructions of Desk and JSON of the agent, so only what was said and done is shown. */
function KeptTalk({ id, tr }: { id: string; tr: Tr }) {
  const { kept } = useChatsCore();
  const ready = useKept(id, true);
  const turns = useChatThread(id)?.chat.turns;
  const past = useSyncExternalStore(subscribeHistoryWindow, useCallback(() => getHistoryWindow(id), [id]));
  const lines = useMemo(() => voiceLines(turns ?? [], true), [turns]);
  const older = past.diskPrefix > 0 || past.hasMoreTranscript;
  return <Lines lines={lines} loading={!ready} tr={tr} older={older ? { busy: past.loading, load: () => void kept.loadOlder(id) } : undefined} />;
}

/** The second line of a row: what was done on the screen, or the last words. */
function rowDetail(t: VoiceTalk, tr: Tr): string {
  if (t.screen) return [tr("Ekran na żywo"), talkWork(t, tr)].filter(Boolean).join(" · ");
  return t.preview && (t.byMe ? `${tr("Ty")}: ${t.preview}` : t.preview);
}

/** One known only from the transcript of the agent's program. */
function TranscriptTalk({ session, screen, tr }: { session: HistorySession; screen: boolean; tr: Tr }) {
  const { agent, account, id, modifiedMs } = session;
  const { data, error, isPending } = useQuery({
    queryKey: ["voice-transcript", agent, account, id, modifiedMs],
    queryFn: async () => voiceLines(pastChat(await api.sessionTranscript(agent, account, id), session).turns, screen),
    retry: false,
  });
  return error ? <p className="vt-note" role="alert">{String(error)}</p> : <Lines lines={data ?? []} loading={isPending} tr={tr} />;
}

function Lines({ lines, loading, older, tr }: { lines: VoiceLine[]; loading: boolean; older?: { busy: boolean; load: () => void }; tr: Tr }) {
  if (!lines.length) return <p className="vt-note">{tr(loading ? "Wczytuję…" : "W tej rozmowie nic nie padło.")}</p>;
  return (
    <div className="vt-lines" tabIndex={0} role="log" aria-label={tr("Przebieg rozmowy")}>
      {older && <Button size="sm" className="vt-older" busy={older.busy} disabled={older.busy} onClick={older.load}>{tr("Pokaż wcześniejsze wiadomości")}</Button>}
      {lines.map((l) => (
        <article key={l.id} className="vt-line" data-mine={l.mine}>
          {l.text && (l.mine ? <div className="bubble say"><UserMessageText text={l.text} /></div> : <div className="say vt-said"><RichMarkdown text={l.text} /></div>)}
          {l.error && <p className="vt-bad">{l.error}</p>}
          {l.steps.length > 0 && <Steps steps={l.steps} tr={tr} />}
          <small className="msg-time">{[clock(l.at), l.tools ? actionsText(l.tools, tr) : ""].filter(Boolean).join(" · ")}</small>
        </article>
      ))}
    </div>
  );
}

const clock = (at: number) => (at ? new Date(at).toTimeString().slice(0, 5) : "");

function Steps({ steps, tr }: { steps: LiveStep[]; tr: Tr }) {
  return (
    <details className="vt-steps">
      <summary>{actionsText(steps.length, tr)}</summary>
      <ol>{steps.map((s, i) => <li key={i}>{tr(STEP_WORD[s.type] ?? "Czynność")}{s.what && <>: <b>{s.what}</b></>}</li>)}</ol>
    </details>
  );
}
