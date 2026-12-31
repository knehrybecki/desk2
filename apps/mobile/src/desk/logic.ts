import type { BotTrigger, DayGroup, PhoneComputer, PhoneInput, PhoneModels,PhonePlace, PhoneRights, PhoneSession, PhoneTalk, PhoneTurn, PhoneVoiceTalk, RemotePermissionRequest } from '@desk2/protocol';
import { conversationTime, dayGroup } from '@desk2/protocol';
import { describePermission } from '../permissionView';
import type { Words } from './words';

/** What a new phone asks for. Unlocking with the password is only for those who turn it on themselves. */
export const ALL_RIGHTS: PhoneRights = { sessions: true, approvals: true, screen: true, power: true, unlock: false, files: true };
export const RIGHT_NAMES = ['sessions', 'approvals', 'screen', 'power', 'files', 'unlock'] as const;

const AGENTS: Record<string, string> = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini', agy: 'Antigravity', antigravity: 'Antigravity', dot: 'Dot', grok: 'Grok', aider: 'Aider', opencode: 'OpenCode', 'mistral-vibe': 'Mistral Vibe' };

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

/** Why the phone shows no picture of this computer; null when it does. */
export function whyNoScreen(computer: PhoneComputer, w: Words): string | null {
  if (computer.screenLocked) return computer.unlocks === false ? w.lockedNoUnlock : w.macLocked;
  if (computer.locked) return w.deskLocked;
  if (!computer.rights.screen) return w.noScreenRight;
  if (computer.screenLimit === 'wayland') return w.waylandScreen;
  if (computer.seesScreen && computer.controls) return null;
  // Only macOS has permissions that the owner grants there.
  return computer.os === 'macos' ? w.noScreenPermission : w.noScreenSystem;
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
/** `depth`: how many sessions above it in the tree gave work to one another. */
export interface TreeRow extends SessionRow { depth: number }

const found = (query: string, texts: string[]) => {
  const wanted = query.trim().toLocaleLowerCase();
  return !wanted || texts.some((t) => t.toLocaleLowerCase().includes(wanted));
};
const stateWord = (state: PhoneSession['state'], w: Words) =>
  state === 'waiting' ? w.isWaiting : state === 'working' ? w.isWorking : state === 'exited' ? w.isClosed : w.isReady;

/** Sessions in the order of the computer. */
export function sessionRows(
  sessions: PhoneSession[], asks: RemotePermissionRequest[], fresh: ReadonlySet<string>, w: Words, query = '',
): SessionRow[] {
  return sessions.flatMap((session) => {
    const ask = asks.find((r) => r.slug === session.slug);
    const group: Group = ask || session.state === 'waiting' ? 'waiting' : session.state === 'working' ? 'working' : 'ready';
    const title = sessionTitle(session, w);
    const said = (ask && describePermission(ask).headline) || session.said || stateWord(ask ? 'waiting' : session.state, w);
    // Of a waiting one the question comes first: with the model it would be cut.
    const line = `${(group !== 'waiting' && session.uses) || agentName(session.agent, w)}, ${said}`;
    if (!found(query, [title, line, session.path, session.project?.name ?? '', session.branch ?? ''])) return [];
    return [{ session, group, title, line, fresh: group === 'ready' && fresh.has(session.slug) }];
  });
}

/** The second line of a row: the model (and the crown) or the agent, then how long ago it did something. */
export function metaOf({ session }: SessionRow, now: number, w: Words, locale: string): [string, string] {
  const what = [session.uses?.replace(/, /g, ' · ') || agentName(session.agent, w), session.manager ? w.manager : ''].filter(Boolean).join(' · ');
  return [what, session.lastActiveTs ? ago(session.lastActiveTs * 1000, now, w, locale) : ''];
}

/** Good morning, by the hour, as on the computer (`lib/greeting.ts`). */
export function greeting(now: Date, owner: string, w: Words): string {
  const hour = now.getHours();
  const text = hour >= 5 && hour < 11 ? w.greetings[0] : hour >= 11 && hour < 18 ? w.greetings[1] : w.greetings[2];
  return owner ? `${text}, ${owner}` : text;
}

/** One thing on the first screen that waits for the user. */
export interface Wait {
  id: string; kind: 'approval' | 'question'; title: string; text: string; code: string;
  /** `code` is all that a yes would allow, short enough to be shown whole. */
  whole: boolean;
  /** A session or a conversation to open; missing: the request opens by itself. */
  slug?: string;
  /** The request on the computer. `window`: its chat asks, not a hook. */
  request?: string; window?: boolean;
  /** Which computer asks, once the phone has more than one: the answer goes there and nowhere else. */
  from?: { node: string; name: string; os?: 'macos' | 'windows' | 'linux' };
  /** An agent rings there. The call itself opens once that computer is on the screen. */
  ring?: boolean;
  /** Who asks and in which project, for a card that stands far from its session. */
  agent?: string; place?: string;
}

const SHORT = { chars: 420, lines: 9 };
const fits = (code: string) => !!code && code.length <= SHORT.chars && code.split('\n').length <= SHORT.lines;

export function waits(rows: SessionRow[], requests: RemotePermissionRequest[], blocked: (r: RemotePermissionRequest) => boolean, w: Words): Wait[] {
  const sessions = rows.map((r) => r.session);
  const mine = rows.filter((r) => r.group === 'waiting').map((row): Wait => {
    const { slug, ask, said } = row.session;
    const request = requests.find((r) => r.slug === slug);
    const { agent, project, path, branch } = row.session;
    const base = { id: slug, slug, title: row.title, text: '', code: '', agent, place: [project?.name ?? folderName(path), branch && w.conv.branch(branch)].filter(Boolean).join(', ') };
    if (ask?.questions.length) return { ...base, kind: 'question', text: ask.questions[0].question, whole: false, request: ask.id, window: true };
    if (ask) return { ...base, kind: 'approval', text: ask.title, code: ask.text, whole: !ask.cut && fits(ask.text), request: ask.id, window: true };
    if (request) {
      const { full } = describePermission(request);
      return { ...base, kind: 'approval', code: full, whole: !blocked(request) && fits(full), request: request.id };
    }
    return { ...base, kind: 'question', text: said, whole: false };
  });
  const loose = requests.filter((r) => !inSession(sessions, requests, r)).map((r): Wait => {
    const { full } = describePermission(r);
    return { id: r.id, kind: 'approval', title: w.wants(agentName(r.agent || 'desk', w)), agent: r.agent || 'desk', text: '', code: full, whole: !blocked(r) && fits(full), request: r.id };
  });
  return [...mine, ...loose];
}

/** One row for each project with sessions: the session that needs the user, else one that works, else the newest. `told`: what waits stands above already, so the one that works comes first. */
export function liveProjects(all: Place[], told = false): { place: Place; branch: string; row: TreeRow }[] {
  const weight = { waiting: told ? 1 : 2, working: told ? 2 : 1, ready: 0 };
  return all.flatMap((place) => {
    const rows = place.branches.flatMap((b) => b.rows.map((row) => ({ place, branch: row.session.branch ?? b.name, row })));
    rows.sort((a, b) => weight[b.row.group] - weight[a.row.group] || (b.row.session.lastActiveTs ?? 0) - (a.row.session.lastActiveTs ?? 0));
    return rows.slice(0, 1);
  });
}

export interface AskRow { id: string; agent: string; title: string; line: string }

/** The question that the screen of its session shows: only the first one of a listed session. */
export const inSession = (sessions: PhoneSession[], asks: RemotePermissionRequest[], r: RemotePermissionRequest) =>
  sessions.some((s) => s.slug === r.slug) && asks.find((a) => a.slug === r.slug)?.id === r.id;

/** The other ones: of a chat, a bot, the voice, or the next of a session. Each one opens by itself. */
export function askRows(sessions: PhoneSession[], asks: RemotePermissionRequest[], w: Words): AskRow[] {
  return asks.filter((r) => !inSession(sessions, asks, r)).map((r) => {
    const agent = r.agent || 'desk';
    return { id: r.id, agent, title: w.wants(agentName(agent, w)), line: describePermission(r).headline };
  });
}

export interface Place {
  path: string; name: string; color: string; waiting: number;
  branches: { name: string; main?: boolean; rows: TreeRow[] }[];
}

// An older Desk does not say which project it is: then each folder is one.
const placeOf = ({ project, path }: PhoneSession) => project?.path ?? path;

/**
 * Project, then branch, then its sessions, like the list on the computer: a session that another one opened stands
 * under it, whichever copy of the project it works in. `known`: the list of the computer, with what has no session.
 */
export function places(rows: SessionRow[], known: PhonePlace[] = []): Place[] {
  const bySlug = new Map(rows.map((r) => [r.session.slug, r]));
  const above = (r: SessionRow) => {
    const parent = r.session.parent ? bySlug.get(r.session.parent) : undefined;
    return parent && placeOf(parent.session) === placeOf(r.session) ? parent : undefined;
  };
  // A slug can be used again, so two sessions may name each other: neither is then under the other.
  const nested = (r: SessionRow) => {
    const seen = new Set([r]);
    for (let up = above(r); up; up = above(up)) {
      if (seen.has(up)) return false;
      seen.add(up);
    }
    return seen.size > 1;
  };
  const tree = (row: SessionRow, depth: number): TreeRow[] => [
    { ...row, depth }, ...rows.filter((r) => above(r) === row && nested(r)).flatMap((r) => tree(r, depth + 1)),
  ];
  const out = new Map(known.map((p): [string, Place] => [p.path, { path: p.path, name: p.name, color: p.color, waiting: 0, branches: p.branches.map((b) => ({ ...b, rows: [] })) }]));
  for (const row of rows) {
    const { project, path, branch } = row.session;
    const at = placeOf(row.session);
    const place = out.get(at) ?? { path: at, name: project?.name ?? folderName(path), color: project?.color ?? '#6A6A72', waiting: 0, branches: [] };
    out.set(at, place);
    if (row.group === 'waiting') place.waiting += 1;
    if (nested(row)) continue;
    const at1 = place.branches.find((b) => b.name === (branch ?? ''));
    if (at1) at1.rows.push(...tree(row, 0));
    else place.branches.push({ name: branch ?? '', rows: tree(row, 0) });
  }
  return [...out.values()];
}

export interface TalkRow { talk: PhoneTalk; title: string; line: string }

export function talkRows(talks: PhoneTalk[], w: Words, query = ''): TalkRow[] {
  return talks.flatMap((talk) => {
    const title = talk.title || w.newTalk;
    const line = [agentName(talk.agent, w), talk.project, talk.state === 'idle' ? talk.said : stateWord(talk.state, w)].filter(Boolean).join(', ');
    return found(query, [title, line]) ? [{ talk, title, line }] : [];
  });
}

export interface VoiceRow { talk: PhoneVoiceTalk; title: string; line: string; time: string }
export interface VoiceDay { day: DayGroup; rows: VoiceRow[] }

export const voiceTitle = (talk: PhoneVoiceTalk, w: Words): string => talk.title || w.voice.untitled;

/** "6 min · 14 czynności" of a live session; "" when nobody wrote it down. */
function voiceWork({ ms, actions }: PhoneVoiceTalk, w: Words): string {
  if (ms === undefined && actions === undefined) return '';
  if (!actions && (ms ?? 0) < 30_000) return w.voice.atOnce;
  return w.voice.work(Math.max(1, Math.round((ms ?? 0) / 60_000)), actions ?? 0);
}

/** The conversations held by voice under the days on which they ended, newest first, as in Głos on the computer. */
export function voiceDays(talks: PhoneVoiceTalk[], now: number, w: Words, query = ''): VoiceDay[] {
  const rows = talks.flatMap((talk): VoiceRow[] => {
    const title = voiceTitle(talk, w);
    const line = talk.state === 'waiting' ? w.isWaiting : talk.screen ? [w.voice.screen, voiceWork(talk, w)].filter(Boolean).join(' · ') : talk.said && talk.byMe ? w.voice.me(talk.said) : talk.said;
    return found(query, [title, talk.said, line]) ? [{ talk, title, line, time: conversationTime(talk.at, now) }] : [];
  });
  return (['today', 'yesterday', 'week', 'older'] as const)
    .map((day) => ({ day, rows: rows.filter(({ talk }) => dayGroup(talk.at, now) === day) })).filter((d) => d.rows.length);
}

/** What a slug is: a session has no ":" in it. */
export type Kind = 'session' | 'talk' | 'bot' | 'team' | 'dot';
export const NEW_TALK = 'talk:';
export const kindOf = (slug: string): Kind => (/^(talk|bot|team|dot):/.exec(slug)?.[1] as Kind | undefined) ?? 'session';

const DAILY = /^(\d{1,2}) (\d{1,2}) \* \* (\*|[0-7](?:[-,][0-7])*)$/;

/** Hour and days (1 = Monday, 7 = Sunday) of a schedule that the phone can show; null: something else. */
export function readCron(cron: string): { time: string; days: number[] } | null {
  const m = DAILY.exec(cron.trim());
  if (!m || +m[1] > 59 || +m[2] > 23) return null;
  const days = m[3] === '*' ? [1, 2, 3, 4, 5, 6, 7] : m[3].split(',').flatMap((part) => {
    const [from, to = from] = part.split('-').map(Number);
    return Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i || 7);
  });
  return days.length ? { time: `${m[2]}:${m[1].padStart(2, '0')}`, days: [...new Set(days)].sort() } : null;
}

