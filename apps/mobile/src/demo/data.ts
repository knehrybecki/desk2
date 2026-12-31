import type { PhoneBlock, PhoneBots, PhoneComputer, PhoneSession, PhoneTalk, PhoneTurn, PhoneUsage, PhoneVoiceTalk } from '@desk2/protocol';
import { ALL_RIGHTS } from '../desk/logic';

/** Everything the demo shows is made up here. No name, project or number comes from a real computer. */
export type Decision = 'allow' | 'reject' | null;
export interface DemoTalk {
  turns: PhoneTurn[]; busy: boolean;
  /** The line above the conversation, when it is not the project where it started. */
  began?: string;
}

export const DEMO_MODEL = { claude: 'Opus 5.6', codex: 'GPT-6.3-Astra' } as Record<string, string>;
export const ASK = 'npm run deploy:preview';
export const CART = 'demo-cart', BOUQUETS = 'demo-bouquets', RAIN = 'demo-rain', TALK = 'talk:demo-spring', SPOKEN = 'talk:demo-roses', MORNING = 'bot:demo-morning';

const MINUTE = 60_000;
const step = (name: string): PhoneBlock => ({ kind: 'step', name, detail: '' });
const text = (value: string): PhoneBlock => ({ kind: 'text', text: value });
/** `ended` 0: this answer is not finished, or no AI gave it. */
const turn = (user: string, started: number, ended: number, ...blocks: PhoneBlock[]): PhoneTurn => ({ user, started, ended, blocks, files: [] });

