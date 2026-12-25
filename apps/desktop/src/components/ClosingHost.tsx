import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { SessionInfo } from "@desk2/protocol";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/api";
import { sessionTileViews } from "@/lib/chatUi";
import { isReport } from "@/lib/childReports";
import { clearClose, closeFacts, connectRestore, needsQuestion, useClosing, type CloseFacts, type CloseRequest, type CloseView } from "@/lib/closing";
import { closedRecords, layoutOf, refOf, reopenSessions, restoredLayout, withConversation, type ClosedRecord, type ClosedSession } from "@/lib/closedProjects";
import { applyRemoveProject, belongsToProject } from "@/lib/contextMenu";
import { useProgramStatuses } from "@/lib/programStatus";
import { agentName } from "@/lib/projectView";
import { tileChatId } from "@/lib/tileChat";
import { rootPathOf, tabStatus } from "@/routes/sessionsModel";
import { useChats } from "@/state/chats";
import { useDesk } from "@/state/deskContext";
import { useT } from "@/state/prefs";
import { legacySessionKey, projectTitleKey, storedSessionKey } from "@/state/sessionParity";
import "./closing.css";

const SHOWN_NAMES = 3;

/** The part of a kept chat that closing needs to know about a chat not opened since Desk started. */
function keptInfo(raw: string | null): { title?: string; manager: boolean; conversation: string | null } {
  try {
    const kept = JSON.parse(raw ?? "null") as { meta?: { title?: string; managerMode?: boolean }; sessionId?: string | null } | null;
    return { title: kept?.meta?.title, manager: !!kept?.meta?.managerMode, conversation: kept?.sessionId ?? null };
  } catch {
    return { manager: false, conversation: null };
  }
}