/** Null when the hour is not one. */
export function writeCron(time: string, days: number[]): string | null {
  const m = /^(\d{1,2})[:.](\d{2})$/.exec(time.trim());
  if (!m || +m[1] > 23 || +m[2] > 59 || !days.length) return null;
  const all = [...new Set(days)].sort();
  const part = all.length === 7 ? '*' : all.join() === '1,2,3,4,5' ? '1-5' : all.map((d) => d % 7).sort().join(',');
  return `${+m[2]} ${+m[1]} * * ${part}`;
}

export function whenText(when: BotTrigger, w: Words): string {
  if (when.kind !== 'schedule') return w.triggers[when.kind];
  if (when.cron.trim() === '0 * * * *') return w.hourly;
  const at = readCron(when.cron);
  if (!at) return when.cron;
  if (at.days.length === 7) return w.dailyAt(at.time);
  if (at.days.join() === '1,2,3,4,5') return w.weekdaysAt(at.time);
  return `${at.days.map((d) => w.days[d - 1]).join(', ')}, ${at.time}`;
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
  if (!m) return big((model ?? '').replace(/^gpt-/, 'GPT-'));
  return `${big(m[1])} ${m[2]}${m[3] ? `.${m[3]}` : ''}`;
}

export const big = (text: string) => text.charAt(0).toLocaleUpperCase() + text.slice(1);

/** What Claude in a terminal can change to: it takes `/model` with a short name, and `/effort`. Other agents: nothing. */
export function terminalModels(agent: string, model: string, effort: string, unknown: string): PhoneModels {
  if (agent !== 'claude') return { agent, model, effort: '', agents: [] };
  const efforts = ['low', 'medium', 'high', 'xhigh', 'max'];
  const short = ['opus', 'sonnet', 'haiku'];
  const on = short.find((id) => model.toLowerCase().includes(id));
  const models = short.map((id) => ({ id, name: id === on ? modelName(model) : big(id), efforts }));
  // Another model, or not known yet: before the first answer there is no record of it.
  if (!on) models.unshift({ id: model || 'default', name: modelName(model) || unknown, efforts });
  return { agent, model: on ?? (model || 'default'), effort, agents: [{ id: agent, name: 'Claude', models }] };
}

/** The effort that goes with a model: the one of now, if that model has it. */
export const effortFor = (efforts: string[], now: string) => (efforts.includes(now) ? now : efforts.includes('high') ? 'high' : efforts.at(-1) ?? '');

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
