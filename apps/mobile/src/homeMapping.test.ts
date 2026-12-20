import type { RemoteDeskInfo, RemoteSession } from '@desk2/protocol';
import { describe, expect, it } from 'vitest';
import {
  agentToAvatar,
  formatResumeSubtitle,
  mapDeskStats,
  mapIrohHomeCards,
  pickMostRecentSession,
  projectNameFromPath,
} from './homeMapping';
import { en } from './i18n/en';
import { pl } from './i18n/pl';
import { MockTransport } from './mockTransport';

function makeSession(overrides: Partial<RemoteSession> = {}): RemoteSession {
  return {
    slug: 'app-1234',
    path: '/Users/dev/projects/acme-crm',
    agent: 'claude',
    instance: 0,
    state: 'idle',
    ...overrides,
  };
}

const DESK_INFO: RemoteDeskInfo = {
  name: 'Adams-Studio',
  os: 'macos',
  worktrees: 4,
  activeSessions: 2,
};

describe('mapDeskStats', () => {
  it('shows dashes when stats are absent', () => {
    expect(mapDeskStats(undefined, en)).toEqual([
      { id: 'agents', num: '—', labelKey: 'statAgents' },
      { id: 'hours', num: '—', labelKey: 'statHours' },
      { id: 'prs', num: '—', labelKey: 'statPrs' },
    ]);
  });

  it('formats real counters when stats are present', () => {
    expect(
      mapDeskStats({ agentsLaunched: 128, agentHours: 41, prsCreated: 23 }, en)
    ).toEqual([
      { id: 'agents', num: '128', labelKey: 'statAgents' },
      { id: 'hours', num: '41 h', labelKey: 'statHours' },
      { id: 'prs', num: '23', labelKey: 'statPrs' },
    ]);
  });
});

describe('projectNameFromPath and formatResumeSubtitle', () => {
  it('handles POSIX paths, Windows paths, and trailing slashes', () => {
    expect(projectNameFromPath('/Users/k/projects/acme-crm')).toBe('acme-crm');
    expect(projectNameFromPath('/Users/k/projects/acme-crm/')).toBe('acme-crm');
    expect(projectNameFromPath('C:\\work\\shop-api\\')).toBe('shop-api');
    expect(projectNameFromPath('')).toBe('');
  });

  it('prefers branch over agent when branch is present', () => {
    expect(
      formatResumeSubtitle(
        makeSession({ path: '/p/acme-crm', branch: 'fix/webhook-retry', agent: 'claude' })
      )
    ).toBe('acme-crm · fix/webhook-retry');
    expect(
      formatResumeSubtitle(
        makeSession({ path: '/p/shop-api', branch: null, agent: 'codex' })
      )
    ).toBe('shop-api · codex');
    expect(
      formatResumeSubtitle(
        makeSession({ path: '/p/shop-api', branch: '  ', agent: '' })
      )
    ).toBe('shop-api');
  });
});

describe('pickMostRecentSession', () => {
  it('returns null for an empty list', () => {
    expect(pickMostRecentSession([])).toBeNull();
  });

  it('picks the session with the newest lastActiveTs regardless of state', () => {
    const older = makeSession({ slug: 'old', state: 'waiting', lastActiveTs: 100 });
    const newer = makeSession({ slug: 'new', state: 'idle', lastActiveTs: 200 });
    expect(pickMostRecentSession([older, newer])).toBe(newer);
  });

  it('treats timestamp 0 as newer than missing timestamp', () => {
    const noTs = makeSession({ slug: 'none', state: 'waiting', lastActiveTs: null });
    const zeroTs = makeSession({ slug: 'zero', state: 'working', lastActiveTs: 0 });
    expect(pickMostRecentSession([noTs, zeroTs])).toBe(zeroTs);
  });

  it('breaks missing or tied timestamps by state priority', () => {
    const exited = makeSession({ slug: 'exited', state: 'exited' });
    const idle = makeSession({ slug: 'idle', state: 'idle' });
    const working = makeSession({ slug: 'working', state: 'working' });
    const waiting = makeSession({ slug: 'waiting', state: 'waiting' });
    expect(pickMostRecentSession([exited, idle, working, waiting])).toBe(waiting);
    expect(pickMostRecentSession([exited, idle, working])).toBe(working);
    expect(pickMostRecentSession([exited, idle])).toBe(idle);
  });
});