/** Asks before closing a project or a session, closes it, and brings back what was closed. Always mounted. */
export function ClosingHost({ locked, onRestored }: { locked: boolean; onRestored: () => void }) {
  const t = useT();
  const toast = useToast();
  const qc = useQueryClient();
  const request = useClosing();
  const programs = useProgramStatuses();
  const desk = useDesk();
  const { layout, projects, sessions, hiddenSessions, states } = desk;
  const { store, queue, kept } = useChats();
  const [asked, setAsked] = useState<CloseRequest | null>(null);
  const restoring = useRef(false);

  const all = [...sessions, ...hiddenSessions];
  const chatOf = (slug: string) => {
    const thread = store.get(tileChatId(slug));
    return thread ? { title: thread.meta.title, manager: !!thread.meta.managerMode, conversation: thread.chat.sessionId } : keptInfo(kept.pack(slug));
  };
  const waitingIn = (slug: string) => queue.waiting(tileChatId(slug), chatOf(slug).conversation);
  const view = (s: SessionInfo): CloseView => {
    const thread = store.get(tileChatId(s.slug));
    const chat = chatOf(s.slug);
    const status = tabStatus(states.find((x) => x.slug === s.slug), programs[s.slug]);
    const automatic = agentName(s.agent) + (s.instance > 0 ? ` #${s.instance + 1}` : "");
    return {
      slug: s.slug,
      title: layout?.titles[s.slug] ?? layout?.titles[storedSessionKey(s)] ?? layout?.titles[legacySessionKey(s)] ?? (chat.title?.trim() || s.title?.trim() || automatic),
      parent: s.parent,
      // A question of the agent is an unfinished answer too.
      working: status === "working" || status === "waiting" || !!thread?.chat.busy || !!thread?.chat.pending || thread?.chat.persistent?.status === "active",
      // A terminal has no Manager mode to turn on: it leads once it has given work, as its crown says.
      manager: chat.manager || (!chat.title && all.some((x) => x.parent === s.slug)),
      queued: waitingIn(s.slug).filter((m) => m.mode !== "now" && !isReport(m.text)).length,
    };
  };
  const ownOf = (req: CloseRequest) => all.filter((s) =>
    req.kind === "session" ? s.slug === req.slug
      : rootPathOf(s.path, projects) === req.path || (!!req.remove && belongsToProject(s.path, req.path)));
  const sleptOf = (req: CloseRequest) =>
    req.kind === "project" && req.remove ? (layout?.slept ?? []).filter((s) => belongsToProject(s.path, req.path)).length : 0;
  /** Closing the only session of a project takes its tile away: that is the question about the project. */
  const whole = (req: CloseRequest): CloseRequest => {
    const session = req.kind === "session" && all.find((s) => s.slug === req.slug);
    if (!session) return req;
    const path = rootPathOf(session.path, projects);
    if (all.some((s) => s !== session && rootPathOf(s.path, projects) === path)) return req;
    const name = layout?.titles[projectTitleKey(path)] ?? projects.find((p) => p.path === path)?.name ?? path.split(/[\\/]/).filter(Boolean).pop() ?? path;
    return { kind: "project", path, name };
  };
  const factsOf = (req: CloseRequest) => closeFacts(ownOf(req).map((s) => s.slug), all.map(view));
  const nameOf = (req: CloseRequest) => (req.kind === "project" ? req.name : view(ownOf(req)[0] ?? ({ slug: req.slug, path: "", agent: "", instance: 0 })).title);

  const record = (req: CloseRequest, own: SessionInfo[], hidden: boolean): ClosedRecord => ({
    id: crypto.randomUUID(),
    at: Date.now(),
    kind: req.kind,
    name: nameOf(req),
    path: req.kind === "project" ? req.path : rootPathOf(own[0].path, projects),
    ...(hidden && { hidden }),
    ...(!hidden && req.kind === "project" && req.remove && { removed: true }),
    active: own.find((s) => s.slug === desk.activeSlug)?.slug,
    sessions: own.map((s): ClosedSession => {
      const { title, manager } = view(s);
      const lead = s.parent && all.find((x) => x.slug === s.parent);
      return {
        info: s, title, manager,
        view: s.orphan ? "chat" : sessionTileViews.peek(s.slug, s.agent, layout ?? {}),
        children: all.filter((c) => c.parent === s.slug).map(refOf),
        ...(lead && { lead: refOf(lead) }),
        command: layout?.runs[storedSessionKey(s)],
        chat: hidden ? null : kept.pack(s.slug),
        queue: hidden ? [] : waitingIn(s.slug),
      };
    }),
    layout: layout && !hidden ? layoutOf(layout, own, req.kind === "project" && req.remove ? req.path : null) : {},
  });
  const undo = (id: string): [string, () => void] => [t("close.undo"), () => void latest.current.restore(id)];

  const end = async (req: CloseRequest) => {
    const own = ownOf(req);
    if (!layout || (!own.length && !(req.kind === "project" && req.remove))) return;
    const held = await api.tileConversations().catch((): Record<string, string> => ({}));
    // Written first: a Desk that ends now still knows what was open.
    const now = record(req, own, false);
    const closed = { ...now, sessions: now.sessions.map((s) => ({ ...s, chat: withConversation(s.chat, held[s.info.slug]) })) };
    closedRecords.put(closed);
    const failed: { session: ClosedSession; error: string }[] = [];
    // Managers first, so that none of them is woken by the end of its sessions.
    const leadsFirst = closed.sessions.toSorted((a, b) => Number(b.manager) - Number(a.manager));
    await Promise.all(leadsFirst.map(async (session) => {
      const { slug } = session.info;
      const id = tileChatId(slug);
      try {
        void store.close(id);
        await desk.killSession(slug);
        queue.forget(id);
      } catch (e) {
        failed.push({ session, error: String(e) });
      }
    }));
    if (failed.length) {
      const left = closed.sessions.filter((s) => !failed.some((f) => f.session === s));
      if (left.length) closedRecords.put({ ...closed, sessions: left, removed: undefined });
      else closedRecords.drop(closed.id);
      const text = t("close.notEnded", { list: failed.map((f) => f.session.title).join(", "), e: failed[0].error });
      if (left.length) toast(text, ...undo(closed.id));
      else toast(text);
      return;
    }
    if (closed.removed) {
      await desk.updateLayout((now) => applyRemoveProject(now, closed.path, own).layout);
      await qc.invalidateQueries({ queryKey: ["projects"] });
    }
    toast(closed.removed ? t("close.removed", { name: closed.name })
      : closed.kind === "project" ? t("close.endedProject", { name: closed.name, n: own.length }) : t("close.endedSession", { name: closed.name }), ...undo(closed.id));
  };

  const hide = async (req: CloseRequest) => {
    const own = ownOf(req);
    if (!own.length) return;
    const hidden = record(req, own, true);
    await desk.hideSessions(own.map((s) => s.slug));
    closedRecords.put(hidden);
    toast(t(req.kind === "project" ? "close.hidProject" : "close.hidSession", { name: hidden.name }), ...undo(hidden.id));
  };

  const show = async (r: ClosedRecord, slugs: string[]) => {
    const active = r.active && slugs.includes(r.active) ? r.active : slugs[0];
    if (slugs.length) await desk.restoreSessionTiles([active, ...slugs.filter((s) => s !== active)]);
  };

  const bringBack = async (r: ClosedRecord) => {
    if (r.hidden) {
      const live = new Set(all.map((s) => s.slug));
      await show(r, r.sessions.map((s) => s.info.slug).filter((slug) => live.has(slug)));
      closedRecords.drop(r.id);
      return;
    }
    toast(t("close.restoring", { name: r.name }));
    const { slugs, elsewhere, failed } = await reopenSessions(r.sessions, {
      live: api.listSessions,
      reopen: (s, depth, resume, command) => api.reopenSession(s, depth, resume, command),
      place: api.placeSession,
      holder: api.conversationTile,
      keepChat: (slug, raw) => kept.unpack(slug, raw),
      keepQueue: (slug, conversation, items) => queue.putBack(tileChatId(slug), conversation, items),
    });
    const live = await api.listSessions();
    const opened = new Map([...slugs].filter(([old]) => !elsewhere.has(old)).flatMap(([old, slug]) => {
      const now = live.find((s) => s.slug === slug);
      return now ? [[old, now] as const] : [];
    }));
    await desk.updateLayout((now) => restoredLayout(now, r, opened));
    const active = r.active && slugs.get(r.active);
    await show({ ...r, active: active || undefined }, [...slugs.values()].filter((slug) => live.some((s) => s.slug === slug)));
    // After the tiles are there: the choice of a tile that is not on the list is forgotten.
    for (const { info, view: shown } of r.sessions) if (opened.has(info.slug)) sessionTileViews.set(opened.get(info.slug)!.slug, shown);
    if (r.removed) void qc.invalidateQueries({ queryKey: ["projects"] });
    // All chats, not only those on the screen: a Manager hears from its sessions, and gives them work, through them.
    for (const { slug } of opened.values()) kept.revive(slug);
    if (failed.length) {
      closedRecords.put({ ...r, removed: undefined, sessions: failed.map((f) => f.session) });
      toast(t("close.notRestored", { list: failed.map((f) => f.session.title).join(", "), e: failed[0].error }));
    } else {
      closedRecords.drop(r.id);
      toast(t(r.kind === "project" ? "close.restoredProject" : "close.restoredSession", { name: r.name }));
    }
  };

  const restore = async (id?: string) => {
    if (locked || restoring.current) return;
    const hiddenNow = new Set(hiddenRef.current.map((s) => s.slug));
    // Hidden sessions that were shown or ended meanwhile are nothing to bring back.
    for (const r of closedRecords.list()) if (r.hidden && !r.sessions.some((s) => hiddenNow.has(s.info.slug))) closedRecords.drop(r.id);
    const found = id ? closedRecords.list().find((r) => r.id === id) : closedRecords.list()[0];
    if (!found) { toast(t("close.nothing")); return; }
    restoring.current = true;
    try {
      await latest.current.bringBack(found);
      onRestored();
    } catch (e) {
      toast(t("toast.failed", { e: e instanceof Error ? e.message : String(e) }));
    } finally {
      restoring.current = false;
    }
  };

  // "Cofnij" and ⌘⇧T may be pressed long after this render: they use what is on the screen then.
  const hiddenRef = useRef(hiddenSessions);
  hiddenRef.current = hiddenSessions;
  const latest = useRef({ bringBack, restore });
  latest.current = { bringBack, restore };
  useEffect(() => connectRestore((id) => latest.current.restore(id)), []);

  const run = (work: Promise<void>) => void work.catch((e) => toast(t("toast.failed", { e: String(e) })));
  useEffect(() => {
    if (!request) return setAsked(null);
    if (locked) return clearClose();
    const req = whole(request);
    if (needsQuestion(req, factsOf(req)) || sleptOf(req)) setAsked(req);
    else {
      clearClose();
      run(end(req));
    }
    // Decided once, when the person clicks: a session that ends meanwhile must not close the rest by itself.
  }, [request, locked]);

  if (!asked || !request || locked) return null;
  return (
    <CloseDialog request={asked} name={nameOf(asked)} facts={factsOf(asked)} slept={sleptOf(asked)}
      onHide={() => { clearClose(); run(hide(asked)); }}
      onEnd={() => { clearClose(); run(end(asked)); }} />
  );
}

