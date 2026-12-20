import type { Project } from "@desk2/protocol";

function folderName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/**
 * Ensures the Run dialog's `<select>` always includes the active project/worktree
 * path (even deeply nested worktrees not returned by discovery) plus any extra
 * session paths, so the displayed option matches the project targets are loaded for.
 */
export function buildRunProjectOptions(
  projects: readonly Project[],
  initialProjectPath: string,
  extraPaths: readonly string[] = [],
): Project[] {
  const out: Project[] = [];
  const seen = new Set<string>();
  const addSynthetic = (rawPath: string) => {
    const path = rawPath.trim();
    if (!path || seen.has(path)) return;
    seen.add(path);
    out.push({
      path,
      name: folderName(path),
      lastActiveMs: 0,
      isGit: true,
      worktreeOf: null,
      claudeSessions: 0,
    });
  };
  if (initialProjectPath && !projects.some((p) => p.path === initialProjectPath)) {
    addSynthetic(initialProjectPath);
  }
  for (const p of projects) {
    if (!seen.has(p.path)) {
      seen.add(p.path);
      out.push(p);
    }
  }
  for (const p of extraPaths) {
    addSynthetic(p);
  }
  return out;
}

/** Resolves the single authoritative project path displayed and executed by RunTargetsDialog. */
export function resolveRunProjectPath(
  options: readonly Pick<Project, "path">[],
  selectedPath: string,
): string {
  if (selectedPath && options.some((p) => p.path === selectedPath)) {
    return selectedPath;
  }
  return options[0]?.path ?? "";
}
