import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Clock3, MonitorOff, TriangleAlert } from "lucide-react";
import { findPlanVersionInTexts, type AgentInfo, type Account, type Layout, type PeerCatalog, type PeerComputer } from "@desk2/protocol";
import { ChatAppearance } from "@/components/chat/ChatAppearance";
import { ChatCardProvider, type ChatCardEnv } from "@/components/chat/cards/ChatCardContext";
import { Component, type ChatPaneProps, type ChatPeer } from "@/components/chat/chat.logic";
import template from "@/components/chat/chat.tpl.html?raw";
import "@/components/chat/attachments.css";
import { useToast } from "@/components/ui/toast";
import { DcView } from "@/dc/logic";
import { useTr } from "@/dc/useTr";
import { api, isTauriRuntime } from "@/lib/api";
import { attachFiles, preparePicked, samePreview } from "@/lib/attachments";
import { takesConsents } from "@/lib/attention";
import type { Catalog } from "@/lib/chatChoices";
import { useChangesPane, useChatView } from "@/lib/chatView";
import { copyText } from "@/lib/clipboard";
import type { MessageQueue, QueuedMessage } from "@/lib/messageQueue";
import { isMac } from "@/lib/platform";
import { chatPeers, threadModel } from "@/lib/tileChat";
import { usePrefs } from "@/state/prefs";
import { usePeerState } from "./peers";
import type { PeerLink } from "./peerLink";
import { isTalk } from "./peerThreads";
import { useTalkComputers } from "./talkComputers";
import { faultText, fill, noConsentsText, noFilesText } from "./peerWords";

/** What the queue of the other window can be told from here. The composer uses nothing else of a queue. */
function queueThere(link: PeerLink, slug: string, fail: (e: unknown) => void): MessageQueue {
  const none: QueuedMessage[] = [];
  const taken = new Map<string, QueuedMessage>();
  const list = () => link.threads.get(slug)?.queue ?? none;
  const tell = (id: string, mode: "now" | "during" | "after" | "later" | "send") => link.ask({ kind: "queue", slug, id, mode }).catch(fail);
  const own: Pick<MessageQueue, "list" | "setMode" | "sendNow" | "release" | "take" | "subscribe"> = {
    subscribe: link.threads.subscribe, list,
    setMode: async (_, id, mode) => { await tell(id, mode); },
    sendNow: (_, id) => void tell(id, "send"),
    // There it leaves the queue at once: two people could otherwise change one message.
    release: async (_, id) => {
      const item = list().find((m) => m.id === id);
      if (!item) return false;
      try {
        await link.ask({ kind: "queue", slug, id, mode: "remove" });
        taken.set(id, item);
        return true;
      } catch (e) {
        fail(e);
        return false;
      }
    },
    take: (_, id) => { const item = taken.get(id); taken.delete(id); return item; },
  };
  return own as MessageQueue;
}

