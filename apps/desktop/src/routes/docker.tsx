import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { api, isTauriRuntime } from "@/lib/api";
import { SCREEN_ROUTE, type Screen } from "@/lib/nav";
import { DcView } from "@/dc/logic";
import { useKeyTr } from "@/dc/useTr";
import { useDesk } from "@/state/deskContext";
import { useToast } from "@/components/ui/toast";
import type { MessageKey } from "@/i18n";
import { pl } from "@/i18n/pl";
import type { DockerAgentAccess, DockerHost, SessionInfo } from "@desk2/protocol";
import { usePageStage } from "@/lib/pageStage";
import { deployFolder, dockerDeployCommand, dockerExecCommand, parseDockerError } from "./dockerModel";
import { Component } from "./dc/docker.logic";
import template from "./dc/docker.tpl.html?raw";

const NO_HOSTS: DockerHost[] = [];
const DOCKER_KEY_OF = new Map<string, MessageKey>();
for (const [k, v] of Object.entries(pl) as [MessageKey, string][]) {
  if (k.startsWith("dkr.") || k.startsWith("common.")) DOCKER_KEY_OF.set(v, k);
}

const HOST_KEY = "desk2.docker-host";
function savedHost(): string | null {
  try {
    return localStorage.getItem(HOST_KEY);
  } catch {
    return null;
  }
}

/** The terminals of deploys, by server and project. `born` tells one from a later session with the same slug. */
const DEPLOYS_KEY = "desk2.docker-deploys";
type DeployTiles = Record<string, { slug: string; born?: number }>;
function savedDeploys(): DeployTiles {
  try {
    return (JSON.parse(localStorage.getItem(DEPLOYS_KEY) ?? "null") as DeployTiles | null) ?? {};
  } catch {
    return {};
  }
}

