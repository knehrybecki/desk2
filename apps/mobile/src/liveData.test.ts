import { describe, expect, it } from 'vitest';
import { emptyMetadata, liveMetadata, liveRoute } from './liveData';

describe('live phone data', () => {
  it('derives every project and tab from the current desktop without inventing a branch or model', () => {
    const m = liveMetadata([
      { slug: 'first', path: 'C:\\work\\Firma', agent: 'codex', instance: 0, state: 'working' },
      { slug: 'second', path: 'C:\\work\\Firma', agent: 'shell', instance: 1, state: 'idle', branch: 'fix/one' },
    ], { name: 'Komputer firmy', os: 'windows', worktrees: 1, activeSessions: 1 }, 'node');
    expect(m.hosts.map(h => h.name)).toEqual(['Komputer firmy']);
    expect(m.enrichedSessions.map(s => s.tabIndex)).toEqual([0, 1]);
    expect(m.enrichedSessions[0].branch).toBe('');
    expect(m.enrichedSessions[0].model).toBe('');
    expect(m.enrichedSessions[0].agePl).toBe('');
    expect(m.sessionTabs.map(s => s.slug)).toEqual(['first', 'second']);
    expect(m.sessionTabs[1].kind).toBe('terminal');
    expect(m.projects[0].worktrees[0].sessions.map(s => s.slug)).toEqual(['first', 'second']);
    expect(m.bots).toEqual([]);
    expect(m.usageRows).toEqual([]);
    expect(m.initialFiles).toEqual([]);
    expect(m.models).toEqual([]);
  });
  it('renders an empty unavailable desktop without any sample host/session', () => {
    const m = liveMetadata([], null, 'saved-node');
    expect(m.projects).toEqual([]);
    expect(m.sessionTabs).toEqual([]);
    expect(m.hosts[0].nodeId).toBe('saved-node');
    expect(JSON.stringify(m)).not.toMatch(/acme|webhook|Adam|MacBook Pro/);
    const a = emptyMetadata();
    a.projects.push({name:'one',worktrees:[]});
    expect(emptyMetadata().projects).toEqual([]);
  });
  it('does not pretend to know LAN vs relay or a latency when unavailable', () => {
    expect(liveRoute(null, false).kind).toBe('unknown');
    expect(liveRoute(null, false).lat).toBe('-');
    expect(liveRoute(17, true).lat).toBe('17 ms');
  });
});

it('keeps older notifications distinct from yesterday across midnight', async () => {
  const {notificationDay} = await import('./liveData');
  const now=new Date(2026,11,20,0,10);
  expect(notificationDay(new Date(2026,11,20,0,1),now)).toBe('today');
  expect(notificationDay(new Date(2026,11,19,23,59),now)).toBe('yesterday');
  expect(notificationDay(new Date(2026,11,18,23,59),now)).toBe('other');
});