/** The chat of Desk on a conversation of another computer: the same template and logic, and only actions that go there. */
export function PeerChatPane({ link, computer, slug, layout, focusInput, onClose }: { link: PeerLink; computer: PeerComputer; slug: string; layout: Partial<Layout>; focusInput: boolean; onClose?: () => void }) {
  const tr = useTr();
  const { lang } = usePrefs();
  const toast = useToast();
  const view = useChatView();
  const id = link.threads.idOf(slug);
  const changesOpen = useChangesPane(id).open;
  const shown = useSyncExternalStore(link.threads.subscribe, useCallback(() => link.threads.get(slug), [link, slug]));
  const state = usePeerState(link);
  const board = state.board;
  const name = computer.name;
  const off = state.link === "on" ? "" : fill(tr("Brak połączenia z {name}. Tekst zostaje w polu."), { name });

  const rights = board?.rights ?? state.about?.rights;
  const noConsents = rights?.approvals === false ? noConsentsText(name, tr) : "";
  const noFiles = rights?.files === false ? noFilesText(name, tr) : "";

  const reason = useCallback((e: unknown, consent = false) => faultText(e, name, tr, consent ? "consents" : undefined), [name, tr]);
  const fail = useCallback((e: unknown) => toast(reason(e)), [reason, toast]);
  const queue = useMemo(() => queueThere(link, slug, fail), [link, slug, fail]);
  const only = fill(tr("Na razie tylko na {name}"), { name });
  const peer = useMemo<ChatPeer>(() => ({
    name, off, only, noConsents, noFiles,
    source: {
      id: link.id,
      load: async () => {
        const there: PeerCatalog = await link.catalog();
        return { catalog: there.catalog as Catalog | null, agents: there.agents as AgentInfo[], accounts: there.accounts.map((a) => ({ ...a, dir: "" })) as Account[] };
      },
    },
  }), [link, name, off, only, noConsents, noFiles]);

  const talk = isTalk(slug);
  const talkComputers = useTalkComputers(!shown?.thread.chat.turns.length);
  const computers = talk ? talkComputers : undefined;
  const session = board?.sessions.find((s) => s.slug === slug) ?? board?.hidden.find((s) => s.slug === slug);
  const folder = talk ? shown?.thread.meta.projectPath : session?.path;
  const branch = board?.branches.find(([path]) => path === folder)?.[1] ?? null;
  const dirty = board?.dirty.find(([path]) => path === folder)?.[1] ?? null;
  const projects = useMemo(() => (talk ? (board?.projects ?? []).filter((p) => !p.worktreeOf).map(({ path, name: called }) => ({ path, name: called })) : []), [talk, board?.projects]);
  const agents = useMemo(() => (board?.agents ?? []) as AgentInfo[], [board?.agents]);
  const loading = useRef(false);

  const thread = shown?.thread;
  const props = useMemo<ChatPaneProps | null>(() => {
    if (!thread) return null;
    const cwd = thread.meta.cwd;
    const nowhere = () => toast(only);
    return {
      thread, peer, computers, files: [], skills: [], mcp: [], projects, cleanDir: "", branch, dirtyCount: dirty,
      agyInstalled: agents.some((a) => a.installed && (a.id === "antigravity" || a.command === "agy")),
      availableAgents: chatPeers(agents), brakedAgents: agents.filter((a) => a.brake).map((a) => a.id), accounts: [], claudeAccounts: [],
      tile: !talk, view, changesOpen, keys: layout.keys, blocked: off || undefined,
      hasMoreHistory: shown.more,
      onLoadOlderHistory: () => {
        if (loading.current) return;
        loading.current = true;
        void link.older(slug).catch(fail).finally(() => { loading.current = false; });
      },
      loadWholeHistory: () => link.whole(slug),
      actions: {
        send: (text, attachments) => void link.send(slug, text, attachments),
        sendFromCard: (text, attachments) => void link.send(slug, text, attachments),
        enqueue: (text, attachments) => void link.send(slug, text, attachments),
        queue,
        interrupt: () => void link.ask({ kind: "interrupt", slug }).catch(fail),
        answer: (request, allow, always) => void link.answer(slug, request, allow, always).then((done) => { if (!done) toast(fill(tr("Ta prośba jest już nieaktualna. Ktoś odpowiedział wcześniej albo agent poszedł dalej."), { name })); }).catch((e) => toast(reason(e, true))),
        answerQuestion: async (request, answers) => {
          const done = await link.answer(slug, request, true, false, answers);
          if (!done) toast(tr("To pytanie jest już nieaktualne."));
          return done;
        },
        // The press is seen by Desk here, and the brake there then takes the consent.
        holdOption: isMac() && takesConsents(threadModel(thread.meta).agent) ? (request, question, option) => link.hold(request, question, option) : undefined,
        // How much an agent may do without asking is a consent too.
        configure: (patch) => link.configure(slug, patch).catch((e) => reason(e, "perm" in patch)),
        changeApplies: () => link.lastApplies(),
        setFolder: talk ? (path) => void link.talk(slug, { act: "move", project: path }).catch(fail) : nowhere, openFolder: nowhere, workflow: nowhere,
        pickFiles: async () => {
          if (!isTauriRuntime()) return [{ path: "zrzut-ekranu.png", external: true, image: null }];
          try { const picked = await preparePicked(await invoke("chat_pick_attachments", { cwd: "" })); link.choose(picked); return picked; } catch (e) { toast(String(e)); return []; }
        },
        attachFiles: async (list, from, native) => {
          const paths = native ?? await (from === "drop" ? api.droppedPaths() : api.pastedPaths()).catch(() => []);
          const { attachments, refused } = await attachFiles(list, paths, { cwd: "", keep: api.chatKeepImage, terminal: false });
          if (refused.length) toast(tr("Nie udało się dołączyć: {names}. Wybierz plik przez + → Załącznik.").replace("{names}", refused.join(", ")));
          link.choose(attachments);
          return attachments;
        },
        improve: (text) => invoke<string>("chat_rewrite", { text }),
        copy: copyText,
      },
      tr: (text: string, vars?: Record<string, string | number>) => (vars ? fill(tr(text), vars) : tr(text)),
      lang, toast: (text: string) => toast(text),
      artifacts: [], liveNotice: <Outgoing link={link} slug={slug} name={name} />, ownerFirstName: board?.owner, root: cwd,
    } as ChatPaneProps;
  }, [thread, shown, peer, computers, projects, talk, branch, dirty, agents, view, changesOpen, layout.keys, off, only, queue, link, slug, name, board?.owner, fail, reason, toast, tr, lang]);

  // The picture of what was sent from here stands under another path there.
  useEffect(() => { for (const o of state.outgoing) o.sent.forEach((there, i) => samePreview(o.files[i]!, there)); }, [state.outgoing]);

  const cards = useMemo<ChatCardEnv>(() => {
    const picture = async (path: string) => {
      let data = "";
      for (let at: number | null = 0; at !== null;) {
        const part: { data: string; next: number | null } = await link.ask({ kind: "picture", slug, path, width: 960, offset: at });
        data += part.data;
        at = part.next;
      }
      return `data:image/jpeg;base64,${data}`;
    };
    return {
      threadId: id, turnId: "", root: thread?.meta.cwd ?? "", stale: false, streaming: false, animate: false, busy: !!thread?.chat.busy || !!off,
      sendMessage: (text, attachments) => void link.send(slug, text, attachments ?? []),
      madePicture: (made) => picture(`artifact:${made}`),
      resolveImage: async (ref) => {
        try { return { kind: "image", url: await picture(ref.startsWith("artifact:") ? ref.split("/v")[0]! : ref) }; } catch { return null; }
      },
      resolvePlanVersion: async (artefaktId, version) => {
        const turns = thread?.chat.turns ?? [];
        const texts: string[] = [];
        for (const t of turns) {
          if (t.role !== "agent") continue;
          for (const b of t.blocks) {
            if (b.kind === "text" && b.text) texts.push(b.text);
          }
        }
        return findPlanVersionInTexts(texts, artefaktId, version);
      },
    };
  }, [id, link, slug, off, thread?.meta.cwd, thread?.chat.busy, thread?.chat.turns]);

  const pane = useRef<HTMLDivElement>(null);
  const ready = !!props;
  useEffect(() => {
    if (!focusInput || !ready) return;
    const frame = requestAnimationFrame(() => { if (!pane.current?.contains(document.activeElement)) pane.current?.querySelector<HTMLTextAreaElement>(".composer textarea")?.focus({ preventScroll: true }); });
    return () => cancelAnimationFrame(frame);
  }, [id, focusInput, ready]);

  const conversation = useMemo(() => props && <DcView key={id} template={template} logic={Component} props={props} tr={tr} />, [id, props, tr]);
  if (link.threads.isTerminal(slug)) return talk ? <GoneTalk name={name} onClose={onClose} /> : <InTerminal name={name} onClose={onClose} />;
  if (!conversation) return <div className="pk-term" role="status"><p className="muted">{off || tr("Wczytuję rozmowę")}</p></div>;
  return (
    <div data-pk-frozen={off ? "" : undefined} style={{ display: "contents" }}>
      <ChatAppearance layout={layout} paneRef={pane}><ChatCardProvider value={cards}>{conversation}</ChatCardProvider></ChatAppearance>
    </div>
  );
}

