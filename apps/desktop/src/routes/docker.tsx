import { useCallback, useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { api, isTauriRuntime } from "@/lib/api";
import { SCREEN_ROUTE, type Screen } from "@/lib/nav";
import { DcView } from "@/dc/logic";
import { useDesk } from "@/state/deskContext";
import { usePrefs } from "@/state/prefs";
import { useToast } from "@/components/ui/toast";
import { translate, type MessageKey } from "@/i18n";
import { pl } from "@/i18n/pl";
import type { DockerAgentAccess, PreviewBounds } from "@desk2/protocol";
import { isSafeContainerRef, parseDockerError } from "./dockerModel";
import { Component } from "./dc/docker.logic";
import template from "./dc/docker.tpl.html?raw";

const DOCKER_KEY_OF = new Map<string, MessageKey>();
for (const [k, v] of Object.entries(pl) as [MessageKey, string][]) {
  if (k.startsWith("dkr.") || k.startsWith("common.")) DOCKER_KEY_OF.set(v, k);
}

function previewBoundsForWindow(): PreviewBounds {
  const host = document.querySelector(".scr.dkr") ?? document.body;
  const rect = host.getBoundingClientRect();
  const width = Math.max(360, Math.min(720, Math.round(rect.width * 0.48)));
  const topOffset = 46;
  return {
    x: Math.round(Math.max(0, rect.right - width)),
    y: Math.round(rect.top + topOffset),
    width,
    height: Math.max(200, Math.round(rect.height - topOffset)),
  };
}

/** Docker i kontenery (Docker.dc.html) backed by docker.rs Tauri commands. */
export function DockerView() {
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const desk = useDesk();
  const { lang } = usePrefs();
  const [previewUrl, setPreviewUrl] = useState("");

  const tr = useCallback(
    (text: string): string => {
      if (lang === "pl") return text;
      const key = DOCKER_KEY_OF.get(text);
      return key ? translate(lang, key) : text;
    },
    [lang],
  );

  const query = useQuery({
    queryKey: ["docker-snapshot"],
    queryFn: () => api.dockerSnapshot(),
    refetchInterval: 5_000,
    retry: false,
  });

  const dockerError = useMemo(() => (query.isError ? parseDockerError(query.error) : null), [query.isError, query.error]);

  // Keep native preview webview positioned on resize and close it when leaving the route.
  useEffect(() => {
    if (!previewUrl || !isTauriRuntime()) return;
    const onResize = () => void api.previewBounds(previewBoundsForWindow()).catch(() => {});
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [previewUrl]);

  useEffect(() => {
    return () => {
      if (isTauriRuntime()) void api.previewClose().catch(() => {});
    };
  }, []);

  const refresh = useCallback(
    () => qc.invalidateQueries({ queryKey: ["docker-snapshot"] }),
    [qc],
  );

  const actions = useMemo(
    () => ({
      refresh,
      startContainer: async (id: string) => {
        await api.dockerStartContainer(id);
        await refresh();
      },
      stopContainer: async (id: string) => {
        await api.dockerStopContainer(id);
        await refresh();
      },
      restartContainer: async (id: string) => {
        await api.dockerRestartContainer(id);
        await refresh();
      },
      removeContainer: async (id: string) => {
        await api.dockerRemoveContainer(id);
        await refresh();
      },
      composeUp: async (projectDir: string) => {
        await api.dockerComposeUp(projectDir);
        await refresh();
      },
      composeDown: async (projectDir: string) => {
        await api.dockerComposeDown(projectDir);
        await refresh();
      },
      setAgentAccess: async (project: string, access: DockerAgentAccess) => {
        await api.dockerSetAgentAccess(project, access);
        await refresh();
      },
      fetchLogs: (id: string, tail: number) => api.dockerContainerLogs(id, tail),
      followLogs: (id: string, tail: number, onLine: (line: string) => void) => api.dockerLogsFollow(id, tail, onLine),
      stopLogStream: (streamId: number) => void api.dockerLogsStop(streamId).catch(() => {}),
      openPreview: async (url: string) => {
        toast(tr("Otwieram podgląd {url}").replace("{url}", url));
        if (!isTauriRuntime()) {
          setPreviewUrl(url);
          return;
        }
        const shown = await api.openPreview(url, previewBoundsForWindow());
        setPreviewUrl(shown || url);
      },
      previewNav: (action: "back" | "forward" | "reload") =>
        isTauriRuntime() ? api.previewNav(action).catch(() => {}) : Promise.resolve(),
      previewExternal: (url: string) => api.openExternal(url).catch(() => {}),
      previewClose: async () => {
        setPreviewUrl("");
        if (isTauriRuntime()) await api.previewClose().catch(() => {});
      },
      setPreviewVisible: (visible: boolean) => {
        if (isTauriRuntime()) void api.previewVisible(visible).catch(() => {});
      },
      openTerminal: async (id: string) => {
        if (!isSafeContainerRef(id)) return;
        const home = (await api.bootstrap()).home;
        await desk.openProjectSession(home, "shell", { input: `docker exec -it ${id} sh` });
        void navigate({ to: SCREEN_ROUTE.sesje });
      },
    }),
    [desk, navigate, refresh, toast, tr],
  );

  const go = useCallback((s: Screen) => void navigate({ to: SCREEN_ROUTE[s] }), [navigate]);

  return (
    <DcView
      template={template}
      logic={Component}
      props={{
        snapshot: query.data ?? null,
        isLoading: query.isLoading,
        dockerError,
        previewUrl,
        actions,
        go,
        toast,
        tr,
      }}
      tr={tr}
    />
  );
}
