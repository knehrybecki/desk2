import { useCallback, useEffect, useRef, useState } from 'react';
import type { PhoneComputer, PhoneOverview, PhoneSwarms, PhoneTalk, PhoneUsage, RemotePendingCall, RemotePermissionRequest } from '@desk2/protocol';
import { DeskRemoteError, type IrohTransport } from '../irohTransport';
import { approvalBlock } from '../permissionView';
import type { SavedHost } from '../pairingStore';
import { agentName, sessionRows, talkRows, waits, type SessionRow, type TalkRow, type Wait } from './logic';
import { loadComputer, saveComputer, type LastComputer } from './memory';
import { swarmWaits, swarmWords } from './swarmLogic';
import type { Words } from './words';

/** An agent in a terminal waits 55 s for a yes, so a look more rare than this would come too late. */
const LOOK_MS = 15_000;
/** After this many looks without an answer the computer is off: it is looked for more rarely. */
const [GIVE_UP, REST_MS] = [3, 60_000];
const NONE: never[] = [];

/** What waits for the owner on one computer, in the order of its first screen. */
export function waitingOf(rows: SessionRow[], asks: RemotePermissionRequest[], talks: TalkRow[], runs: PhoneSwarms['runs'], usage: PhoneUsage[], seconds: number, w: Words, locale: string): Wait[] {
  const told = [
    ...waits(rows, asks, (r) => !!approvalBlock(r, seconds), w),
    ...talks.filter((r) => r.talk.state === 'waiting').map((r): Wait => ({ id: r.talk.id, slug: r.talk.id, kind: 'question', title: r.title, text: r.talk.said, code: '', whole: false })),
  ];
  return [...told, ...swarmWaits(runs, told, swarmWords(locale, w, usage), seconds * 1000)];
}

export type Os = PhoneComputer['os'];
/** Which computer a request belongs to. Shown wherever it may be allowed, and the answer goes only there. */
export interface From { node: string; name: string; os?: Os }

export interface OtherNews {
  /** Null: not known yet. */
  online: boolean | null;
  working: number; waits: Wait[];
  last: LastComputer | null;
}
const NOTHING: OtherNews = { online: null, working: 0, waits: NONE, last: null };
export interface Computer { host: SavedHost; transport: IrohTransport }

const unreachable = (e: unknown) => e instanceof DeskRemoteError && (e.code === 'unreachable' || e.code === 'timeout');
/** An older Desk, or a right that this phone does not have: then there is nothing of this kind, and the rest still counts. */
const orNone = <T,>(none: T) => (e: unknown): T => { if (unreachable(e)) throw e; return none; };

/** One light look: who works and who waits. Nothing of the conversations comes this way, and an older Desk answers it too. */
export async function look({ transport }: Computer, w: Words, locale: string, now = Date.now()): Promise<Pick<OtherNews, 'working' | 'waits'>> {
  const { sessions } = await transport.act<PhoneOverview>({ kind: 'overview' }).catch(orNone<PhoneOverview>({ sessions: [] }));
  const [rings, asks, talks, runs] = await Promise.all([
    transport.pendingCalls().catch(orNone<RemotePendingCall[]>(NONE)),
    transport.listPermissions().catch(orNone<RemotePermissionRequest[]>(NONE)),
    transport.act<{ talks: PhoneTalk[] }>({ kind: 'talks' }).then((r) => r.talks ?? NONE).catch(orNone<PhoneTalk[]>(NONE)),
    transport.act<Partial<PhoneSwarms>>({ kind: 'swarms' }).then((r) => r.runs ?? NONE).catch(orNone<PhoneSwarms['runs']>(NONE)),
  ]);
  const rows = sessionRows(sessions, asks, new Set(), w);
  // A call waits a minute, so it stands before the rest.
  const calls = rings.map((r): Wait => ({ id: `ring:${r.id}`, kind: 'question', ring: true, title: r.title || agentName(r.agent, w), text: r.reason, code: '', whole: false, agent: r.agent }));
  return { working: rows.filter((r) => r.group === 'working').length, waits: [...calls, ...waitingOf(rows, asks, talkRows(talks, w), runs, NONE, Math.floor(now / 1000), w, locale)] };
}