/** The other computer shows this session as a terminal, which this version cannot carry over. */
export function InTerminal({ name, onNew }: { name: string; onNew?: () => void; onClose?: () => void }) {
  const tr = useTr();
  return (
    <div className="pk-term"><section className="pk-state">
      <h2>{tr("Ta sesja jest w terminalu")}</h2>
      <p>{fill(tr("Otwórz ją na {name} albo zacznij nową w czacie."), { name })}</p>
      {onNew && <div className="pk-acts"><button type="button" className="btn-primary" onClick={onNew}>{tr("Nowa sesja w czacie")}</button></div>}
    </section></div>
  );
}

/** A conversation that was removed there, or an empty one from before Desk there was started anew. */
function GoneTalk({ name, onClose }: { name: string; onClose?: () => void }) {
  const tr = useTr();
  return (
    <div className="pk-term"><section className="pk-state">
      <h2>{fill(tr("Tej rozmowy nie ma już na {name}"), { name })}</h2>
      <p>{tr("Ktoś ją tam usunął albo Desk uruchomił się od nowa, zanim coś w niej napisano.")}</p>
      {onClose && <div className="pk-acts"><button type="button" className="btn-primary" onClick={onClose}>{tr("Zamknij kartę")}</button></div>}
    </section></div>
  );
}

/** Messages that did not get there for sure. Only this list changes with them, not the conversation. */
function Outgoing({ link, slug, name }: { link: PeerLink; slug: string; name: string }) {
  const tr = useTr();
  const list = usePeerState(link).outgoing.filter((o) => o.slug === slug && o.state !== "sending");
  if (!list.length) return null;
  return (
    <>
      {list.map((o) => {
        const waits = o.state === "unsure";
        const text = waits ? fill(tr("Wiadomość czeka na połączenie z {name}. Pójdzie sama i tylko raz."), { name })
          : o.state === "old" ? tr("Ta wiadomość czekała ponad 10 minut i mogła już dojść. Wysłać ją teraz? Druga taka sama nie powstanie.")
            : o.error === "terminal" ? fill(tr("Nie wysłano: na {name} ta sesja jest teraz w terminalu."), { name }) : `${tr("Nie wysłano.")} ${o.code || o.error ? faultText({ code: o.code ?? "action", message: o.error ?? "" }, name, tr, o.files.length ? "files" : undefined) : ""}`;
        return (
          <div key={o.key} className="pk-note" role={waits ? "status" : "alert"} data-bad={waits ? undefined : ""}>
            {waits ? <Clock3 size={14} aria-hidden="true" /> : o.state === "old" ? <MonitorOff size={14} aria-hidden="true" /> : <TriangleAlert size={14} aria-hidden="true" />}
            <span>{text}</span>
            {!waits && <button type="button" className="btn-ghost btn-sm" onClick={() => link.sendNow(o.key)}>{tr("Wyślij teraz")}</button>}
            <button type="button" className="btn-ghost btn-sm" onClick={() => link.drop(o.key)}>{tr("Nie wysyłaj")}</button>
          </div>
        );
      })}
    </>
  );
}
