import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useQuery } from "@tanstack/react-query";
import { isTauriRuntime } from "./api";

/** The external disk for worktrees, as `worktree_disk` in the core tells about it. */
export interface DiskSpace { free: number; total: number; low: boolean }
/** Work that waits for the disk; made or failed work stays here until somebody takes it. */
export interface DiskTask {
  id: string; kind: "agent" | "session" | "step"; project: string; branch: string; disk: string;
  state: "waiting" | "made" | "failed"; path: string | null; error: string | null;
}
export interface PausedSession { slug: string; path: string; busy: boolean; disk: string }
export interface KnownDisk {
  id: string; name: string; mount: string; present: boolean;
  /** Its earlier paths: the system may mount it under another one. */
  was: string[];
  /** The folder of worktrees by project. */
  folders: Record<string, string>;
}
export interface DiskView {
  chosen: { id: string; name: string; mount: string; present: boolean; encrypted: boolean | null; space: DiskSpace } | null;
  mac: DiskSpace;
  tasks: DiskTask[];
  paused: PausedSession[];
  disks: KnownDisk[];
  /** Desk is locked: what stands still goes on only after it is unlocked. */
  locked: boolean;
}
export interface DiskVolume {
  id: string; name: string; mount: string; format: string; kind: string; free: number; total: number;
  encrypted: boolean | null;
  /** Why it cannot be chosen. */
  problem: string | null;
}
export interface MovableWorktree { project: string; path: string; branch: string; bytes: number; busy: string | null }

export const DISK_KEY = ["worktree-disk"];

const NOTHING: DiskView = { chosen: null, mac: { free: 0, total: 0, low: false }, tasks: [], paused: [], disks: [], locked: false };

export const worktreeDisk = {
  state: async (): Promise<DiskView> => (isTauriRuntime() ? invoke<DiskView>("worktree_disk_state") : NOTHING),
  volumes: async (): Promise<DiskVolume[]> => (isTauriRuntime() ? invoke<DiskVolume[]>("worktree_disk_volumes") : []),
  /** `null`: this computer. */
  choose: (id: string | null) => invoke<DiskView>("worktree_disk_choose", { id }),
  here: (task: string) => invoke<DiskTask>("worktree_disk_here", { task }),
  drop: (task: string) => invoke<void>("worktree_disk_drop", { task }),
  users: () => invoke<{ sessions: string[]; programs: string[] }>("worktree_disk_users"),
  eject: (stopSessions: boolean) => invoke<void>("worktree_disk_eject", { stopSessions }),
  movable: (toDisk: boolean) => invoke<MovableWorktree[]>("worktree_disk_movable", { toDisk }),
  move: (project: string, path: string, toDisk: boolean) => invoke<string>("worktree_disk_move", { project, path, toDisk }),
  onState: async (cb: (view: DiskView) => void): Promise<() => void> =>
    isTauriRuntime() ? listen<DiskView>("worktree-disk://state", (e) => cb(e.payload)) : () => {},
};

/** What is known of the disk now; `ChatProvider` keeps it up to date. */
export const useWorktreeDisk = (): DiskView => useQuery({ queryKey: DISK_KEY, queryFn: worktreeDisk.state }).data ?? NOTHING;

/** Sizes as the system shows them: 1 GB is a thousand million bytes. */
export function diskSize(bytes: number, lang: "pl" | "en" = "pl"): string {
  const [n, unit] = bytes >= 1e12 ? [bytes / 1e12, "TB"] : bytes >= 1e9 ? [bytes / 1e9, "GB"] : [bytes / 1e6, "MB"];
  const text = n < 10 && unit !== "MB" ? n.toFixed(1) : String(Math.round(n));
  return `${lang === "pl" ? text.replace(".", ",") : text} ${unit}`;
}

/** `path` is the folder or lies in it. */
export const isUnder = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`) || path.startsWith(`${folder}\\`);

/** The project whose worktree on a known disk this is, also while the disk is away. */
export function projectOnDisk(path: string, disks: readonly KnownDisk[]): string | undefined {
  for (const d of disks) for (const [project, folder] of Object.entries(d.folders)) if (isUnder(path, folder)) return project;
  return undefined;
}

/** Where a new worktree of the project goes on the chosen disk (`Known::folder` in the core); null: beside the project. */
export function newWorktreesOnDisk(project: string, view: DiskView): string | null {
  const disk = view.disks.find((d) => d.id === view.chosen?.id);
  if (!disk || !project) return null;
  if (disk.folders[project]) return disk.folders[project];
  const sep = disk.mount.includes("\\") ? "\\" : "/";
  const at = disk.mount.endsWith(sep) ? disk.mount : disk.mount + sep;
  const name = project.split(/[\\/]/).filter(Boolean).pop() ?? "";
  const taken = new Set(Object.values(disk.folders).map((f) => f.toLowerCase()));
  for (let n = 1; ; n++) {
    const folder = `${at}${name}${n > 1 ? `-${n}` : ""}-worktrees`;
    if (!taken.has(folder.toLowerCase())) return folder;
  }
}
