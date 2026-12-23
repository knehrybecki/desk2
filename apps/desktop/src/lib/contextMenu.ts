import { projectTitleKey, renamedProject } from "@/state/sessionParity";
import type { Bot, Layout, ProjectGroup, SessionInfo, SleptSession } from "@desk2/protocol";

export const CONTEXT_STATUSES = ["todo", "doing", "review", "done"] as const;
export type ContextStatus = (typeof CONTEXT_STATUSES)[number];

export interface ContextTarget {
  kind: "project" | "session" | "worktree";
  id: string;
  path: string;
  projectPath: string;
  name: string;
  slug?: string;
  sessionId?: string | null;
  branch?: string | null;
  live: boolean;
  slept: boolean;
}

export type ContextMenuItem =
  | { kind: "separator" }
  | { kind: "action"; id: string; disabled?: boolean }
  | { kind: "submenu"; id: "submenu"; submenu: string; children: ContextMenuItem[]; disabled?: boolean };

const uniq = (items: string[]) => [...new Set(items.filter(Boolean))];
const without = (items: string[] | undefined, keys: string[]) => (items ?? []).filter((item) => !keys.includes(item));
const keysOf = (target: ContextTarget) => uniq([target.id, target.projectPath, target.slug ?? ""]);

export function isDestructiveAction(id: string): boolean {
  return id === "remove";
}

export function notificationsAllowed(layout: Layout, session: string, project: string): boolean {
  if (layout.notifications === false) return false;
  const muted = layout.muted ?? [];
  return !muted.includes(session) && !muted.includes(project);
}

function botsFor(bots: Bot[], projectPath: string): Bot[] {
  return bots.filter((bot) => bot.projectPath === projectPath && !bot.paused);
}

export function contextMenuItems(target: ContextTarget, layout: Layout, bots: Bot[], browserOpen = false): ContextMenuItem[] {
  const keys = keysOf(target);
  const unread = keys.some((key) => (layout.unread ?? []).includes(key));
  const muted = keys.some((key) => (layout.muted ?? []).includes(key));
  const pinned = keys.some((key) => (layout.pinned ?? []).includes(key));
  const status = layout.statuses?.[target.id] ?? layout.statuses?.[target.projectPath];
  const groupId = layout.projectGroupOf?.[target.projectPath];
  const matchingBots = botsFor(bots, target.projectPath);
  const items: ContextMenuItem[] = [];

  if (browserOpen) items.push({ kind: "action", id: "closeBrowser" }, { kind: "separator" });
  if (target.live) items.push({ kind: "action", id: "sleep" });
  else if (target.slept) items.push({ kind: "action", id: "wake" });
  items.push({ kind: "action", id: unread ? "read" : "unread" });
  items.push({ kind: "action", id: muted ? "unmute" : "mute" });
  items.push({ kind: "action", id: "remove" });
  items.push({ kind: "separator" });
  items.push({ kind: "action", id: "edit" });
  items.push({ kind: "action", id: pinned ? "unpin" : "pin" });
  items.push({
    kind: "submenu",
    id: "submenu",
    submenu: "status",
    children: [
      ...CONTEXT_STATUSES.filter((id) => id !== status).map((id) => ({ kind: "action" as const, id })),
      ...(status ? [{ kind: "action" as const, id: "clearStatus" }] : []),
    ],
  });
  if (matchingBots.length) {
    items.push({
      kind: "submenu",
      id: "submenu",
      submenu: "handToBot",
      children: matchingBots.map((bot) => ({ kind: "action" as const, id: bot.id })),
    });
  }
  items.push({ kind: "separator" });
  items.push({ kind: "action", id: "newWindow" });
  items.push({
    kind: "submenu",
    id: "submenu",
    submenu: "openIn",
    children: [
      { kind: "action", id: "openFinder" },
      { kind: "action", id: "openEditor" },
      { kind: "action", id: "openTerminal" },
    ],
  });
  const copyChildren: ContextMenuItem[] = [{ kind: "action", id: "copyPath" }];
  if (target.branch) copyChildren.push({ kind: "action", id: "copyBranch" });
  if (target.kind === "session" && (target.sessionId || target.slug)) copyChildren.push({ kind: "action", id: "copySessionId" });
  items.push({ kind: "submenu", id: "submenu", submenu: "copy", children: copyChildren });

  const groupChildren: ContextMenuItem[] = [{ kind: "action", id: "groupNew" }];
  if (groupId) groupChildren.push({ kind: "action", id: "groupRemove" });
  for (const group of layout.projectGroups ?? []) {
    if (group.id !== groupId) groupChildren.push({ kind: "action", id: group.id });
  }
  items.push({ kind: "submenu", id: "submenu", submenu: "group", children: groupChildren });
  return items;
}

