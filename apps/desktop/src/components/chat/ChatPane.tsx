import { invoke } from "@tauri-apps/api/core";
import type { PickedAttachment } from "@/lib/chatStore";
import { useMemo } from "react";
import {useNavigate} from "@tanstack/react-router";
import {SCREEN_ROUTE} from "@/lib/nav";
import { useQuery } from "@tanstack/react-query";
import { api, isTauriRuntime } from "@/lib/api";
import { DcView } from "@/dc/logic";
import { useTr } from "@/dc/useTr";
import { useDesk } from "@/state/deskContext";
import { useChats } from "@/state/chats";
import { useOptionalCall } from "@/state/call";
import { useToast } from "@/components/ui/toast";
import { isAcp, threadModel } from "@/lib/tileChat";
import { getDefaultVoiceAgent } from "@/lib/voiceDefaults";
import { Component, type ChatPaneProps } from "./chat.logic";
import template from "./chat.tpl.html?raw";
import { ChatAppearance } from "./ChatAppearance";
import { PersistentBar } from "./PersistentBar";

/** Conversation + composer of one chat thread (Rozmowa.dc.html), shared by Rozmowy and the chat view of Sesje tiles. */
export function ChatPane({
  threadId,
  tile = false,
  botAvatar,
  botName,
  onUserMessage,
  go,
}: {
  threadId: string;
  tile?: boolean;
  botAvatar?: string;
  botName?: string;
  onUserMessage?: (text: string) => void;
  go: (to: "pliki" | "workflow") => void;
}) {
  const tr = useTr();
  const toast = useToast();
  const navigate=useNavigate();
  const { store, threads } = useChats();
  const { projects, layout, ownerFirstName } = useDesk();
  const callCtx = useOptionalCall();
  const thread = threads.find((t) => t.meta.id === threadId);
  const cwd = thread?.meta.cwd ?? "";
  const extra = layout?.extraFolders ?? [];
  const { data: files = [] } = useQuery({ queryKey: ["project-files", cwd], queryFn: () => api.projectFiles(cwd), enabled: !!cwd, staleTime: 60_000 });
  const { data: discover } = useQuery({ queryKey: ["claude-discover", extra], queryFn: () => api.claudeDiscoverAll(extra), staleTime: 60_000 });
  const usesSharedMcp = !!thread && !thread.meta.mirror && isAcp(threadModel(thread.meta).agent);
  const { data: sharedMcp } = useQuery({
    queryKey: ["chat-shared-mcp"],
    queryFn: () => isTauriRuntime() ? invoke<string[]>("chat_shared_mcp") : Promise.resolve([]),
    enabled: usesSharedMcp,
  });
  const { data: cleanDir = "" } = useQuery({ queryKey: ["chat-dir"], queryFn: () => api.chatDir(), staleTime: Infinity });
  const { data: info = [] } = useQuery({ queryKey: ["tile-info", [cwd]], queryFn: () => api.tileInfo([cwd]), enabled: !!cwd && !!thread?.meta.projectPath, staleTime: 30_000 });
  const roots = useMemo(() => projects.filter((p) => !p.worktreeOf).map((p) => ({ path: p.path, name: p.name })), [projects]);

  const props = useMemo<ChatPaneProps | null>(() => {
    if (!thread) return null;
    const id = thread.meta.id;
    return {
      thread,
      ownerFirstName,
      files,
      skills: (discover?.skills ?? []).map((s) => s.name),
      mcp: thread.meta.mirror && thread.meta.tileAgent !== "claude" ? [] : usesSharedMcp
        ? (sharedMcp ?? []).map((name) => ({ id: name, name }))
        : (discover?.mcpServers ?? [])
          .filter((m) => !m.projectPath || m.projectPath === thread.meta.cwd)
          .map((m) => ({ id: m.id, name: m.name })),
      projects: roots,
      cleanDir,
      branch: info[0]?.branch ?? null,
      tile,
      botAvatar,
      botName,
      actions: {
        send: (text, attachments) => {
          onUserMessage?.(text);
          void store.send(id, text, attachments);
        },
        interrupt: () => void store.interrupt(id),
        answer: (rid, allow, always) => void store.answer(id, rid, allow, always),
        configure: (patch) => store.configure(id, patch),
        setMcp: (name, enabled) => store.setMcp(id, name, enabled),
        setFolder: (path) => {
          const p = roots.find((r) => r.path === path);
          store.configure(id, path && p ? { cwd: path, projectPath: path, projectName: p.name } : { cwd: cleanDir, projectPath: null, projectName: "" });
        },
        pickFiles: async () => {
          if (!isTauriRuntime()) return [{ path: "zrzut-ekranu.png", external: false, image: null }];
          try {
            return await invoke<PickedAttachment[]>("chat_pick_attachments", { cwd });
          } catch (e) {
            toast(String(e));
            return [];
          }
        },
        openFolder: () => go("pliki"),
        workflow: () => go("workflow"),
        startLiveCall: () => {
          if (!callCtx) return;
          if (callCtx.state.phase === "active" && callCtx.state.chatId === id) {
            callCtx.engine.end();
            return;
          }
          if (callCtx.state.phase === "active") {
            callCtx.engine.end();
          }
          // Always use the user's global default live voice model (from Start / Opcje),
          // regardless of which coding agent is open in this chat or bot thread.
          const defaultAgent = getDefaultVoiceAgent();
          if (isTauriRuntime() && (defaultAgent === "gemini" || defaultAgent === "codex")) {
            void api
              .voiceLiveStart(defaultAgent)
              .then((liveSt) => {
                if (liveSt.active === "gemini" || liveSt.active === "openai") {
                  toast(
                    liveSt.active === "gemini"
                      ? tr("Antigravity Live uruchomiony w tle.")
                      : tr("Codex Voice uruchomiony w tle."),
                  );
                }
              })
              .catch((e) => toast(String(e)));
            return;
          }
          const m = threadModel(thread.meta);
          void callCtx.engine.startLive(
            {
              id: `live-${Date.now().toString(36)}`,
              agent: defaultAgent,
              title: botName || thread.meta.title || m.author,
              subtitle: thread.meta.projectName || tr("Rozmowa na żywo"),
              reason: "",
              cwd: thread.meta.cwd,
            },
            undefined,
            {
              ...(defaultAgent === "local" ? {} : { chatId: id }),
              inline: true,
              greeting: "Słucham.",
            },
          );
        },
        liveActive: callCtx?.state.phase === "active" && callCtx.state.chatId === id,
        liveState:
          callCtx?.state.phase === "active" && callCtx.state.chatId === id
            ? callCtx.state.muted
              ? "muted"
              : callCtx.state.speaking
                ? "speaking"
                : callCtx.state.thinking || callCtx.state.streamingReply
                  ? "thinking"
                  : "listening"
            : null,
        liveError:
          callCtx?.state.phase === "active" && callCtx.state.chatId === id
            ? callCtx.state.error
            : null,
        toggleLiveMute: () => callCtx?.engine.toggleMute(),
        expandLiveCall: () => callCtx?.engine.setInline(false),
        stopLiveCall: () => callCtx?.engine.end(),
        improve: (text) => invoke<string>("chat_rewrite", {text}),
        copy: async(text) => {if(isTauriRuntime()){const {writeText}=await import("@tauri-apps/plugin-clipboard-manager");await writeText(text);}else await navigator.clipboard.writeText(text);},
        fork: (turnId) => {if(store.fork(id,turnId))void navigate({to:SCREEN_ROUTE.rozmowa});},
      },
      tr: (text: string, vars?: Record<string, string | number>) => {
        const out = tr(text);
        return vars ? out.replace(/\{(\w+)\}/g, (m, k: string) => (vars[k] !== undefined ? String(vars[k]) : m)) : out;
      },
      toast: (t: string) => toast(t),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [thread, ownerFirstName, files, discover, usesSharedMcp, sharedMcp, roots, cleanDir, info, tile, botAvatar, botName, onUserMessage, callCtx, store, tr]);

  if (!props) return null;
  return (
    <ChatAppearance layout={layout}>
      <PersistentBar threadId={threadId} />
      <DcView key={threadId} template={template} logic={Component} props={props} tr={tr} />
    </ChatAppearance>
  );
}
