import type { RemotePushSubscription } from '@desk2/protocol';

/** The kinds of `owner_events.rs`, with its texts: they name nobody, because they stand on a locked screen. */
export type NoticeKind = 'approval' | 'finished' | 'botReply' | 'call' | 'question' | 'mockup' | 'failed' | 'summary' | 'short';
export interface NtfyNotice { id: string; kind: NoticeKind; time: number }
const MESSAGES: Record<NoticeKind, string> = {
  approval: 'Agent czeka na zgodę. Otwórz Desk i sprawdź prośbę.',
  finished: 'Agent zakończył pracę. Szczegóły są w Desku.',
  botReply: 'Nowa odpowiedź bota. Szczegóły są w Desku.',
  call: 'Agent prosi o rozmowę. Otwórz Desk.',
  question: 'Agent ma do Ciebie pytanie. Otwórz Desk.',
  mockup: 'Makieta czeka na Twoją ocenę. Otwórz Desk.',
  failed: 'Praca agenta stanęła. Szczegóły są w Desku.',
  summary: 'Kierownik ma dla Ciebie podsumowanie. Szczegóły są w Desku.',
  short: 'Agent odpowiedział. Szczegóły są w Desku.',
};
const ENGLISH: Record<NoticeKind, string> = {
  approval: 'An agent waits for approval. Open Desk and check the request.',
  finished: 'An agent has finished. The details are in Desk.',
  botReply: 'A new reply from a bot. The details are in Desk.',
  call: 'An agent asks for a call. Open Desk.',
  question: 'An agent has a question for you. Open Desk.',
  mockup: 'A mockup waits for your review. Open Desk.',
  failed: 'The work of an agent has stopped. The details are in Desk.',
  summary: 'The Manager has a summary for you. The details are in Desk.',
  short: 'An agent has answered. The details are in Desk.',
};
/** The text that Desk sends; a notice with any other text is not ours. */
export const genericMessage = (kind: NoticeKind): string => MESSAGES[kind];
export const noticeText = (kind: NoticeKind, locale: string): string => (locale === 'en' ? ENGLISH : MESSAGES)[kind];
export function safeSubscription(value: unknown): RemotePushSubscription | null {
  if (!value || typeof value !== 'object') return null;
  const s = value as Record<string, unknown>;
  if (s.mode !== 'ntfy' || typeof s.server !== 'string' || typeof s.topic !== 'string' || !/^desk-[a-f0-9]{64}$/.test(s.topic)) return null;
  try {
    const url = new URL(s.server);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return null;
    return { server: s.server.replace(/\/$/, ''), topic: s.topic, mode: 'ntfy' };
  } catch { return null; }
}
export function topicUrl(s: RemotePushSubscription): string {
  const valid = safeSubscription(s);
  if (!valid) throw new Error('NTFY_CONFIG');
  return valid.server + '/' + valid.topic;
}

/** Never execute a relay action or use its title/body as UI text. Approval still
 * requires the live paired request and the existing authentication gate. */
export async function readNotices(
  s: RemotePushSubscription,
  cursor: string | null,
  seen: string[],
  signal: AbortSignal,
  fetcher: typeof fetch = fetch,
): Promise<{ items: NtfyNotice[]; cursor: string | null }> {
  const address = topicUrl(s) + '/json?poll=1&since=' + encodeURIComponent(cursor || '1h');
  let response: Response;
  try {
    response = await fetcher(address, { signal, credentials: 'omit', redirect: 'error' });
  } catch { throw new Error(signal.aborted ? 'NTFY_CANCELLED' : 'NTFY_NETWORK'); }
  if (!response.ok) throw new Error('HTTP_' + response.status);
  if (Number(response.headers.get('content-length')) > 256000) throw new Error('NTFY_SIZE');
  // ntfy poll is bounded by the server's cache; additionally cap our decoded batch.
  const text = await response.text();
  if (text.length > 256000) throw new Error('NTFY_SIZE');
  const items: NtfyNotice[] = [], known = new Set(seen);
  let next = cursor;
  for (const line of text.split('\n').slice(0, 1000)) {
    if (!line.trim()) continue;
    let v: Record<string, unknown>;
    try { v = JSON.parse(line); } catch { continue; }
    if (!v || typeof v !== 'object' || v.event !== 'message' || typeof v.id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(v.id)) continue;
    next = v.id;
    if (v.topic !== s.topic || typeof v.time !== 'number' || !Number.isFinite(v.time)) continue;
    const kind = (Object.keys(MESSAGES) as NoticeKind[]).find(k => MESSAGES[k] === v.message);
    if (!kind || known.has(v.id)) continue;
    known.add(v.id); items.push({ id: v.id, time: v.time, kind });
  }
  return { items, cursor: next };
}
