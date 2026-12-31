import type { Layout, SessionInfo } from "@desk2/protocol";

type SessionSpec = Pick<SessionInfo, "path" | "agent" | "instance">;

/** Same bare-path key as classic Desk for the main Claude session. */
export function legacySessionKey(session: SessionSpec): string {
  return session.agent === "claude" && session.instance === 0
    ? session.path
    : `${session.agent}#${session.instance}:${session.path}`;
}

/**
 * The key in `layout.titles` of a name the person gave to a project. The bare folder is not it:
 * under that key is the title of the project's first Claude session (`legacySessionKey`).
 */
export const projectTitleKey = (path: string): string => `project:${path}`;

/** Titles after a project got a new name; the name of its folder is the default and is not stored. */
export function renamedProject(titles: Record<string, string> | undefined, path: string, name: string): Record<string, string> {
  const { [projectTitleKey(path)]: _, ...rest } = titles ?? {};
  return name && name !== path.split(/[\\/]/).filter(Boolean).pop() ? { ...rest, [projectTitleKey(path)]: name } : rest;
}

/** Titles after a session got a new name; an empty one gives back the automatic title. */
export function renamedSession(titles: Record<string, string> | undefined, session: StoredSession & { slug: string }, name: string): Record<string, string> {
  const rest = { ...titles };
  for (const key of [session.slug, storedSessionKey(session), legacySessionKey(session)]) delete rest[key];
  return name ? { ...rest, [session.slug]: name } : rest;
}

type StoredSession = SessionSpec & { account?: string };
type KnownSession = Pick<SessionInfo, "path"> & Partial<Pick<SessionInfo, "agent" | "instance" | "account">>;

export function storedSessionKey(session: StoredSession): string {
  const account = session.account;
  return account && account !== `${session.agent}-default`
    ? `account:${JSON.stringify([session.path, session.agent, session.instance, account])}`
    : legacySessionKey(session);
}

function absolute(path: string): boolean {
  return path.startsWith("/") || /^[a-z]:[\\/]/i.test(path) || path.startsWith("\\\\");
}

function stripVerbatim(path: string): string {
  return /^\\\\\?\\[a-zA-Z]:/.test(path) ? path.slice(4) : path;
}

export function parseStoredSession(key: string): StoredSession | null {
  if (key.startsWith("account:")) {
    try {
      const row: unknown = JSON.parse(key.slice("account:".length));
      if (
        Array.isArray(row) && row.length === 4 && typeof row[0] === "string" && absolute(row[0]) &&
        typeof row[1] === "string" && /^[a-z0-9][a-z0-9_-]*$/i.test(row[1]) &&
        Number.isSafeInteger(row[2]) && row[2] >= 0 && row[2] <= 0xffffffff &&
        typeof row[3] === "string" && row[3] !== ""
      ) {
        return { path: stripVerbatim(row[0]), agent: row[1], instance: row[2], account: row[3] };
      }
    } catch { /* malformed preference */ }
    return null;
  }
  if (absolute(key)) return { path: stripVerbatim(key), agent: "claude", instance: 0 };
  const old = /^([a-z0-9][a-z0-9_-]*)#(\d+):(.+)$/i.exec(key);
  if (!old || !absolute(old[3])) return null;
  const instance = Number(old[2]);
  return Number.isSafeInteger(instance) && instance <= 0xffffffff
    ? { agent: old[1], instance, path: stripVerbatim(old[3]) }
    : null;
}

function accountOf(session: StoredSession): string | undefined {
  return session.account || (["claude", "codex", "gemini"].includes(session.agent) ? `${session.agent}-default` : undefined);
}

export function restoreAccount(session: StoredSession, layout?: Pick<Layout, "tileAccounts" | "projectAccounts">): string | undefined {
  return session.account || (session.agent === "claude"
    ? layout?.tileAccounts?.[legacySessionKey(session)] || layout?.projectAccounts?.[session.path]
    : undefined) || accountOf(session);
}