/** The computers that are not on the screen, looked at while the app is. `on` is off where the connection has other work. */
export function useOthers(all: Computer[], at: string | null, on: boolean, w: Words, locale: string) {
  const others = all.filter((c) => c.host.node !== at);
  const [news, setNews] = useState<Record<string, OtherNews>>({});
  const live = useRef({ others, w, locale });
  live.current = { others, w, locale };
  const wake = useRef<Record<string, () => void>>({});
  const nodes = others.map((c) => c.host.node).join('\n');
  const patch = useCallback((node: string, more: Partial<OtherNews>) => setNews((was) => ({ ...was, [node]: { ...(was[node] ?? NOTHING), ...more } })), []);

  // Names, also of a computer that is off.
  useEffect(() => {
    let alive = true;
    for (const node of nodes.split('\n').filter(Boolean)) void loadComputer(node).then((last) => { if (alive && last) patch(node, { last }); });
    return () => { alive = false; };
  }, [nodes, patch]);

  // The app has left the screen, or the connection has other work: nobody looks, so nothing is kept open.
  useEffect(() => { if (!on) for (const c of live.current.others) void c.transport.rest().catch(() => {}); }, [nodes, on]);

  useEffect(() => {
    if (!on || !nodes) return;
    let alive = true;
    const follow = async (node: string) => {
      let named = false;
      let failures = 0;
      while (alive) {
        const one = live.current.others.find((c) => c.host.node === node);
        if (!one) return;
        try {
          const got = await look(one, live.current.w, live.current.locale);
          if (!alive) return;
          failures = 0;
          patch(node, { ...got, online: true });
          if (!named) {
            const { name, os, network } = await one.transport.act<PhoneComputer>({ kind: 'computer' });
            if (!alive) return;
            named = true;
            const last: LastComputer = { name, os, network, seen: Date.now(), slept: false };
            patch(node, { last });
            await saveComputer(node, last);
          }
        } catch (e) {
          if (!alive) return;
          failures += 1;
          // What it asked may be settled by now, and could not be answered anyway.
          patch(node, { online: !unreachable(e), working: 0, waits: NONE });
        }
        await new Promise<void>((done) => {
          const timer = setTimeout(done, failures >= GIVE_UP ? REST_MS : LOOK_MS);
          wake.current[node] = () => { clearTimeout(timer); done(); };
        });
      }
    };
    for (const node of nodes.split('\n')) void follow(node);
    return () => { alive = false; for (const run of Object.values(wake.current)) run(); wake.current = {}; };
  }, [nodes, on, patch]);

  /** Looks at once, after an answer or when the owner asks for it. */
  const again = useCallback((node: string) => wake.current[node]?.(), []);
  const answering = useRef(new Set<string>());
  /** The answer goes to the computer that asked, whatever is on the screen by now. False: the same one is on its way. */
  const answer = useCallback(async (wait: Wait, allow: boolean): Promise<boolean> => {
    const one = live.current.others.find((c) => c.host.node === wait.from?.node);
    const id = `${wait.from?.node}\n${wait.request}`;
    if (!one || !wait.request || answering.current.has(id)) return false;
    answering.current.add(id);
    try {
      if (wait.window && wait.slug) await one.transport.act({ kind: 'answer', slug: wait.slug, request: wait.request, allow });
      else await one.transport.answerPermission(wait.request, allow);
      setNews((was) => (was[one.host.node] ? { ...was, [one.host.node]: { ...was[one.host.node], waits: was[one.host.node].waits.filter((x) => x.request !== wait.request) } } : was));
      return true;
    } finally {
      answering.current.delete(id);
      again(one.host.node);
    }
  }, [again]);

  return { news, answer, again };
}