export function belongsToProject(path: string, projectPath: string): boolean {
  return path === projectPath || path.startsWith(`${projectPath}/`) || path.startsWith(`${projectPath}\\`);
}

export function applySleep(layout: Layout, target: ContextTarget, sessions: SessionInfo[]): { layout: Layout; kill: string[] } {
  const mine = sessions.filter((session) =>
    target.kind === "session" ? session.slug === target.slug : belongsToProject(session.path, target.projectPath),
  );
  const slept: SleptSession[] = [...(layout.slept ?? [])];
  for (const session of mine) {
    if (!slept.some((item) => item.slug === session.slug)) {
      slept.push({
        slug: session.slug,
        path: session.path,
        agent: session.agent,
        instance: session.instance,
        account: session.account ?? null,
        // Only these two can go on with a named conversation (`restore_command` in agents.rs).
        sessionId: session.agent === "claude" || session.agent === "codex" ? session.sessionId ?? null : null,
      });
    }
  }
  return {
    kill: mine.map((session) => session.slug),
    layout: {
      ...layout,
      slept,
    },
  };
}

export function applyWake(layout: Layout, target: ContextTarget): Layout & { wake: SleptSession[] } {
  const wake = (layout.slept ?? []).filter((item) =>
    target.kind === "session" ? item.slug === target.slug : belongsToProject(item.path, target.projectPath),
  );
  const gone = new Set(wake.map((item) => item.slug));
  return { ...layout, slept: (layout.slept ?? []).filter((item) => !gone.has(item.slug)), wake };
}

export function applyUnread(layout: Layout, target: ContextTarget, unread: boolean): Layout {
  const keys = keysOf(target);
  return { ...layout, unread: unread ? uniq([...(layout.unread ?? []), target.id]) : without(layout.unread, keys) };
}

export function applyMute(layout: Layout, target: ContextTarget, muted: boolean): Layout {
  const own = target.kind === "session" ? uniq([target.slug ?? target.id]) : [target.projectPath];
  // Unmute also clears the project, so a session muted with its project can speak again.
  const clear = target.kind === "session" ? keysOf(target) : [target.projectPath];
  return { ...layout, muted: muted ? uniq([...(layout.muted ?? []), ...own]) : without(layout.muted, clear) };
}

export function applyRemoveProject(
  layout: Layout,
  projectPath: string,
  sessions: SessionInfo[],
): { layout: Layout; kill: string[] } {
  const kill = sessions.filter((session) => belongsToProject(session.path, projectPath)).map((session) => session.slug);
  const drop = (record: Record<string, unknown> | undefined) => {
    const next = { ...(record ?? {}) };
    for (const key of Object.keys(next)) {
      if (key === projectPath || key === projectTitleKey(projectPath) || key.startsWith(`${projectPath}/`) || kill.includes(key)) delete next[key];
    }
    return next;
  };
  return {
    kill,
    layout: {
      ...layout,
      hiddenProjects: uniq([...(layout.hiddenProjects ?? []), projectPath]),
      extraFolders: (layout.extraFolders ?? []).filter((path) => path !== projectPath),
      autostart: (layout.autostart ?? []).filter((path) => path !== projectPath),
      pinned: without(layout.pinned, [projectPath, ...kill]),
      unread: without(layout.unread, [projectPath, ...kill]),
      muted: without(layout.muted, [projectPath, ...kill]),
      slept: (layout.slept ?? []).filter((item) => !belongsToProject(item.path, projectPath)),
      titles: drop(layout.titles) as Layout["titles"],
      colors: drop(layout.colors) as Layout["colors"],
      statuses: drop(layout.statuses) as Layout["statuses"],
      projectGroupOf: drop(layout.projectGroupOf) as Layout["projectGroupOf"],
      projectOrder: without(layout.projectOrder, [projectPath]),
      projectLanes: drop(layout.projectLanes) as Layout["projectLanes"],
      tileLayouts: drop(layout.tileLayouts) as Layout["tileLayouts"],
      sessionOrder: without(layout.sessionOrder, kill),
    },
  };
}