export function startupKeys(layout: Pick<Layout, "lanes" | "autostart" | "slept" | "hiddenProjects">): string[] {
  const slept = layout.slept ?? [];
  const hidden = layout.hiddenProjects ?? [];
  const inLanes = new Set(layout.lanes.flat());
  return [...new Set([...layout.lanes.flat(), ...layout.autostart])]
    .filter((key) => parseStoredSession(key) !== null)
    .filter((key) => {
      const session = parseStoredSession(key);
      if (!session) return false;
      if (hidden.some((path) => session.path === path || session.path.startsWith(`${path}/`) || session.path.startsWith(`${path}\\`))) {
        return false;
      }
      // A bare-path autostart entry (not an explicit open lane) skips the project when any session in it sleeps;
      // an open Claude instance-0 tile saved in `lanes` only skips when that exact tile is slept.
      if (key === session.path && !inLanes.has(key)) {
        return !slept.some((item) => item.path === session.path || item.path.startsWith(`${session.path}/`) || item.path.startsWith(`${session.path}\\`));
      }
      return !slept.some((item) => item.path === session.path && item.agent === session.agent && item.instance === session.instance);
    });
}

export function startupSessionExists(
  key: string, layout: Pick<Layout, "lanes" | "tileAccounts" | "projectAccounts">, live: readonly KnownSession[],
): boolean {
  const wanted = parseStoredSession(key);
  if (!wanted) return true;
  // A new bare-path autostart entry means "the project", not "add Claude
  // next to another running session". A saved tab or an old typed autostart
  // entry means this exact agent/account/instance.
  const mappedAccount = wanted.agent === "claude" && (layout.tileAccounts?.[legacySessionKey(wanted)] || layout.projectAccounts?.[wanted.path]);
  const account = restoreAccount(wanted, layout);
  const anyForPath = !mappedAccount && key === wanted.path && !layout.lanes.some((lane) => lane.includes(key));
  return live.some((s) => s.path === wanted.path && (anyForPath || (
    s.agent === wanted.agent && s.instance === wanted.instance &&
    (s.account || `${s.agent}-default`) === account &&
    (!wanted.account || s.account === wanted.account)
  )));
}

export function rememberTile(layout: Layout, session: SessionInfo, open: boolean, command?: string, oldSlug = session.slug): Partial<Layout> {
  const key = storedSessionKey(session);
  const legacy = legacySessionKey(session);
  const mapped = session.agent === "claude" && restoreAccount({ ...session, account: undefined }, layout) === accountOf(session);
  const existing = layout.lanes.map((lane) => lane.map((value) => mapped && value === legacy ? key : value));
  const position = existing.findIndex((lane) => lane.includes(key));
  const lanes = open
    ? position >= 0 ? existing : [[...(existing[0] ?? []), key], ...existing.slice(1)]
    : existing.map((lane) => lane.filter((value) => value !== key));
  const hidden = new Set(layout.hiddenSessionSlugs ?? []);
  if (open) {
    hidden.delete(oldSlug);
    hidden.delete(session.slug);
  } else {
    hidden.add(oldSlug);
  }
  return {
    lanes,
    hiddenSessionSlugs: [...hidden],
    ...(command && session.agent === "run" ? { runs: { ...layout.runs, [key]: command } } : {}),
  };
}

/** The layout after a session ended for good: it does not open with Desk, and is not one that only left the screen. */
export function closedTile(layout: Layout, session: SessionInfo): Partial<Layout> {
  const patch = rememberTile(layout, session, false);
  return { ...patch, hiddenSessionSlugs: patch.hiddenSessionSlugs?.filter((item) => item !== session.slug) };
}

/** The layout without what it kept for an older session with this slug: a new one starts visible and without a name. */
export function forgetOldSession(layout: Layout, slug: string): Partial<Layout> {
  const without = (list?: string[]) => list?.filter((item) => item !== slug);
  const cut = <T,>(map?: Record<string, T>) => map && Object.fromEntries(Object.entries(map).filter(([key]) => key !== slug));
  return {
    hiddenSessionSlugs: without(layout.hiddenSessionSlugs), pinned: without(layout.pinned), unread: without(layout.unread),
    muted: without(layout.muted), sessionOrder: without(layout.sessionOrder), lensesOff: without(layout.lensesOff), statuses: cut(layout.statuses), titles: cut(layout.titles) ?? {},
  };
}

/** The session ended and nothing of it was kept to open it again. */
export class SessionGone extends Error {
  constructor(slug: string) {
    super(`Session ${slug} is no longer available`);
    this.name = "SessionGone";
  }
}

/** Reattach a live session, or ask the backend to resume the same identity if it ended. */
export async function reopenTile(
  slug: string,
  saved: SessionInfo | undefined,
  live: readonly SessionInfo[],
  open: (session: SessionInfo) => Promise<string>,
): Promise<string> {
  const found = live.find((session) => session.slug === slug);
  if (found) return found.slug;
  if (!saved) throw new SessionGone(slug);
  return open(saved);
}
