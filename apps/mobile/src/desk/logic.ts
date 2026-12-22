import type { PhoneInput, PhoneRights, PhoneSession, PhoneTurn, RemotePermissionRequest } from '@desk2/protocol';
import { describePermission } from '../permissionView';
import type { Words } from './words';

/** What a new phone asks for. Unlocking with the password is only for those who turn it on themselves. */
export const ALL_RIGHTS: PhoneRights = { sessions: true, approvals: true, screen: true, power: true, unlock: false, files: true };
export const RIGHT_NAMES = ['sessions', 'approvals', 'screen', 'power', 'files', 'unlock'] as const;

const AGENTS: Record<string, string> = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini', agy: 'Antigravity', grok: 'Grok', aider: 'Aider', opencode: 'OpenCode' };

export const isShell = (agent: string) => agent === 'shell' || agent === 'terminal';

export function agentName(agent: string, w: Words): string {
  return isShell(agent) ? w.terminal : AGENTS[agent] ?? agent.charAt(0).toUpperCase() + agent.slice(1);
}

export function folderName(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/+$/, '').split('/').pop() || path;
}

export function sessionTitle(s: PhoneSession, w: Words): string {
  return s.title || (isShell(s.agent) ? w.terminal : `${agentName(s.agent, w)}, ${folderName(s.path)}`);
}

/** "teraz", "5 min", "3 h", "wczoraj", then the date. Unix ms. */
export function ago(then: number, now: number, w: Words, locale: string): string {
  const minutes = Math.floor((now - then) / 60_000);
  if (minutes < 1) return w.now;
  if (minutes < 60) return w.minutes(minutes);
  const day = (t: number) => new Date(new Date(t).toDateString()).getTime();
  const days = Math.round((day(now) - day(then)) / 86_400_000);
  if (days === 0) return w.hours(Math.floor(minutes / 60));
  if (days === 1) return w.yesterday;
  return new Date(then).toLocaleDateString(locale === 'en' ? 'en-GB' : 'pl-PL', { day: 'numeric', month: 'short' });
}

/** "2 min 14 s" of work. */
export function lasted(ms: number, w: Words): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 60) return w.seconds(seconds);
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return seconds % 60 ? `${w.minutes(minutes)} ${w.seconds(seconds % 60)}` : w.minutes(minutes);
  return minutes % 60 ? `${w.hours(Math.floor(minutes / 60))} ${w.minutes(minutes % 60)}` : w.hours(Math.floor(minutes / 60));
}

export type Group = 'waiting' | 'working' | 'ready';
export interface SessionRow {
  session: PhoneSession;
  group: Group;
  title: string;
  line: string;
  /** Finished since the user last looked at it. */
  fresh: boolean;
}

export function sessionRows(
  sessions: PhoneSession[], asks: RemotePermissionRequest[], fresh: ReadonlySet<string>, w: Words, query = '',
): Record<Group, SessionRow[]> {
  const out: Record<Group, SessionRow[]> = { waiting: [], working: [], ready: [] };
  const wanted = query.trim().toLocaleLowerCase();
  for (const session of sessions) {
    const ask = asks.find((r) => r.slug === session.slug);
    const group: Group = ask || session.state === 'waiting' ? 'waiting' : session.state === 'working' ? 'working' : 'ready';
    const title = sessionTitle(session, w);
    const plain = group === 'waiting' ? w.isWaiting : group === 'working' ? w.isWorking : session.state === 'exited' ? w.isClosed : w.isReady;
    const line = (ask && describePermission(ask).headline) || session.said || plain;
    if (wanted && ![title, line, session.path, session.agent].some((v) => v.toLocaleLowerCase().includes(wanted))) continue;
    out[group].push({ session, group, title, line, fresh: group === 'ready' && fresh.has(session.slug) });
  }
  for (const rows of Object.values(out)) rows.sort((a, b) => (b.session.lastActiveTs ?? 0) - (a.session.lastActiveTs ?? 0));
  return out;
}

/** Slugs that went from working to a rest between two readings. */
export function finished(before: PhoneSession[], after: PhoneSession[]): string[] {
  const busy = new Set(before.filter((s) => s.state === 'working').map((s) => s.slug));
  return after.filter((s) => busy.has(s.slug) && (s.state === 'idle' || s.state === 'exited')).map((s) => s.slug);
}

export interface Changes { count: number; added: number; removed: number; first: string }

export function changes(files: PhoneTurn['files']): Changes | null {
  const paths = [...new Set(files.map((f) => f.path))];
  if (!paths.length) return null;
  const sum = (key: 'added' | 'removed') => files.reduce((n, f) => n + f[key], 0);
  return { count: paths.length, added: sum('added'), removed: sum('removed'), first: folderName(paths[0]) };
}

/** Every file that the agent changed, once, with the lines of all its changes. */
export function allFiles(turns: PhoneTurn[]): PhoneTurn['files'] {
  const files = new Map<string, PhoneTurn['files'][number]>();
  for (const f of turns.flatMap((t) => t.files)) {
    const known = files.get(f.path);
    files.set(f.path, known
      ? { path: f.path, added: known.added + f.added, removed: known.removed + f.removed, lines: [...known.lines, ...f.lines] }
      : f);
  }
  return [...files.values()];
}