describe('mapIrohHomeCards', () => {
  it('maps connected deskInfo without stats and most recent session in English', () => {
    const sessions: RemoteSession[] = [
      makeSession({
        slug: 'docs-1',
        path: '/Users/dev/docs',
        agent: 'claude',
        state: 'idle',
        branch: 'main',
        lastActiveTs: 100,
      }),
      makeSession({
        slug: 'crm-2',
        path: '/Users/dev/acme-crm',
        agent: 'codex',
        state: 'waiting',
        branch: 'feat/iroh-home',
        lastActiveTs: 250,
      }),
    ];

    const mapped = mapIrohHomeCards({
      deskInfo: DESK_INFO,
      latencyMs: 14.6,
      connected: true,
      sessions,
      t: en,
    });

    expect(mapped.stats.map((s) => s.num)).toEqual(['—', '—', '—']);
    expect(mapped.computer).toEqual({
      name: 'Adams-Studio',
      connected: true,
      statusText: 'Connected · 4 worktrees · 2 active',
      metaText: 'iroh · 15 ms',
    });
    expect(mapped.resume).toEqual({
      avatar: 'codex',
      title: 'crm-2',
      subtitle: 'acme-crm · feat/iroh-home',
      dot: 'amber',
      disabled: false,
    });
  });

  it('uses Polish strings and handles missing stats, latency, and empty sessions', () => {
    const mapped = mapIrohHomeCards({
      deskInfo: { ...DESK_INFO, name: '   ' },
      latencyMs: null,
      connected: true,
      sessions: [],
      t: pl,
    });

    expect(mapped.stats.map((s) => s.num)).toEqual(['—', '—', '—']);
    expect(mapped.computer).toEqual({
      name: 'Desk',
      connected: true,
      statusText: 'Połączony · 4 worktree · 2 aktywne',
      metaText: 'iroh',
    });
    expect(mapped.resume).toEqual({
      avatar: 'shell',
      title: 'Brak aktywnych sesji',
      subtitle: 'Uruchom sesję na komputerze',
      dot: 'muted',
      disabled: true,
    });
  });

  it('maps real stats and clamps negative latency to 0 ms', () => {
    const mapped = mapIrohHomeCards({
      deskInfo: {
        ...DESK_INFO,
        stats: { agentsLaunched: 9, agentHours: 3, prsCreated: 1 },
      },
      latencyMs: -4,
      connected: true,
      sessions: [makeSession({ slug: 's1', path: '/p/repo', agent: 'gemini', state: 'working' })],
      t: en,
    });

    expect(mapped.stats.map((s) => s.num)).toEqual(['9', '3 h', '1']);
    expect(mapped.computer.metaText).toBe('iroh · 0 ms');
    expect(mapped.resume.dot).toBe('emerald');
    expect(mapped.resume.avatar).toBe('gemini');
  });

  it('renders disconnected card when deskInfo is missing or connection dropped', () => {
    const mapped = mapIrohHomeCards({
      deskInfo: null,
      latencyMs: 12,
      connected: false,
      sessions: [],
      t: en,
    });

    expect(mapped.computer).toEqual({
      name: 'Desk',
      connected: false,
      statusText: 'Disconnected',
      metaText: 'iroh',
    });
    expect(mapped.stats.map((s) => s.num)).toEqual(['—', '—', '—']);
  });
});

describe('agentToAvatar', () => {
  it('maps known agents and defaults unknown ids to claude', () => {
    expect(agentToAvatar('codex')).toBe('codex');
    expect(agentToAvatar('gemini')).toBe('gemini');
    expect(agentToAvatar('grok')).toBe('grok');
    expect(agentToAvatar('shell')).toBe('shell');
    expect(agentToAvatar('run')).toBe('shell');
    expect(agentToAvatar('aider')).toBe('aider');
    expect(agentToAvatar('opencode')).toBe('opencode');
    expect(agentToAvatar('custom-agent')).toBe('claude');
  });
});

describe('MockTransport.getDeskInfo', () => {
  it('returns the existing demo host and stats values', async () => {
    const transport = new MockTransport();
    expect(await transport.getDeskInfo()).toEqual({
      info: {
        name: 'MacBook Pro',
        os: 'macos',
        worktrees: 5,
        activeSessions: 3,
        stats: {
          agentsLaunched: 128,
          agentHours: 41,
          prsCreated: 23,
        },
      },
      latencyMs: 4,
    });
  });
});