export function applyEditDetails(layout: Layout, target: Pick<ContextTarget, "kind" | "id">, name: string, color: number): Layout {
  return {
    ...layout,
    titles: target.kind === "project" ? renamedProject(layout.titles, target.id, name) : { ...layout.titles, [target.id]: name },
    colors: { ...layout.colors, [target.id]: color },
  };
}

export function applyPin(layout: Layout, key: string, pinned: boolean): Layout {
  // An order made by hand goes before pins, so a new pin takes the first place in it.
  const first = (order: string[] | undefined) => (pinned && order?.includes(key) ? uniq([key, ...order]) : order);
  return { ...layout, projectOrder: first(layout.projectOrder), sessionOrder: first(layout.sessionOrder), pinned: pinned ? uniq([...(layout.pinned ?? []), key]) : without(layout.pinned, [key]) };
}

export function applyStatus(layout: Layout, key: string, status: string | null): Layout {
  const statuses = { ...(layout.statuses ?? {}) };
  if (!status) delete statuses[key];
  else statuses[key] = status;
  return { ...layout, statuses };
}

export function applyHandToBot(bots: Bot[], projectPath: string, botId: string): { botId: string } {
  const bot = bots.find((item) => item.id === botId);
  if (!bot || bot.projectPath !== projectPath) {
    throw new Error("Ten bot nie należy do tego projektu.");
  }
  return { botId };
}

export function applyCopyValue(target: ContextTarget, what: "path" | "branch" | "sessionId"): string | null {
  if (what === "path") return target.path;
  if (what === "branch") return target.branch || null;
  return target.sessionId || target.slug || null;
}

function groupIdFromName(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return slug || "grupa";
}

export function applyGroup(
  layout: Layout,
  projectPath: string,
  action: { type: "new"; name: string } | { type: "move"; groupId: string } | { type: "remove" },
): Layout {
  const groups: ProjectGroup[] = [...(layout.projectGroups ?? [])];
  const of = { ...(layout.projectGroupOf ?? {}) };
  if (action.type === "remove") {
    delete of[projectPath];
    return { ...layout, projectGroupOf: of };
  }
  if (action.type === "move") {
    of[projectPath] = action.groupId;
    return { ...layout, projectGroupOf: of };
  }
  const name = action.name.trim();
  let id = groupIdFromName(name);
  let n = 2;
  while (groups.some((group) => group.id === id)) id = `${groupIdFromName(name)}-${n++}`;
  groups.push({ id, name });
  of[projectPath] = id;
  return { ...layout, projectGroups: groups, projectGroupOf: of };
}

export function targetFromDataset(el: HTMLElement, extras: {
  sessions: SessionInfo[];
  branches: Map<string, string | null>;
  states: { slug: string; sessionId: string | null }[];
  slept: SleptSession[];
  liveSlugs: Set<string>;
}): ContextTarget | null {
  const kind = el.dataset.ctxKind as ContextTarget["kind"] | undefined;
  const id = el.dataset.ctxId;
  const path = el.dataset.ctxPath;
  if (!kind || !id || !path) return null;
  const projectPath = el.dataset.ctxProject || path;
  const slug = el.dataset.ctxSlug;
  const session = slug ? extras.sessions.find((item) => item.slug === slug) : undefined;
  const slept = extras.slept.find((item) => item.slug === (slug ?? id) || belongsToProject(item.path, projectPath));
  return {
    kind,
    id,
    path,
    projectPath,
    name: el.dataset.ctxName || id,
    slug,
    sessionId: extras.states.find((state) => state.slug === slug)?.sessionId ?? slug ?? null,
    branch: extras.branches.get(path) ?? extras.branches.get(projectPath) ?? null,
    live: slug ? extras.liveSlugs.has(slug) : extras.sessions.some((item) => belongsToProject(item.path, projectPath)),
    slept: Boolean(slept) && !(slug ? extras.liveSlugs.has(slug) : extras.sessions.some((item) => belongsToProject(item.path, projectPath))),
  };
}