/** `start`: when the demo began. Every time in it is counted from there. */
export function demoData(locale: string, start: number, decision: Decision, decidedAt: number) {
  const L = (pl: string, en: string) => (locale === 'en' ? en : pl);
  const shop = { path: '/demo/flower-shop', name: L('kwiaciarnia', 'flower-shop'), color: '#5BB98C', group: null };
  const weather = { path: '/demo/weather-app', name: L('pogoda', 'weather-app'), color: '#D6A54A', group: null };
  const session = (slug: string, agent: string, project: typeof shop, title: string, state: PhoneSession['state'], minutes: number): PhoneSession => ({
    slug, agent, path: project.path, instance: 0, state, title, said: '', project, branch: 'main', uses: DEMO_MODEL[agent], lastActiveTs: Math.floor((start - minutes * MINUTE) / 1000),
  });

  const cart = session(CART, 'claude', shop, L('Koszyk na telefonie', 'Cart on the phone'), decision === 'allow' ? 'working' : decision ? 'idle' : 'waiting', 2);
  const sessions: PhoneSession[] = [
    decision ? cart : { ...cart, ask: { id: 'demo-ask', title: '', text: ASK, cut: false, questions: [] } },
    session(BOUQUETS, 'codex', shop, L('Filtry bukietów', 'Bouquet filters'), 'working', 4),
    session(RAIN, 'claude', weather, L('Wykres opadów', 'Rain chart'), 'idle', 12),
  ];
  const talks: PhoneTalk[] = [{ id: TALK, title: L('Pomysły na wiosenną ofertę', 'Ideas for a spring offer'), agent: 'claude', at: start - 84 * MINUTE, state: 'idle', said: '', project: '', canDelete: false }];
  const voice: PhoneVoiceTalk[] = [{ id: SPOKEN, title: L('Ile róż zostało w magazynie?', 'How many roses are left in stock?'), agent: 'claude', at: start - 30 * MINUTE, state: 'idle', said: L('Zostało 240 róż.', 'There are 240 roses left.'), byMe: false }];
  const bots: PhoneBots = {
    dot: null,
    bots: [
      { id: 'demo-morning', name: L('Poranny przegląd', 'Morning review'), avatar: 'bot-pr', agent: 'claude', last: null, schedule: L('Codziennie, 8:30', 'Every day, 8:30') },
      { id: 'demo-night', name: L('Nocne testy', 'Night tests'), avatar: 'bot-fix', agent: 'claude', last: null, state: 'working' },
    ],
  };

  const week = new Date(start + 4 * 24 * 60 * MINUTE).setHours(9, 0, 0, 0);
  const limits = (agent: string, used: number, minutes: number, ofWeek: number): PhoneUsage => ({
    agent, account: '', name: null,
    windows: [{ label: '5h', usedPercent: used, resetsAt: (start + minutes * MINUTE) / 1000 }, { label: '7d', usedPercent: ofWeek, resetsAt: week / 1000 }],
  });
  const usage = [limits('claude', 42, 100, 26), limits('codex', 18, 185, 11)];

  const computer: PhoneComputer = {
    name: L('Komputer pokazowy', 'Demo computer'), os: 'macos', locked: false, screenLocked: false, battery: { percent: 82, charging: false }, celsius: null, awake: true, seesScreen: true, controls: true, network: [], rights: ALL_RIGHTS,
    evening: { night: null, lid: false, lidAsks: false },
  };

  const asked = turn(
    L('Ułóż koszyk tak, żeby na telefonie dało się zapłacić jedną ręką.', 'Arrange the cart so that one hand is enough to pay on a phone.'), start - 2 * MINUTE,
    decision === 'reject' ? start : 0,
    step(L('Przeczytał 4 pliki', 'Read 4 files')),
    text(L('Przycisk „Zapłać” jest teraz na dole ekranu. Chcę wystawić podgląd, żeby można było go obejrzeć.', 'The “Pay” button is now at the bottom of the screen. I want to publish a preview so that you can look at it.')),
    ...(decision === 'reject' ? [text(L('W porządku, nie wystawiam podglądu. Zmiany zostają w plikach.', 'All right, I am not publishing a preview. The changes stay in the files.'))] : []),
  );
  const chats: Record<string, DemoTalk> = {
    [CART]: {
      busy: decision === 'allow',
      turns: decision === 'allow' ? [asked, turn('', decidedAt, 0, { kind: 'step', name: 'Bash', detail: ASK, command: true, state: 'running' })] : [asked],
    },
    [BOUQUETS]: {
      busy: true,
      turns: [turn(L('Dodaj filtr po kolorze i cenie.', 'Add a filter by colour and price.'), start - 4 * MINUTE, 0, step(L('Przeczytał 6 plików', 'Read 6 files')), text(L('Dodaję filtr do listy bukietów.', 'I am adding the filter to the list of bouquets.')))],
    },
    [RAIN]: {
      busy: false,
      turns: [turn(
        L('Pokaż opady na cały tydzień, nie tylko na dziś.', 'Show rain for the whole week, not only for today.'), start - 14 * MINUTE, start - 12 * MINUTE, step(L('Przeczytał 3 pliki, uruchomił testy', 'Read 3 files, ran the tests')),
        text(L('Wykres pokazuje teraz opady na siedem dni. Dane odświeżają się co godzinę, a bez internetu widać ostatnie zapisane.', 'The chart now shows rain for seven days. The data refreshes every hour, and without internet you see the last saved values.')),
      )],
    },
    [TALK]: {
      busy: false,
      turns: [turn(
        L('Podaj trzy pomysły na wiosenną ofertę kwiaciarni.', 'Give me three ideas for the spring offer of a flower shop.'), start - 84 * MINUTE, start - 84 * MINUTE + 8000,
        text(L('Trzy pomysły: bukiet tygodnia, dostawa w sobotę rano i kartka pisana ręcznie w cenie.', 'Three ideas: a bouquet of the week, Saturday morning delivery and a handwritten card included.')),
      )],
    },
    [SPOKEN]: {
      busy: false,
      turns: [turn(voice[0].title, start - 30 * MINUTE, start - 30 * MINUTE + 4000, text(voice[0].said))],
    },
    [MORNING]: {
      busy: false, began: L('Dziś, 8:30', 'Today, 8:30'),
      turns: [turn(
        '', start - 130 * MINUTE, start - 125 * MINUTE, step(L('Przejrzał 12 zmian, uruchomił testy', 'Reviewed 12 changes, ran the tests')),
        text(L('Sprawdziłem wczorajsze zmiany. Wszystkie testy przeszły, jedna strona ładuje się wolniej niż zwykle.', 'I checked yesterday\'s changes. All tests passed, one page loads slower than usual.')),
      )],
    },
  };
  return { computer, sessions, talks, voice, bots, usage, chats, shop: shop.name };
}

/** What stands under everything that is written in the demo. No AI gives it, so it has no "Report". */
export function demoReply(locale: string, message: string, at: number): PhoneTurn {
  return turn(message, at, 0, text(locale === 'en'
    ? 'This is a demo, so no AI model answers here. Once you connect a computer, your agent will answer.'
    : 'To jest przykład, więc nie odpowiada tu żaden model AI. Po połączeniu z komputerem odpowie Twój agent.'));
}