export function CloseDialog({ request, name, facts, slept, onHide, onEnd }: {
  request: CloseRequest;
  name: string;
  facts: CloseFacts;
  slept: number;
  onHide: () => void;
  onEnd: () => void;
}) {
  const t = useT();
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const first = useRef<HTMLButtonElement>(null);
  // Enter ends the sessions, which can be brought back. Only taking a project off the list starts at Cancel.
  const [before] = useState(() => document.activeElement as HTMLElement | null);
  useEffect(() => {
    first.current?.focus();
    return () => before?.focus?.({ preventScroll: true });
  }, [before]);

  const project = request.kind === "project";
  const remove = project && !!request.remove;
  const names = useCallback((list: string[]) => {
    const shown = list.slice(0, SHOWN_NAMES).join(", ");
    return list.length > SHOWN_NAMES ? t("close.more", { list: shown, n: list.length - SHOWN_NAMES }) : shown;
  }, [t]);
  const lines: ReactNode[] = project
    ? [
        t("close.sessions", { n: facts.sessions }),
        facts.sessions > 0 && (facts.working.length ? t("close.working", { list: names(facts.working) }) : t("close.idle")),
        ...facts.managers.map((m) => t("close.manager", { name: m.title, n: m.children })),
      ]
    : [
        t(facts.working.length ? "close.oneWorks" : "close.oneIdle"),
        ...facts.managers.filter((m) => m.children).map((m) => t("close.oneManager", { n: m.children })),
      ];
  if (facts.queued) lines.push(t("close.queued", { n: facts.queued }));
  if (slept) lines.push(t("close.slept", { n: slept }));

  const onKeyDown = (e: KeyboardEvent) => {
    // Nothing under the question may take a key, also not ⌘Q once more.
    e.stopPropagation();
    if (e.key === "Escape") {
      e.preventDefault();
      clearClose();
    } else if (e.key === "Tab") {
      const buttons = [...box.current!.querySelectorAll<HTMLButtonElement>("button")];
      const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
      e.preventDefault();
      buttons[(at + (e.shiftKey ? -1 : 1) + buttons.length) % buttons.length].focus();
    }
  };

  return (
    <div className="scrim" onClick={clearClose}>
      <div ref={box} className="dialog close-ask" role="alertdialog" aria-modal="true" aria-labelledby={`${id}-t`} aria-describedby={`${id}-d`}
        onKeyDown={onKeyDown} onClick={(e) => e.stopPropagation()}>
        <div className="subheading" id={`${id}-t`}>{t(remove ? "close.remove" : project ? "close.project" : "close.session", { name })}</div>
        <div id={`${id}-d`} className="close-about">
          <ul>{lines.filter(Boolean).map((line, i) => <li key={i}>{line}</li>)}</ul>
          <div className="muted">
            {facts.sessions > 0 && <p>{t("close.aboutHide")}</p>}
            <p>{t(remove ? "close.aboutRemove" : "close.aboutEnd")}</p>
          </div>
        </div>
        <div className="row close-ways">
          <button ref={remove ? first : undefined} type="button" className="btn-ghost" onClick={clearClose}>{t("common.cancel")}</button>
          {facts.sessions > 0 && <button type="button" className="btn-ghost" onClick={onHide}>{t(project ? "close.hideProject" : "close.hideSession")}</button>}
          <button ref={remove ? undefined : first} type="button" className="btn-primary" onClick={onEnd}>{t(remove ? "close.endRemove" : project ? "close.endProject" : "close.endSession")}</button>
        </div>
      </div>
    </div>
  );
}
