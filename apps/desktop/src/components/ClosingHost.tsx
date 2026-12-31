import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Bell, Folder, MessageSquare, Trash2, X } from "lucide-react";
import type { SessionInfo, SleptSession } from "@desk2/protocol";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/api";
import { sessionTileViews } from "@/lib/chatUi";
import { isReport } from "@/lib/childReports";
import { clearClose, closeFacts, connectRestore, needsQuestion, useClosing, type CloseFacts, type CloseRequest, type CloseView } from "@/lib/closing";
import { closedRecords, conversationOf, layoutOf, refOf, reopenSessions, restoredLayout, sleptInfo, withConversation, type ClosedRecord, type ClosedSession, type ClosedSlept } from "@/lib/closedProjects";
import { applyRemoveProject, belongsToProject, withoutSlept, withSlept } from "@/lib/contextMenu";
import { forgetTileChat } from "@/lib/keptChats";
import { useProgramStatuses } from "@/lib/programStatus";
import { agentName } from "@/lib/projectView";
import { tileChatId } from "@/lib/tileChat";
import { hasRunningShell } from "@/lib/ownerShell";
import { isMoving, whileMoving } from "@/lib/wakeSlept";
import { rootPathOf, tabStatus } from "@/routes/sessionsModel";
import { focusQuietly } from "@/lib/quietFocus";
import { useQuietChats } from "@/state/chats";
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
  const { store, queue, kept } = useQuietChats();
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
      // A question of the agent or a running owner shell command is unfinished work too.
      working: status === "working" || status === "waiting" || !!thread?.chat.busy || !!thread?.chat.pending || thread?.chat.persistent?.status === "active" || hasRunningShell(thread?.chat),
      // A terminal has no Manager mode to turn on: it leads once it has given work, as its crown says.
      manager: chat.manager || (!chat.title && all.some((x) => x.parent === s.slug)),
      queued: waitingIn(s.slug).filter((m) => m.mode !== "now" && !isReport(m.text)).length,
    };
  };
  const ownOf = (req: CloseRequest) => all.filter((s) =>
    req.kind === "session" ? s.slug === req.slug
      : req.worktree ? s.path === req.path
      : rootPathOf(s.path, projects) === req.path || (!!req.remove && belongsToProject(s.path, req.path)));
  const sleptOf = (req: CloseRequest): SleptSession[] => (layout?.slept ?? []).filter((s) =>
    req.kind === "session" ? s.slug === req.slug
      : req.worktree ? s.path === req.path
      : rootPathOf(s.path, projects) === req.path || (!!req.remove && belongsToProject(s.path, req.path)));
  /** Closing the only session of a project takes its tile away: that is the question about the project. One with sleeping sessions stays. */
  const whole = (req: CloseRequest): CloseRequest => {
    const session = req.kind === "session" && all.find((s) => s.slug === req.slug);
    if (!session) return req;
    const path = rootPathOf(session.path, projects);
    if ([...all, ...(layout?.slept ?? [])].some((s) => s.slug !== session.slug && rootPathOf(s.path, projects) === path)) return req;
    const name = layout?.titles[projectTitleKey(path)] ?? projects.find((p) => p.path === path)?.name ?? path.split(/[\\/]/).filter(Boolean).pop() ?? path;
    return { kind: "project", path, name };
  };
  const factsOf = (req: CloseRequest) => {
    const facts = closeFacts(ownOf(req).map((s) => s.slug), all.map(view));
    return { ...facts, queued: facts.queued + sleptOf(req).reduce((n, s) => n + view(sleptInfo(s)).queued, 0) };
  };
  const nameOf = (req: CloseRequest) => (req.kind === "project" ? req.name : view(ownOf(req)[0] ?? sleptOf(req).map(sleptInfo)[0] ?? ({ slug: req.slug, path: "", agent: "", instance: 0 })).title);

  const record = (req: CloseRequest, own: SessionInfo[], hidden: boolean, asleep: SleptSession[] = []): ClosedRecord => {
    const id = crypto.randomUUID();
    return {
    id,
    at: Date.now(),
    kind: req.kind,
    name: nameOf(req),
    path: req.kind === "project" ? req.path : rootPathOf((own[0] ?? asleep[0]).path, projects),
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
        chat: hidden ? null : kept.snapshotForClose(s.slug, id),
        queue: hidden ? [] : waitingIn(s.slug),
      };
    }),
    ...(!hidden && { slept: asleep.map((item): ClosedSlept => ({ item, title: view(sleptInfo(item)).title, chat: kept.snapshotForClose(item.slug, id), queue: waitingIn(item.slug) })) }),
    layout: layout && !hidden ? layoutOf(layout, [...own, ...asleep.map(sleptInfo)], req.kind === "project" && req.remove ? req.path : null) : {},
  };
  };
  const undo = (id: string): [string, () => void] => [t("close.undo"), () => void latest.current.restore(id)];

  const end = async (req: CloseRequest) => {
    const own = ownOf(req);
    const asleep = sleptOf(req);
    if (!layout) return;
    if (!own.length && !asleep.length && !(req.kind === "project" && req.remove)) return toast(t("close.gone", { name: nameOf(req) }));
    // Half asleep, its agent may still run: it would come back by itself.
    const between = asleep.find((s) => isMoving(s.slug));
    if (between) return toast(t("close.moving", { name: view(sleptInfo(between)).title }));
    const held = await api.tileConversations().catch((): Record<string, string> => ({}));
    // Written first: a Desk that ends now still knows what was open.
    const now = record(req, own, false, asleep);
    const closed = { ...now, sessions: now.sessions.map((s) => ({ ...s, chat: withConversation(s.chat, held[s.info.slug]) })) };
    closedRecords.put(closed);
    // The end of a session deletes its file, so the copy has to be there first. Without one the record holds the messages.
    const withSaved = async <T extends { chat: string | null }>(slug: string, item: T): Promise<T> => {
      const chat = await kept.snapshotSaved(slug);
      return chat ? { ...item, chat: withConversation(chat, held[slug]) } : item;
    };
    closed.sessions = await Promise.all(closed.sessions.map((s) => withSaved(s.info.slug, s)));
    closed.slept = closed.slept && await Promise.all(closed.slept.map((s) => withSaved(s.item.slug, s)));
    closedRecords.put({ ...closed });
    const failed: { session: ClosedSession; error: string }[] = [];
    if (asleep.length) await whileMoving(asleep.map((s) => s.slug), async () => {
      // No agent runs for them. Off the list first: a chat is forgotten only when its session is really gone.
      try {
        await desk.updateLayout((now) => withoutSlept(now, asleep.map((s) => s.slug)));
      } catch (e) {
        closedRecords.drop(closed.id);
        throw e;
      }
      for (const { slug } of asleep) {
        await store.close(tileChatId(slug));
        forgetTileChat(slug);
        queue.forget(tileChatId(slug));
        void api.remarksDetach(tileChatId(slug)).catch(() => {});
      }
    });
    // Managers first, so that none of them is woken by the end of its sessions.
    const closeOne = async (session: ClosedSession) => {
      const { slug } = session.info;
      const id = tileChatId(slug);
      try {
        await desk.killSession(slug);
        await store.close(id);
        queue.forget(id);
        void api.remarksDetach(id).catch(() => {});
      } catch (e) {
        failed.push({ session, error: String(e) });
      }
    };
    await Promise.all(closed.sessions.filter((s) => s.manager).map(closeOne));
    await Promise.all(closed.sessions.filter((s) => !s.manager).map(closeOne));
    if (failed.length) {
      const left = closed.sessions.filter((s) => !failed.some((f) => f.session === s));
      const some = left.length > 0 || asleep.length > 0;
      if (some) closedRecords.put({ ...closed, sessions: left, removed: undefined });
      else closedRecords.drop(closed.id);
      const text = t("close.notEnded", { list: failed.map((f) => f.session.title).join(", "), e: failed[0].error });
      if (some) toast(text, ...undo(closed.id));
      else toast(text);
      return;
    }
    if (closed.removed) {
      await desk.updateLayout((now) => applyRemoveProject(now, closed.path, own).layout);
      await qc.invalidateQueries({ queryKey: ["projects"] });
    }
    toast(closed.removed ? t("close.removed", { name: closed.name })
      : closed.kind === "project" ? t("close.endedProject", { name: closed.name, n: own.length + asleep.length }) : t("close.endedSession", { name: closed.name }), ...undo(closed.id));
  };

  const hide = async (req: CloseRequest) => {
    const own = ownOf(req);
    if (!own.length) return;
    const hidden = record(req, own, true);
    await desk.hideSessions(own.map((s) => s.slug));
    closedRecords.put(hidden);
    toast(t(req.kind === "project" ? "close.hidProject" : "close.hidSession", { name: hidden.name }), ...undo(hidden.id));
  };

  /** The agents end, the sessions stay on the list and go on with their conversations once they are woken. */
  const sleep = async (req: CloseRequest) => {
    const own = ownOf(req);
    if (!layout || !own.length) return;
    await kept.flush();
    const name = nameOf(req);
    // Managers first, so that none of them is woken by the end of its sessions.
    const views = own.map(view);
    const packs = new Map(own.map((s) => [s.slug, kept.pack(s.slug)]));
    const held = await api.tileConversations().catch((): Record<string, string> => ({}));
    // Written first: `killSession` keeps the chat only of a session that sleeps.
    await desk.updateLayout((now) => ({ slept: withSlept(now, own) }));
    const failed: { slug: string; title: string; error: string }[] = [];
    const sleepOne = async ({ slug, title }: CloseView) => {
      try {
        await desk.killSession(slug);
        await store.close(tileChatId(slug));
      } catch (e) {
        failed.push({ slug, title, error: String(e) });
      }
      const chat = withConversation(packs.get(slug) ?? null, held[slug]);
      if (chat) kept.unpack(slug, chat);
    };
    await Promise.all(views.filter((s) => s.manager).map(sleepOne));
    await Promise.all(views.filter((s) => !s.manager).map(sleepOne));
    if (failed.length) {
      await desk.updateLayout((now) => withoutSlept(now, failed.map((f) => f.slug)));
      for (const { slug } of failed) kept.revive(slug);
      toast(t("close.notSlept", { list: failed.map((f) => f.title).join(", "), e: failed[0].error }));
      return;
    }
    const active = own.find((s) => s.slug === desk.activeSlug);
    if (active) {
      const sleptNow = new Set(own.map((s) => s.slug));
      const root = rootPathOf(active.path, projects);
      const nextAwake =
        desk.sessions.find((s) => !sleptNow.has(s.slug) && rootPathOf(s.path, projects) === root) ??
        desk.sessions.find((s) => !sleptNow.has(s.slug));
      focusQuietly(nextAwake?.slug);
      if (nextAwake) desk.setActiveSlug?.(nextAwake.slug);
    }
    toast(req.kind === "project" ? t("close.sleptProject", { name, n: own.length }) : t("close.sleptSession", { name }));
  };

  const sleepNow = (req: CloseRequest) => whileMoving(ownOf(req).map((s) => s.slug), () => sleep(req));

  const show = async (r: ClosedRecord, slugs: string[]) => {
    const active = r.active && slugs.includes(r.active) ? r.active : slugs[0];
    focusQuietly(active);
    if (slugs.length) await desk.restoreSessionTiles([active,...slugs.filter((s) => s !== active)]);
  };

  const bringBack = async (r: ClosedRecord) => {
    if (r.hidden) {
      const live = new Set(all.map((s) => s.slug));
      await show(r, r.sessions.map((s) => s.info.slug).filter((slug) => live.has(slug)));
      closedRecords.drop(r.id);
      return;
    }
    toast(t("close.restoring", { name: r.name }));
    // Those that slept first: their numbers are then not given to the sessions that open. A slug taken meanwhile stays with its new session.
    const now = await api.listSessions();
    const taken = ({ item }: ClosedSlept) => now.some((s) => s.slug === item.slug) || !!layout?.slept?.some((s) => s.slug === item.slug);
    const asleep = r.slept?.filter((s) => !taken(s));
    const noPlace = r.slept?.filter(taken) ?? [];
    if (asleep?.length) {
      for (const { item, chat, queue: waiting } of asleep) {
        if (chat) kept.unpack(item.slug, chat);
        queue.putBack(tileChatId(item.slug), conversationOf(chat), waiting);
      }
      await desk.updateLayout((now) => restoredLayout(now, { ...r, sessions: [], slept: asleep }, new Map()));
    }
    const { slugs, elsewhere, failed } = await reopenSessions(r.sessions, {
      live: api.listSessions,
      asleep: () => (layout?.slept ?? []).map((s) => s.slug),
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
    await desk.updateLayout((now) => restoredLayout(now, { ...r, slept: asleep }, opened));
    const active = r.active && slugs.get(r.active);
    await show({ ...r, active: active || undefined }, [...slugs.values()].filter((slug) => live.some((s) => s.slug === slug)));
    // After the tiles are there: the choice of a tile that is not on the list is forgotten.
    for (const { info, view: shown } of r.sessions) if (opened.has(info.slug)) sessionTileViews.set(opened.get(info.slug)!.slug, shown);
    if (r.removed) void qc.invalidateQueries({ queryKey: ["projects"] });
    // All chats, not only those on the screen: a Manager hears from its sessions, and gives them work, through them.
    for (const { slug } of opened.values()) kept.revive(slug);
    const back = await Promise.all([...[...opened.values()].map((s) => s.slug), ...(asleep ?? []).map((s) => s.item.slug)].map((slug) => kept.unpacked(slug)));
    if (failed.length || noPlace.length) {
      closedRecords.put({ ...r, removed: undefined, sessions: failed.map((f) => f.session), slept: noPlace });
      toast(t("close.notRestored", { list: [...failed.map((f) => f.session), ...noPlace].map((s) => s.title).join(", "), e: failed[0]?.error ?? t("close.placeTaken") }));
    } else if (back.includes(false)) {
      // Dropping the record would delete the only copy of the messages.
      toast(t("close.notBack", { name: r.name }));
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
    if (request.kind === "session" && request.sleep) {
      clearClose();
      return run(sleepNow(request));
    }
    const req = whole(request);
    if (needsQuestion(req, factsOf(req)) || (req.kind === "project" && sleptOf(req).length)) setAsked(req);
    else {
      clearClose();
      run(end(req));
    }
    // Decided once, when the person clicks: a session that ends meanwhile must not close the rest by itself.
  }, [request, locked]);

  if (!asked || !request || locked) return null;
  const remove = (req: CloseRequest) => {
    if (req.kind !== "project") return;
    const all = { ...req, remove: true };
    // Sessions that sleep or lie in a project inside this folder go too: the person has not been told about them yet.
    if (sleptOf(all).length || ownOf(all).length > ownOf(req).length) return setAsked(all);
    clearClose();
    run(end(all));
  };
  return (
    <CloseDialog key={String(asked.kind === "project" && !!asked.remove)} request={asked} name={nameOf(asked)} facts={factsOf(asked)} slept={sleptOf(asked).length}
      onHide={() => { clearClose(); run(hide(asked)); }}
      onSleep={() => { clearClose(); run(sleepNow(asked)); }}
      onEnd={() => { clearClose(); run(end(asked)); }}
      onRemove={() => remove(asked)} />
  );
}

export function CloseDialog({ request, name, facts, slept, onHide, onSleep, onEnd, onRemove }: {
  request: CloseRequest;
  name: string;
  facts: CloseFacts;
  slept: number;
  onHide: () => void;
  onSleep: () => void;
  onEnd: () => void;
  onRemove: () => void;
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
        (facts.sessions > 0 || !slept) && t("close.sessions", { n: facts.sessions }),
        facts.sessions > 0 && (facts.working.length ? t("close.working", { list: names(facts.working) }) : t("close.idle")),
        ...facts.managers.map((m) => t("close.manager", { name: m.title, n: m.children })),
      ]
    : [
        t(slept ? "close.oneSleeps" : facts.working.length ? "close.oneWorks" : "close.oneIdle"),
        ...facts.managers.filter((m) => m.children).map((m) => t("close.oneManager", { n: m.children })),
      ];
  if (facts.queued) lines.push(t("close.queued", { n: facts.queued }));
  if (project && slept) lines.push(t("close.slept", { n: slept }));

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
      <div ref={box} className="dialog close-ask" data-tone={remove ? "bad" : "plain"} data-small={remove ? "true" : undefined} role="alertdialog" aria-modal="true" aria-labelledby={`${id}-t`} aria-describedby={`${id}-d`}
        onKeyDown={onKeyDown} onClick={(e) => e.stopPropagation()}>
        <div className="dlg-head">
          <span className="dlg-sign" aria-hidden="true">
            {remove ? <Trash2 size={18} strokeWidth={1.8} /> : project ? <Folder size={18} strokeWidth={1.8} /> : <MessageSquare size={18} strokeWidth={1.8} />}
          </span>
          <div className="dlg-head-copy">
            <h2 className="dlg-title" id={`${id}-t`}>{t(remove ? "close.remove" : project ? "close.project" : "close.session", { name })}</h2>
          </div>
        </div>
        <div id={`${id}-d`} className="close-about">
          <ul className={remove ? "dlg-will" : undefined}>
            {lines.filter(Boolean).map((line, i) => (
              <li key={i}>
                {remove && (i === 0 ? <X size={14} strokeWidth={1.8} aria-hidden="true" /> : <Bell size={14} strokeWidth={1.8} aria-hidden="true" />)}
                <span>{line}</span>
              </li>
            ))}
          </ul>
          <div className="muted">
            {facts.sessions > 0 && <p>{t("close.aboutHide")}</p>}
            {facts.sessions > 0 && !remove && <p>{t("close.aboutSleep")}</p>}
            <p>{t(remove ? "close.aboutRemove" : "close.aboutEnd")}</p>
          </div>
          {project && !request.worktree && !remove && <p>{t("close.alsoRemove")}</p>}
        </div>
        <div className="dlg-foot close-ways">
          <button ref={remove ? first : undefined} type="button" className="btn-quiet" onClick={clearClose}>{t("common.cancel")}</button>
          {facts.sessions > 0 && <button type="button" className="btn-ghost" onClick={onHide}>{t(project ? "close.hideProject" : "close.hideSession")}</button>}
          {facts.sessions > 0 && !remove && <button type="button" className="btn-ghost" onClick={onSleep}>{t("ctx.sleep")}</button>}
          {project && !request.worktree && !remove && <button type="button" className="btn-ghost" onClick={onRemove}>{t("close.endRemoveList")}</button>}
          <button ref={remove ? undefined : first} type="button" className={remove ? "btn-danger-solid" : "btn-primary"} onClick={onEnd}>
            {remove && <Trash2 size={14} strokeWidth={1.8} aria-hidden="true" />}
            {t(remove ? "close.endRemove" : project ? "close.endProject" : "close.endSession")}
          </button>
        </div>
      </div>
    </div>
  );
}
