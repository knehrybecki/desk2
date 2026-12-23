import type { NoticeKind } from '@desk2/protocol';

/** The same names as on the computer (`apps/desktop/src/lib/notices.ts`). */
const pl = {
  kinds: {
    approval: 'Prosi o zgodę', question: 'Zadaje pytanie', failed: 'Praca stanęła', mockup: 'Makieta do oceny',
    finished: 'Skończone', botReply: 'Bot skończył', summary: 'Podsumowanie Kierownika', short: 'Krótka odpowiedź',
  } as Record<NoticeKind, string>,
  sessionDone: 'Sesja skończyła',
  waiting: 'Czeka na Ciebie', finished: 'Skończone', earlier: 'Wcześniej', markRead: 'Oznacz jako przeczytane',
  empty: 'Nic na Ciebie nie czeka', emptyText: 'Gdy agent skończy albo będzie Cię potrzebował, zobaczysz to tutaj.',
  settings: 'Ustawienia powiadomień', bell: (n: number) => (n ? `Powiadomienia: ${n}` : 'Powiadomienia'),
  openSession: 'Otwórz sesję', review: 'Oceń', answered: 'Odpowiedź wysłana', cut: 'Nie widać tu całej prośby. Otwórz, żeby się zgodzić.',
  mute: 'Wycisz powiadomienia', unmute: 'Włącz powiadomienia', onlySession: 'Tylko ta sesja, na wszystkich urządzeniach', onlyBot: 'Tylko ten bot, na wszystkich urządzeniach',
  mutedSession: 'wyciszona', mutedBot: 'wyciszony', news: 'nowe', bot: 'Bot', talk: 'Rozmowa',
};
export type InboxWords = typeof pl;

const en: InboxWords = {
  kinds: {
    approval: 'Asks for approval', question: 'Asks a question', failed: 'Work has stopped', mockup: 'A mockup to review',
    finished: 'Finished', botReply: 'A bot has finished', summary: "The Manager's summary", short: 'A short answer',
  },
  sessionDone: 'A session has finished',
  waiting: 'Waiting for you', finished: 'Finished', earlier: 'Earlier', markRead: 'Mark as read',
  empty: 'Nothing waits for you', emptyText: 'When an agent is done or needs you, you will see it here.',
  settings: 'Notification settings', bell: (n) => (n ? `Notifications: ${n}` : 'Notifications'),
  openSession: 'Open the session', review: 'Review', answered: 'Answer sent', cut: 'Not all of the request is shown here. Open it to allow it.',
  mute: 'Mute notifications', unmute: 'Turn notifications on', onlySession: 'Only this session, on all devices', onlyBot: 'Only this bot, on all devices',
  mutedSession: 'muted', mutedBot: 'muted', news: 'new', bot: 'Bot', talk: 'Conversation',
};

export const inboxWords = (locale: string): InboxWords => (locale === 'en' ? en : pl);