/** Docker i kontenery (Docker.dc.html) backed by docker.rs Tauri commands. */
export function DockerView() {
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const desk = useDesk();
  const [previewUrl, setPreviewUrl] = useState("");

  const tr = useKeyTr(DOCKER_KEY_OF);

  const [hostId, setHostId] = useState(savedHost);
  const hostsQuery = useQuery({ queryKey: ["docker-hosts"], queryFn: () => api.dockerHostsList(), retry: false });
  const hosts = hostsQuery.data ?? NO_HOSTS;
  const host = hosts.find((h) => h.id === hostId) ?? null;
  const pickHost = useCallback((id: string | null) => {
    setHostId(id);
    try {
      if (id) localStorage.setItem(HOST_KEY, id);
      else localStorage.removeItem(HOST_KEY);
    } catch {
      // The choice then lasts only until Desk is closed.
    }
  }, []);

  const queryKey = useMemo(() => ["docker-snapshot", host?.id ?? null, host?.url ?? null], [host?.id, host?.url]);
  const query = useQuery({
    queryKey,
    queryFn: () => api.dockerSnapshot(host?.id ?? null),
    // The kept server is known only after the list is read; until then nothing asks the local Docker instead.
    enabled: !hostId || !hostsQuery.isPending,
    // Every question to a server is a new connection, and one that is down answers only after the time limit.
    refetchInterval: (q) => (!host ? 5_000 : q.state.status === "error" ? 30_000 : 10_000),
    retry: false,
  });

  const dockerError = useMemo(() => (query.isError ? parseDockerError(query.error) : null), [query.isError, query.error]);

  // A project of a server is deployed only from a project that is open in Desk and has a compose file.
  const openPaths = useMemo(() => [...new Set(desk.sessions.map((s) => s.path))].sort(), [desk.sessions]);
  const composeQuery = useQuery({
    queryKey: ["docker-compose-dirs", openPaths],
    queryFn: () => api.dockerComposeDirs(openPaths),
    enabled: !!host && openPaths.length > 0,
    retry: false,
  });
  const deployPaths = useMemo(() => {
    const paths: Record<string, string> = {};
    if (!host) return paths;
    for (const g of query.data?.groups ?? []) {
      // The choice is made among all open projects, and only then the file is looked for.
      const path = g.isCompose ? deployFolder(g, openPaths) : null;
      if (path !== null && composeQuery.data?.includes(path)) paths[g.name] = path;
    }
    return paths;
  }, [composeQuery.data, host, openPaths, query.data]);
  const deploying = useRef(false);

  usePageStage("preview", () => document.querySelector(".dkr .dkr-preview-slot"), !!previewUrl);
  useEffect(() => {
    return () => {
      if (isTauriRuntime()) void api.previewClose().catch(() => {});
    };
  }, []);

  const refresh = useCallback(async () => {
    void qc.invalidateQueries({ queryKey: ["docker-compose-dirs"] });
    await qc.invalidateQueries({ queryKey: ["docker-snapshot"] });
    return qc.getQueryState(queryKey)?.status !== "error";
  }, [qc, queryKey]);

  const hostRef = host?.id ?? null;
  const hostUrl = host?.url ?? null;

  /** Shows the terminal of an earlier deploy of this project, if it is still there: never two at once. */
  const showDeploy = useCallback(async (project: string): Promise<boolean> => {
    const kept = savedDeploys()[`${hostRef}|${project}`];
    const live = kept && qc.getQueryData<SessionInfo[]>(["sessions"])?.find((s) => s.slug === kept.slug && s.born === kept.born);
    if (!live) return false;
    if (desk.hiddenSessions.some((s) => s.slug === live.slug)) await desk.restoreSessionTiles([live.slug]);
    else desk.setActiveSlug(live.slug);
    void navigate({ to: SCREEN_ROUTE.sesje });
    return true;
  }, [desk, hostRef, navigate, qc]);

  const actions = useMemo(
    () => ({
      refresh,
      pickHost,
      checkHost: (url: string | null) => api.dockerHostCheck(url),
      saveHost: async (id: string | null, name: string, url: string) => {
        const saved = await api.dockerHostSave(id, name, url);
        await qc.invalidateQueries({ queryKey: ["docker-hosts"] });
        pickHost(saved.id);
      },
      removeHost: async (id: string) => {
        await api.dockerHostRemove(id);
        pickHost(null);
        await qc.invalidateQueries({ queryKey: ["docker-hosts"] });
      },
      startContainer: async (id: string) => {
        await api.dockerStartContainer(id, hostRef);
        await refresh();
      },
      stopContainer: async (id: string) => {
        await api.dockerStopContainer(id, hostRef);
        await refresh();
      },
      restartContainer: async (id: string) => {
        await api.dockerRestartContainer(id, hostRef);
        await refresh();
      },
      removeContainer: async (id: string) => {
        await api.dockerRemoveContainer(id, hostRef);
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
      fetchLogs: (id: string, tail: number) => api.dockerContainerLogs(id, tail, hostRef),
      followLogs: (id: string, tail: number, onLine: (line: string) => void) => api.dockerLogsFollow(id, tail, onLine, hostRef),
      stopLogStream: (streamId: number) => void api.dockerLogsStop(streamId).catch(() => {}),
      openPreview: async (url: string) => {
        toast(tr("Otwieram podgląd {url}").replace("{url}", url));
        if (!isTauriRuntime()) {
          setPreviewUrl(url);
          return;
        }
        const shown = await api.openPreview(url);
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
      showDeploy,
      deployInfo: async (path: string) => (await api.tileInfo([path]))[0] ?? null,
      deploy: async (project: string, path: string) => {
        const input = hostUrl && dockerDeployCommand(project, hostUrl);
        if (!input) throw new Error(tr("Nieprawidłowa nazwa projektu albo adres serwera."));
        if (deploying.current) return;
        deploying.current = true;
        try {
          if (await showDeploy(project)) return;
          const slug = await desk.openProjectSession(path, "shell", { input });
          const born = qc.getQueryData<SessionInfo[]>(["sessions"])?.find((s) => s.slug === slug)?.born;
          try {
            localStorage.setItem(DEPLOYS_KEY, JSON.stringify({ ...savedDeploys(), [`${hostRef}|${project}`]: { slug, born } }));
          } catch {
            // A second click then opens a new terminal, after the same question.
          }
          void navigate({ to: SCREEN_ROUTE.sesje });
        } finally {
          deploying.current = false;
        }
      },
      openTerminal: async (id: string) => {
        const input = dockerExecCommand(id, hostUrl);
        if (!input) return;
        const home = (await api.bootstrap()).home;
        await desk.openProjectSession(home, "shell", { input });
        void navigate({ to: SCREEN_ROUTE.sesje });
      },
    }),
    [desk, hostRef, hostUrl, navigate, pickHost, qc, refresh, showDeploy, toast, tr],
  );

  const go = useCallback((s: Screen) => void navigate({ to: SCREEN_ROUTE[s] }), [navigate]);

  return (
    <DcView
      template={template}
      logic={Component}
      props={{
        snapshot: query.data ?? null,
        isLoading: query.isPending,
        hosts,
        host,
        deployPaths,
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
