import { invoke } from "@tauri-apps/api/core";
import type { PickedAttachment } from "@/lib/chatStore";
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, isTauriRuntime } from "@/lib/api";
import { DcView } from "@/dc/logic";
import { useTr } from "@/dc/useTr";
import { useDesk } from "@/state/deskContext";
import { useChats } from "@/state/chats";
import { useToast } from "@/components/ui/toast";
import { Component, type ChatPaneProps } from "./chat.logic";
import template from "./chat.tpl.html?raw";

/** Conversation + composer of one chat thread (Rozmowa.dc.html), shared by Rozmowy and the chat view of Sesje tiles. */
export function ChatPane({ threadId, tile = false, go }: { threadId: string; tile?: boolean; go: (to: "pliki" | "workflow") => void }) {
  const tr = useTr();
  const toast = useToast();
  const { store, threads } = useChats();
  const { projects, layout } = useDesk();
  const thread = threads.find((t) => t.meta.id === threadId);
  const cwd = thread?.meta.cwd ?? "";
  const extra = layout?.extraFolders ?? [];
  const { data: files = [] } = useQuery({ queryKey: ["project-files", cwd], queryFn: () => api.projectFiles(cwd), enabled: !!cwd, staleTime: 60_000 });
  const { data: discover } = useQuery({ queryKey: ["claude-discover", extra], queryFn: () => api.claudeDiscoverAll(extra), staleTime: 60_000 });
  const { data: cleanDir = "" } = useQuery({ queryKey: ["chat-dir"], queryFn: () => api.chatDir(), staleTime: Infinity });
  const { data: info = [] } = useQuery({ queryKey: ["tile-info", [cwd]], queryFn: () => api.tileInfo([cwd]), enabled: !!cwd && !!thread?.meta.projectPath, staleTime: 30_000 });
  const roots = useMemo(() => projects.filter((p) => !p.worktreeOf).map((p) => ({ path: p.path, name: p.name })), [projects]);

  const props = useMemo<ChatPaneProps | null>(() => {
    if (!thread) return null;
    const id = thread.meta.id;
    return {
      thread,
      files,
      skills: (discover?.skills ?? []).map((s) => s.name),
      mcp: (discover?.mcpServers ?? []).map((m) => ({ id: m.id, name: m.name })),
      projects: roots,
      cleanDir,
      branch: info[0]?.branch ?? null,
      tile,
      actions: {
        send: (text, attachments) => void store.send(id, text, attachments),
        interrupt: () => void store.interrupt(id),
        answer: (rid, allow, always) => void store.answer(id, rid, allow, always),
        configure: (patch) => store.configure(id, patch),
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
      },
      tr: (text: string, vars?: Record<string, string | number>) => {
        const out = tr(text);
        return vars ? out.replace(/\{(\w+)\}/g, (m, k: string) => (vars[k] !== undefined ? String(vars[k]) : m)) : out;
      },
      toast: (t: string) => toast(t),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [thread, files, discover, roots, cleanDir, info, tile, store, tr]);

  if (!props) return null;
  return <DcView key={threadId} template={template} logic={Component} props={props} tr={tr} />;
}
