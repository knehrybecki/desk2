import type { Layout, Project } from "@desk2/protocol";

const inside = (path: string, root: string) =>
  path === root || path.startsWith(`${root}/`) || path.startsWith(`${root}\\`);

/** Projects removed from the list, as entries of the palette: the only place that still finds them. */
export function hiddenProjectEntries(layout: Pick<Partial<Layout>, "hiddenProjects"> | null | undefined): Project[] {
  return (layout?.hiddenProjects ?? []).map((path) => ({
    path,
    name: path.split(/[\\/]/).filter(Boolean).pop() ?? path,
    lastActiveMs: 0,
    isGit: false,
    worktreeOf: null,
    claudeSessions: 0,
  }));
}

/** Puts a removed project back on the list when something in it is opened; null when it was not removed. */
export function unhideProject(layout: Pick<Partial<Layout>, "hiddenProjects">, path: string): Partial<Layout> | null {
  const hidden = layout.hiddenProjects ?? [];
  const kept = hidden.filter((root) => !inside(path, root));
  return kept.length === hidden.length ? null : { hiddenProjects: kept };
}
