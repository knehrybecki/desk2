import type { Notice, NoticeAct, NoticeKind, PhoneInbox } from '@desk2/protocol';
import type { InboxWords } from './inboxWords';

/** In the order of the settings on the computer. */
export const KINDS: NoticeKind[] = ['approval', 'question', 'failed', 'mockup', 'finished', 'botReply', 'summary', 'short'];
const URGENT: NoticeKind[] = ['approval', 'question', 'failed', 'mockup'];

/** What waits comes in the order of the cards on the computer: first what one tap settles, then the oldest. */
export function partsOf(inbox: PhoneInbox): Record<Notice['part'], Notice[]> {
  const part = (name: Notice['part']) => inbox.rows.filter((n) => n.part === name);
  return {
    waiting: part('waiting').sort((a, b) => URGENT.indexOf(a.kind) - URGENT.indexOf(b.kind) || a.at - b.at),
    finished: part('finished'), earlier: part('earlier'),
  };
}

/** The number at the bell; amber when something waits for the user. */
export function bellOf(inbox: PhoneInbox): { n: number; all: number; waits: boolean } {
  const { waiting, finished } = partsOf(inbox);
  return { n: waiting.length || finished.length, all: waiting.length + finished.length, waits: waiting.length > 0 };
}

/** Longer than this it is not read at a glance (`Entry::may_allow` in inbox.rs, which decides). */
const fits = (command: string) => command.length <= 400 && command.split('\n').length <= 6 && !padded(command);
/** A long gap could push the rest of the line out of sight. */
const padded = (text: string) => /\S[^\S\n]{10,}\S/.test(text);

/** The answers given right here. `rights`: this phone may answer the agents. */
export function answersOf(n: Notice, rights: boolean): { allow: boolean; deny: boolean; ready: string[]; cut: boolean } {
  const none = { allow: false, deny: false, ready: [], cut: false };
  // A terminal is answered in its conversation, which shows the prompt itself.
  if (!rights || n.part !== 'waiting' || !n.request || n.via === 'terminal') return none;
  if (n.kind === 'question') return { ...none, ready: n.via === 'chat' && !n.cut ? n.answers.slice(0, 4) : [] };
  if (n.kind !== 'approval') return none;
  const whole = !n.cut && fits(n.command) && !padded(n.text);
  return { allow: whole, deny: true, ready: [], cut: !whole };
}

export function nameOf(n: Pick<Notice, 'name' | 'agent' | 'chat'>, i: InboxWords): string {
  if (n.name) return n.name;
  if (n.agent) return n.agent.charAt(0).toUpperCase() + n.agent.slice(1);
  return n.chat.startsWith('bot:') ? i.bot : i.talk;
}

/** What belongs to no conversation: an update of Desk, a workflow, a disk, Guardian. It can only be read here. */
export const noConversation = (chat: string): boolean => /^(update|flow|disk|guardian):/.test(chat);

/** The same rule as `Layout::is_muted` on the computer. */
export const isMuted = (muted: readonly string[], chat: string, project = ''): boolean =>
  muted.some((key) => key === chat || (!!project && key === project) || chat === `bot:${key}`);

/** Entries that are settled once their conversation is seen; `null`: nothing here is new. */
export function newsOf(inbox: PhoneInbox | null, chat: string): string | null {
  if (!inbox) return null;
  const ids = inbox.rows.filter((n) => n.chat === chat && (n.fresh || (n.kind === 'failed' && n.part === 'waiting'))).map((n) => n.id);
  return ids.length || inbox.dots.includes(chat) ? ids.join('\n') : null;
}

/** What the lists of sessions and bots show from the inbox. */
export interface News { words: InboxWords; has: (chat: string) => boolean; muted: (chat: string, project?: string) => boolean }
export const newsIn = (inbox: PhoneInbox, words: InboxWords): News => ({
  words, has: (chat) => inbox.dots.includes(chat), muted: (chat, project) => isMuted(inbox.muted, chat, project),
});

/** What to send so that this conversation is muted, or no longer. A project muted as a whole is not touched. */
export function muteActs(muted: readonly string[], chat: string): { on: boolean; acts: NoticeAct[] } {
  const own = muted.filter((key) => key === chat || chat === `bot:${key}`);
  return own.length ? { on: false, acts: own.map((key) => ({ act: 'mute', chat: key, on: false })) } : { on: true, acts: [{ act: 'mute', chat, on: true }] };
}

/** The list as it is after `act`: what goes through the settings of the window comes back only with the next reading. */
export function afterAct(inbox: PhoneInbox, act?: NoticeAct): PhoneInbox {
  if (act?.act === 'mute') return { ...inbox, muted: [...inbox.muted.filter((k) => k !== act.chat), ...(act.on ? [act.chat] : [])] };
  if (act?.act === 'phone') return { ...inbox, off: [...inbox.off.filter((k) => k !== act.what), ...(act.on ? [] : [act.what])] };
  return inbox;
}
