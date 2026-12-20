import type { DeskDemoMetadata, RemoteDeskInfo, RemoteSession } from './transport';
import type { AvatarId, HostRouteDisplay, NotificationItem, ProjectGroup } from './types';

/** Empty is distinct from a fixture: desk/1 has no models, Git or usage endpoint. */
export function emptyMetadata(): DeskDemoMetadata {
  return {
    hosts: [], models: [], permOptions: [], projects: [], enrichedSessions: [], sessionTabs: [],
    bots: [], workedTools: [], initialFiles: [], termSeed: [], termHistory: [], callScriptPl: [],
    callScriptEn: [], notifications: [], quickInserts: [], permissionMeta: {}, homeStats: [],
    usageRows: [], accountUsage: [],
  };
}

function avatar(agent: string): AvatarId {
  return ['claude', 'codex', 'gemini', 'grok', 'aider', 'opencode', 'shell'].includes(agent)
    ? agent as AvatarId : 'shell';
}

/** Group only known session paths; do not infer a repository root or a model name. */
export function liveMetadata(
  sessions: RemoteSession[], info: RemoteDeskInfo | null, node: string,
): DeskDemoMetadata {
  const m = emptyMetadata();
  m.hosts = [{
    id: node, nodeId: node, name: info?.name || 'Desk', lanIp: '', lanNote: '', lanMs: 0,
    tunnelHost: '', tunnelMs: 0, alwaysTunnel: false,
    worktreesCount: info?.worktrees ?? 0, activeCount: info?.activeSessions ?? 0,
  }];
  const groups = new Map<string, ProjectGroup>();
  sessions.forEach((s, tab) => {
    const name = s.path.replace(/\\/g, '/').replace(/\/$/, '').split('/').pop() || s.path;
    const av = avatar(s.agent);
    const dot = s.state === 'working' ? 'emerald' : s.state === 'waiting' ? 'amber' : 'muted';
    m.enrichedSessions.push({
      ...s, project: s.path, worktree: name, branch: s.branch ?? '', titlePl: s.slug,
      titleEn: s.slug, model: '', agePl: '', ageEn: '', tabIndex: tab,
    });
    m.sessionTabs.push({
      slug: s.slug, label: s.slug, av,
      kind: s.agent === 'shell' ? 'terminal' : s.agent === 'codex' ? 'codex' : 'claude',
    });
    let group = groups.get(s.path);
    if (!group) {
      group = { name: s.path, worktrees: [{ name, branch: s.branch ?? '', selected: false, dot, tabCount: 0, sessions: [] }] };
      groups.set(s.path, group);
    }
    const wt = group.worktrees[0];
    wt.tabCount += 1;
    wt.sessions.push({ slug: s.slug, av, titlePl: s.slug, titleEn: s.slug, model: '', dot, agePl: '', ageEn: '', tab });
  });
  m.projects = [...groups.values()];
  return m;
}

/** RPC latency is measurable; its underlying direct/relay path is not exposed to JS. */
export function liveRoute(latencyMs: number | null, connected: boolean): HostRouteDisplay {
  const lat = connected && latencyMs !== null ? latencyMs + ' ms' : '-';
  return {
    isLan: false, isTunnel: false, kind: 'unknown', latencyMs: latencyMs ?? 0,
    full: 'iroh', short: 'iroh', lat, sheetDesc: 'iroh',
  };
}

/** Compare local calendar dates, not a 24-hour duration (DST and midnight differ). */
export function notificationDay(when: Date, now = new Date()): NotificationItem['group'] {
  if (when.toDateString() === now.toDateString()) return 'today';
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  return when.toDateString() === yesterday.toDateString() ? 'yesterday' : 'other';
}
