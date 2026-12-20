// Pure mapping from desktop deskInfo + listSessions payloads to StartScreen card props.
// No React Native imports so vitest exercises this directly.

import type { RemoteDeskInfo, RemoteSession } from '@desk2/protocol';
import { formatString, type Messages } from './i18n';
import type { AvatarId, HomeStatItem } from './types';

export interface HomeComputerCard {
  name: string;
  connected: boolean;
  statusText: string;
  metaText: string;
}

export interface HomeResumeCard {
  avatar: AvatarId;
  title: string;
  subtitle: string;
  dot: 'emerald' | 'amber' | 'muted';
  disabled: boolean;
}

export interface MappedHomeCards {
  stats: HomeStatItem[];
  computer: HomeComputerCard;
  resume: HomeResumeCard;
}

export interface MapIrohHomeInput {
  deskInfo: RemoteDeskInfo | null;
  latencyMs: number | null;
  connected: boolean;
  sessions: readonly RemoteSession[];
  t: Messages;
}

const STATE_PRIORITY: Record<string, number> = {
  waiting: 4,
  working: 3,
  idle: 2,
  exited: 0,
};

function stateRank(state: RemoteSession['state']): number {
  return state ? (STATE_PRIORITY[state] ?? 1) : 1;
}

export function agentToAvatar(agent: string): AvatarId {
  if (agent === 'codex') return 'codex';
  if (agent === 'gemini') return 'gemini';
  if (agent === 'grok') return 'grok';
  if (agent === 'shell' || agent === 'run') return 'shell';
  if (agent === 'aider') return 'aider';
  if (agent === 'opencode') return 'opencode';
  return 'claude';
}

export function projectNameFromPath(path: string): string {
  const cleaned = path.replace(/[\\/]+$/, '');
  if (!cleaned) return '';
  const parts = cleaned.split(/[\\/]/);
  return parts[parts.length - 1] ?? '';
}

export function pickMostRecentSession(
  sessions: readonly RemoteSession[]
): RemoteSession | null {
  if (sessions.length === 0) return null;
  let best = sessions[0];
  for (let i = 1; i < sessions.length; i += 1) {
    const candidate = sessions[i];
    const bestTs = best.lastActiveTs ?? null;
    const candTs = candidate.lastActiveTs ?? null;
    if (bestTs !== null || candTs !== null) {
      const bVal = bestTs ?? -1;
      const cVal = candTs ?? -1;
      if (cVal > bVal) {
        best = candidate;
        continue;
      }
      if (cVal < bVal) {
        continue;
      }
    }
    if (stateRank(candidate.state) > stateRank(best.state)) {
      best = candidate;
    }
  }
  return best;
}

export function formatResumeSubtitle(session: RemoteSession): string {
  const project = projectNameFromPath(session.path) || session.slug;
  const branch = session.branch?.trim();
  if (branch) return `${project} · ${branch}`;
  const agent = session.agent.trim();
  if (agent) return `${project} · ${agent}`;
  return project;
}

export function mapDeskStats(
  stats: RemoteDeskInfo['stats'],
  t: Messages
): HomeStatItem[] {
  const unavailable = t.statUnavailable;
  return [
    {
      id: 'agents',
      num: stats ? String(stats.agentsLaunched) : unavailable,
      labelKey: 'statAgents',
    },
    {
      id: 'hours',
      num: stats ? `${stats.agentHours} h` : unavailable,
      labelKey: 'statHours',
    },
    {
      id: 'prs',
      num: stats ? String(stats.prsCreated) : unavailable,
      labelKey: 'statPrs',
    },
  ];
}

export function mapIrohHomeCards({
  deskInfo,
  latencyMs,
  connected,
  sessions,
  t,
}: MapIrohHomeInput): MappedHomeCards {
  const stats = mapDeskStats(deskInfo?.stats, t);

  const isConnected = connected && deskInfo !== null;
  const trimmedName = deskInfo?.name.trim() ?? '';
  const computer: HomeComputerCard = {
    name: trimmedName || t.computersFallbackName,
    connected: isConnected,
    statusText:
      connected && deskInfo !== null
        ? formatString(t.connectedMeta, {
            wt: deskInfo.worktrees,
            act: deskInfo.activeSessions,
          })
        : t.disconnectedMeta,
    metaText:
      isConnected && latencyMs !== null && Number.isFinite(latencyMs)
        ? formatString(t.routeIrohShort, { ms: Math.max(0, Math.round(latencyMs)) })
        : t.routeIroh,
  };

  const recent = pickMostRecentSession(sessions);
  const resume: HomeResumeCard = recent
    ? {
        avatar: agentToAvatar(recent.agent),
        title: recent.slug,
        subtitle: formatResumeSubtitle(recent),
        dot:
          recent.state === 'waiting'
            ? 'amber'
            : recent.state === 'working'
              ? 'emerald'
              : 'muted',
        disabled: false,
      }
    : {
        avatar: 'shell',
        title: t.resumeEmptyTitle,
        subtitle: t.resumeEmptySub,
        dot: 'muted',
        disabled: true,
      };

  return { stats, computer, resume };
}
