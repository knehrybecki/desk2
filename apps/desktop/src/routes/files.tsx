import { useCallback, useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { listen } from "@tauri-apps/api/event";
import { api, isTauriRuntime } from "@/lib/api";
import { SCREEN_ROUTE } from "@/lib/nav";
import { DcView } from "@/dc/logic";
import { useDesk } from "@/state/deskContext";
import { usePrefs } from "@/state/prefs";
import { useToast } from "@/components/ui/toast";
import { translate, type MessageKey } from "@/i18n";
import { pl } from "@/i18n/pl";
import type { PreviewBounds } from "@desk2/protocol";
import { joinProjectPath, pushRecentFile } from "./filesModel";
import { Component } from "./dc/files.logic";
import template from "./dc/files.tpl.html?raw";

const FILES_KEY_OF = new Map<string, MessageKey>();
for (const [k, v] of Object.entries(pl) as [MessageKey, string][]) {
  if (k.startsWith("files.") || k.startsWith("common.")) FILES_KEY_OF.set(v, k);
}

const RECENT_STORAGE_KEY = "desk.files.recent.v1";

function loadRecentMap(): Record<string, string[]> {
  try {
    const raw = window.localStorage.getItem(RECENT_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (Array.isArray(v)) out[k] = v.filter((x): x is string => typeof x === "string");
    }
    return out;
  } catch {
    return {};
  }
}

function saveRecentMap(map: Record<string, string[]>): void {
  try {
    window.localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota / private mode failures.
  }
}

function slotBounds(): PreviewBounds {
  const el = document.querySelector(".dc-files .native-slot") ?? document.querySelector(".dc-files .viewer") ?? document.body;
  const rect = el.getBoundingClientRect();
  return {
    x: Math.round(Math.max(0, rect.left)),
    y: Math.round(Math.max(0, rect.top)),
    width: Math.max(120, Math.round(rect.width)),
    height: Math.max(120, Math.round(rect.height)),
  };
}

/** Pliki i podgląd (Pliki.dc.html) backed by project_files, project_dir, search_files, preview_file, read_text, write_text, open_file and reveal_path. */
export function FilesView() {
  const toast = useToast();
  const navigate = useNavigate();
  const { lang } = usePrefs();
  const { projects, sessions, activeSlug, layout, openProjectSession } = useDesk();
  const tauri = isTauriRuntime();

  const tr = useCallback(
    (text: string): string => {
      if (lang === "pl") return text;
      const key = FILES_KEY_OF.get(text);
      return key ? translate(lang, key) : text;
    },
    [lang],
  );

  const [pickedPath, setPickedPath] = useState("");
  const [recentMap, setRecentMap] = useState<Record<string, string[]>>(() => loadRecentMap());
  const [nativePasswordNotice, setNativePasswordNotice] = useState(false);

  const activeSessionProject = useMemo(() => {
    const active = sessions.find((s) => s.slug === activeSlug);
    return active && projects.some((p) => p.path === active.path) ? active.path : "";
  }, [sessions, activeSlug, projects]);

  const projectPath = useMemo(() => {
    if (pickedPath && projects.some((p) => p.path === pickedPath)) return pickedPath;
    if (activeSessionProject) return activeSessionProject;
    return projects[0]?.path ?? "";
  }, [pickedPath, projects, activeSessionProject]);

  const projectName = useMemo(
    () => projects.find((p) => p.path === projectPath)?.name ?? projectPath,
    [projects, projectPath],
  );

  const filesQuery = useQuery({
    queryKey: ["project-files", projectPath],
    queryFn: () => api.projectFiles(projectPath),
    enabled: Boolean(projectPath),
  });

  useEffect(() => {
    if (!tauri) return;
    let unlistenLogin: (() => void) | undefined;
    void listen<boolean>("preview-login", (ev) => {
      setNativePasswordNotice(Boolean(ev.payload));
    }).then((fn) => {
      unlistenLogin = fn;
    });
    const onResize = () => {
      if (document.querySelector(".dc-files .native-slot")) {
        void api.previewBounds(slotBounds()).catch(() => {});
      }
    };
    window.addEventListener("resize", onResize);
    return () => {
      unlistenLogin?.();
      window.removeEventListener("resize", onResize);
    };
  }, [tauri]);

  const recentFiles = useMemo(() => (projectPath ? recentMap[projectPath] ?? [] : []), [recentMap, projectPath]);

  const recordRecent = useCallback(
    (relPath: string) => {
      if (!projectPath || !relPath) return;
      setRecentMap((prev) => {
        const next = { ...prev, [projectPath]: pushRecentFile(prev[projectPath] ?? [], relPath, 8) };
        saveRecentMap(next);
        return next;
      });
    },
    [projectPath],
  );

  const actions = useMemo(
    () => ({
      pickProject: (path: string) => setPickedPath(path),
      recordRecent,
      loadDir: (rel: string) => api.projectDir(projectPath, rel),
      searchContent: (query: string) => api.searchFiles(projectPath, query),
      readProjectFile: async (rel: string, htmlSource = false): Promise<{ absPath: string; text: string }> => {
        if (!tauri) {
          const absPath = joinProjectPath(projectPath, rel);
          const text = await api.readText(absPath);
          return { absPath, text };
        }
        // Register the file in preview.rs DOCS so read_text / write_text allow it,
        // then hide the native webview while our DOM viewer renders it.
        const absPath = await api.previewFile(projectPath, rel, slotBounds(), htmlSource || undefined);
        if (!htmlSource) await api.previewVisible(false).catch(() => {});
        const text = await api.readText(absPath);
        return { absPath, text };
      },
      saveProjectFile: async (rel: string, absPath: string | undefined, text: string): Promise<void> => {
        if (!tauri) return;
        const target = absPath || (await api.previewFile(projectPath, rel, slotBounds()));
        if (!absPath) await api.previewVisible(false).catch(() => {});
        await api.writeText(target, text);
      },
      showNativeFile: async (rel: string): Promise<void> => {
        if (!tauri) return;
        await api.previewFile(projectPath, rel, slotBounds());
        await api.previewVisible(true).catch(() => {});
      },
      showNativeUrl: async (url: string): Promise<string> => {
        if (!tauri) return url;
        const shown = await api.openPreview(url, slotBounds());
        await api.previewVisible(true).catch(() => {});
        return shown;
      },
      hideNativePreview: () => {
        if (tauri) void api.previewVisible(false).catch(() => {});
      },
      closeNativePreview: () => {
        if (tauri) void api.previewClose().catch(() => {});
      },
      previewNav: async (action: "back" | "forward" | "reload") => {
        if (tauri) await api.previewNav(action).catch(() => {});
      },
      openInEditor: async (rel: string) => {
        try {
          await api.openFile(projectPath, rel);
          toast(tr("Otwieram w edytorze · {name}").replace("{name}", rel));
        } catch (e) {
          toast(tr("Nie udało się otworzyć: {e}").replace("{e}", String(e)));
        }
      },
      reveal: async (rel: string) => {
        const abs = joinProjectPath(projectPath, rel);
        try {
          await api.revealPath(abs);
          toast(tr("Pokazuję w Finderze · {path}").replace("{path}", abs));
        } catch (e) {
          toast(tr("Nie udało się otworzyć Findera: {e}").replace("{e}", String(e)));
        }
      },
      openExternal: async (url: string) => {
        await api.openExternal(url, layout?.browser).catch((e) => {
          toast(tr("Nie udało się otworzyć przeglądarki: {e}").replace("{e}", String(e)));
        });
      },
      openTerminalInFolder: async (rel: string) => {
        const abs = joinProjectPath(projectPath, rel);
        try {
          await openProjectSession(abs, "shell");
          toast(tr("Otwieram terminal · {path}").replace("{path}", `${projectName}/${rel}`));
          void navigate({ to: SCREEN_ROUTE.sesje });
        } catch (e) {
          toast(tr("Nie udało się otworzyć terminala: {e}").replace("{e}", String(e)));
        }
      },
      sendToSession: async (rel: string) => {
        const mention = `@${rel}`;
        try {
          await navigator.clipboard?.writeText(mention);
        } catch {
          // Clipboard may be unavailable outside a user gesture.
        }
        const target = sessions.find((s) => s.slug === activeSlug && s.path === projectPath) ?? sessions.find((s) => s.path === projectPath);
        if (target && tauri) {
          await api.typeIntoSession(target.slug, mention).catch(() => {});
        }
        toast(tr("Dodano @{path} do sesji · {project}").replace("{path}", rel).replace("{project}", projectName));
      },
      sendSelectorToChat: async (selector: string) => {
        try {
          await navigator.clipboard?.writeText(selector);
        } catch {
          // Ignore clipboard failures.
        }
        toast(tr("Wysłano do czatu · {selector}").replace("{selector}", selector));
        void navigate({ to: SCREEN_ROUTE.rozmowa });
      },
    }),
    [activeSlug, layout?.browser, navigate, openProjectSession, projectName, projectPath, recordRecent, sessions, tauri, toast, tr],
  );

  return (
    <DcView
      template={template}
      logic={Component}
      props={{
        projects,
        projectPath,
        files: filesQuery.data ?? [],
        filesLoading: filesQuery.isLoading,
        recentFiles,
        nativePasswordNotice,
        isTauri: tauri,
        actions,
        toast,
        tr,
      }}
      tr={tr}
    />
  );
}