/** `claude-opus-5-6` as "Opus 5.6"; anything else as it is. */
export function modelName(model: string | null): string {
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?(?:\[.*\])?$/.exec(model ?? '');
  if (!m) return (model ?? '').replace(/^gpt-/, 'GPT-');
  return `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ''}`;
}

const COMBO: Record<string, string> = { Escape: 'escape', Tab: 'tab', Command: 'cmd', Option: 'alt', Control: 'ctrl', Shift: 'shift' };

/** What a changed text field means for the computer: letters taken back, then letters typed. */
export function typed(before: string, after: string, held: string[]): PhoneInput[] {
  const a = [...before], b = [...after];
  let same = 0;
  while (same < a.length && same < b.length && a[same] === b[same]) same += 1;
  const events: PhoneInput[] = Array.from({ length: a.length - same }, () => ({ kind: 'keys', combo: 'backspace' }));
  const added = b.slice(same).join('');
  if (!added) return events;
  // With ⌘ held a letter is a shortcut, not text.
  if (held.some((k) => k !== 'Shift')) {
    return [...events, ...b.slice(same).filter((c) => /^[a-z0-9]$/i.test(c)).map((c): PhoneInput => ({ kind: 'keys', combo: combo(held, c.toLowerCase()) }))];
  }
  return [...events, { kind: 'type', text: held.includes('Shift') ? added.toLocaleUpperCase() : added }];
}

export const combo = (held: string[], key: string) => [...held.map((k) => COMBO[k]), COMBO[key] ?? key].join('+');

/** Joins movements that wait for the previous request, so a slow network does not lag behind the finger. */
export function squeeze(events: PhoneInput[]): PhoneInput[] {
  const out: PhoneInput[] = [];
  for (const e of events) {
    const last = out[out.length - 1];
    if (last && (e.kind === 'move' || e.kind === 'scroll') && last.kind === e.kind) out[out.length - 1] = { kind: e.kind, dx: last.dx + e.dx, dy: last.dy + e.dy };
    else if (last && e.kind === 'type' && last.kind === 'type') out[out.length - 1] = { kind: 'type', text: last.text + e.text };
    else out.push(e);
  }
  return out;
}

/** A finger covers a phone, the pointer a whole desk: fast movements go further. */
export function pointerStep(d: number, speed: number): number {
  return d * Math.min(4, 1.2 + speed * 1.6);
}

/** What two fingers do: `spread` is how much their distance changed, `moved` how far both went together. */
export function twoFingers(spread: number, moved: number): 'zoom' | 'scroll' | null {
  if (spread > 12 && spread > moved) return 'zoom';
  return moved > 8 ? 'scroll' : null;
}

/** The part of the screen that is shown: its left top corner as a share of the whole screen. */
export interface View { zoom: number; x: number; y: number }
export const MAX_ZOOM = 5;
/** How close to the edge of the shown part the pointer may come, as a share of that part. */
const EDGE = 0.2;

/** The next part to show: zooming keeps the pointer in its place, and near the edge the picture follows it. */
export function look(view: View, zoom: number, at: { x: number; y: number } | null): View {
  const size = 1 / zoom;
  const along = (from: number, to: number | null) => {
    const still = to ?? from + 0.5 / view.zoom;
    let start = still - (still - from) * (view.zoom / zoom);
    if (to !== null) start = Math.max(to - (1 - EDGE) * size, Math.min(to - EDGE * size, start));
    return Math.max(0, Math.min(1 - size, start));
  };
  return { zoom, x: along(view.x, at && at.x), y: along(view.y, at && at.y) };
}

/** Pictures of the screen on top of each other, so the old one stays until the new one can be drawn. */
export interface Layers<F> { shown: F | null; coming: F | null; after: F | null }
export const NO_LAYERS: Layers<never> = { shown: null, coming: null, after: null };

/** A picture that is still being read is not replaced: with a fast stream none would ever be ready. */
export function nextFrame<F>(l: Layers<F>, frame: F): Layers<F> {
  return l.coming ? { ...l, after: frame } : { ...l, coming: frame };
}

export function frameReady<F extends { n: number }>(l: Layers<F>, n: number, ok: boolean): Layers<F> {
  if (l.coming?.n !== n) return l;
  return { shown: ok ? l.coming : l.shown, coming: l.after, after: null };
}

/** Bytes of a picture or a file as base64, without a native helper. */
export function toBase64(bytes: Uint8Array): string {
  let text = '';
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(text);
}

/** A branch for "new copy": from the task, else from the time. */
export function branchName(task: string, now: Date): string {
  const slug = task.toLocaleLowerCase().replace(/ł/g, 'l').normalize('NFD').replace(/[^a-z0-9]+/g, (m) => (/^[\u0300-\u036f]+$/.test(m) ? '' : '-'));
  const short = slug.split('-').filter(Boolean).slice(0, 5).join('-').slice(0, 40);
  const two = (n: number) => String(n).padStart(2, '0');
  return `telefon/${short || 'sesja'}-${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}`;
}
