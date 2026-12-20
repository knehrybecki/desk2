import type {
  AccountUsage,
  RemoteDevice,
  RemotePairing,
  RemotePendingCall,
  RemotePermissionRequest,
  RemoteSession,
  RemoteSettings,
} from '@desk2/protocol';
import type { DeskDemoMetadata, DeskInfoResult, DeskTransport, PairResult, StartedCall } from './transport';
import type {
  BotCard,
  DiffFile,
  EnrichedSession,
  HomeStatItem,
  HostDescriptor,
  ModelOption,
  NotificationItem,
  PermOption,
  PermissionCardMeta,
  ProjectGroup,
  QuickInsertItem,
  SessionTabItem,
  TermLine,
  UsageRowItem,
  WorkedToolItem,
} from './types';

export const DEMO_HOSTS: HostDescriptor[] = [
  {
    id: 'mbp',
    name: 'MacBook Pro',
    nodeId: 'node-mbp-adam-9f41a2',
    lanIp: '10.20.30.24',
    lanNote: 'bez pośredników',
    lanMs: 4,
    tunnelHost: 'desk.example.com',
    tunnelMs: 38,
    alwaysTunnel: false,
    worktreesCount: 5,
    activeCount: 3,
  },
  {
    id: 'mini',
    name: 'mac-mini',
    nodeId: 'node-mini-home-3c82b7',
    lanIp: '10.20.30.38',
    lanNote: 'mac-mini.local',
    lanMs: 5,
    tunnelHost: 'mini.example.com',
    tunnelMs: 41,
    alwaysTunnel: false,
    worktreesCount: 2,
    activeCount: 1,
  },
  {
    id: 'vps',
    name: 'vps-crm',
    nodeId: 'node-vps-crm-7d19e5',
    lanIp: '',
    lanNote: '',
    lanMs: 0,
    tunnelHost: 'vps-crm.example.com',
    tunnelMs: 38,
    alwaysTunnel: true,
    worktreesCount: 3,
    activeCount: 2,
  },
];

export const DEMO_MODELS: ModelOption[] = [
  { id: 'opus', name: 'Opus 5.5', vendor: 'Anthropic', av: 'claude' },
  { id: 'sonnet', name: 'Sonnet 5.5', vendor: 'Anthropic', av: 'claude' },
  { id: 'codex', name: 'gpt-6.3 astra', vendor: 'OpenAI', av: 'codex' },
  { id: 'gemini', name: 'Gemini Helium', vendor: 'Google', av: 'gemini' },
];

export const DEMO_PERMS: PermOption[] = [
  { id: 'ask', nameKey: 'permAskName', descKey: 'permAskDesc' },
  { id: 'edits', nameKey: 'permEditsName', descKey: 'permEditsDesc' },
  { id: 'full', nameKey: 'permFullName', descKey: 'permFullDesc' },
];

export const DEMO_PROJECTS: ProjectGroup[] = [
  {
    name: 'acme-crm',
    worktrees: [
      {
        name: 'webhook-retry',
        branch: 'fix/webhook-retry',
        selected: true,
        dot: 'emerald',
        tabCount: 3,
        sessions: [
          {
            slug: 'acme-crm-webhook-retry-claude',
            av: 'claude',
            titlePl: 'Kolejka webhooków',
            titleEn: 'Webhook queue',
            model: 'Opus 5.5',
            dot: 'amber',
            agePl: 'teraz',
            ageEn: 'now',
            tab: 0,
          },
          {
            slug: 'acme-crm-webhook-retry-codex',
            av: 'codex',
            titlePl: 'testy',
            titleEn: 'testy',
            model: 'gpt-6.3 astra',
            dot: 'emerald',
            agePl: '4 min',
            ageEn: '4 min',
            tab: 1,
          },
          {
            slug: 'acme-crm-webhook-retry-shell',
            av: 'shell',
            titlePl: 'pnpm dev',
            titleEn: 'pnpm dev',
            model: 'terminal',
            dot: 'emerald',
            agePl: '12 min',
            ageEn: '12 min',
            tab: 2,
          },
        ],
      },
      {
        name: 'order-filter',
        branch: 'feat/order-filter',
        selected: false,
        dot: 'muted',
        tabCount: 1,
        sessions: [
          {
            slug: 'acme-crm-order-filter-gemini',
            av: 'gemini',
            titlePl: 'Filtry handlowców',
            titleEn: 'Sales filters',
            model: 'Gemini Helium',
            dot: 'muted',
            agePl: '1 godz.',
            ageEn: '1 h',
            tab: 0,
          },
        ],
      },
    ],
  },
  {
    name: 'shop-frontend',
    worktrees: [
      {
        name: 'cart-mobile',
        branch: 'fix/cart-mobile',
        selected: false,
        dot: 'emerald',
        tabCount: 1,
        sessions: [
          {
            slug: 'shop-cart-mobile-claude',
            av: 'claude',
            titlePl: 'Koszyk na telefonie',
            titleEn: 'Mobile cart',
            model: 'Sonnet 5.5',
            dot: 'emerald',
            agePl: '28 min',
            ageEn: '28 min',
            tab: 0,
          },
        ],
      },
    ],
  },
  {
    name: 'desk_2.0',
    worktrees: [
      {
        name: 'desk2-app',
        branch: 'feat/desk2-app',
        selected: false,
        dot: 'muted',
        tabCount: 1,
        sessions: [
          {
            slug: 'desk2-app-claude',
            av: 'claude',
            titlePl: 'Powrót do sesji',
            titleEn: 'Resume sessions',
            model: 'Opus 5.5',
            dot: 'muted',
            agePl: '2 godz.',
            ageEn: '2 h',
            tab: 0,
          },
        ],
      },
    ],
  },
];

const INITIAL_SESSIONS: RemoteSession[] = [
  {
    slug: 'acme-crm-webhook-retry-claude',
    path: '~/Documents/projects/acme-crm',
    agent: 'claude',
    instance: 1,
    state: 'waiting',
  },
  {
    slug: 'acme-crm-webhook-retry-codex',
    path: '~/Documents/projects/acme-crm',
    agent: 'codex',
    instance: 1,
    state: 'working',
  },
  {
    slug: 'acme-crm-webhook-retry-shell',
    path: '~/Documents/projects/acme-crm',
    agent: 'shell',
    instance: 1,
    state: 'working',
  },
  {
    slug: 'acme-crm-order-filter-gemini',
    path: '~/Documents/projects/acme-crm',
    agent: 'gemini',
    instance: 1,
    state: 'idle',
  },
  {
    slug: 'shop-cart-mobile-claude',
    path: '~/Documents/projects/shop-frontend',
    agent: 'claude',
    instance: 1,
    state: 'working',
  },
  {
    slug: 'desk2-app-claude',
    path: '~/Documents/projects/desk_2.0',
    agent: 'claude',
    instance: 1,
    state: 'idle',
  },
];

const ENRICHED_SESSIONS: EnrichedSession[] = [
  {
    ...INITIAL_SESSIONS[0],
    project: 'acme-crm',
    worktree: 'webhook-retry',
    branch: 'fix/webhook-retry',
    titlePl: 'Kolejka webhooków',
    titleEn: 'Webhook queue',
    model: 'Opus 5.5',
    agePl: 'teraz',
    ageEn: 'now',
    tabIndex: 0,
  },
  {
    ...INITIAL_SESSIONS[1],
    project: 'acme-crm',
    worktree: 'webhook-retry',
    branch: 'fix/webhook-retry',
    titlePl: 'testy',
    titleEn: 'testy',
    model: 'gpt-6.3 astra',
    agePl: '4 min',
    ageEn: '4 min',
    tabIndex: 1,
  },
  {
    ...INITIAL_SESSIONS[2],
    project: 'acme-crm',
    worktree: 'webhook-retry',
    branch: 'fix/webhook-retry',
    titlePl: 'pnpm dev',
    titleEn: 'pnpm dev',
    model: 'terminal',
    agePl: '12 min',
    ageEn: '12 min',
    tabIndex: 2,
  },
  {
    ...INITIAL_SESSIONS[3],
    project: 'acme-crm',
    worktree: 'order-filter',
    branch: 'feat/order-filter',
    titlePl: 'Filtry handlowców',
    titleEn: 'Sales filters',
    model: 'Gemini Helium',
    agePl: '1 godz.',
    ageEn: '1 h',
    tabIndex: 0,
  },
  {
    ...INITIAL_SESSIONS[4],
    project: 'shop-frontend',
    worktree: 'cart-mobile',
    branch: 'fix/cart-mobile',
    titlePl: 'Koszyk na telefonie',
    titleEn: 'Mobile cart',
    model: 'Sonnet 5.5',
    agePl: '28 min',
    ageEn: '28 min',
    tabIndex: 0,
  },
  {
    ...INITIAL_SESSIONS[5],
    project: 'desk_2.0',
    worktree: 'desk2-app',
    branch: 'feat/desk2-app',
    titlePl: 'Powrót do sesji',
    titleEn: 'Resume sessions',
    model: 'Opus 5.5',
    agePl: '2 godz.',
    ageEn: '2 h',
    tabIndex: 0,
  },
];

const SESSION_TABS: SessionTabItem[] = [
  { slug: 'acme-crm-webhook-retry-claude', av: 'claude', label: 'Kolejka webhooków', kind: 'claude' },
  { slug: 'acme-crm-webhook-retry-codex', av: 'codex', label: 'testy', kind: 'codex' },
  { slug: 'acme-crm-webhook-retry-shell', av: 'shell', label: 'pnpm dev', kind: 'terminal' },
];

export const DEMO_BOTS: BotCard[] = [
  {
    id: 'bot-pr',
    av: 'bot-pr',
    namePl: 'Bot przeglądu PR',
    nameEn: 'PR review bot',
    lastPl: 'acme-crm #212 czeka na 3 komentarze',
    lastEn: 'acme-crm #212 has 3 pending comments',
    timePl: '21:30',
    timeEn: '21:30',
    detailPl:
      'Przejrzał diff w acme-crm #212 i shop-frontend #88. Pierwszy PR czeka na Twoją decyzję przed publikacją komentarzy.',
    detailEn:
      'Reviewed diffs in acme-crm #212 and shop-frontend #88. The first PR is waiting for your decision before posting comments.',
    sessionSlug: 'acme-crm-webhook-retry-claude',
  },
  {
    id: 'bot-fix',
    av: 'bot-fix',
    namePl: 'Bot naprawczy',
    nameEn: 'Repair bot',
    lastPl: 'Naprawił test koszyka na main',
    lastEn: 'Fixed cart test on main',
    timePl: '19:12',
    timeEn: '19:12',
    detailPl:
      'Uruchomił ponowne sprawdzenie po czerwonym CI na shop-frontend. Poprawka czeka na gałęzi fix/cart-test.',
    detailEn:
      'Re-ran checks after red CI on shop-frontend. The fix is ready on branch fix/cart-test.',
    sessionSlug: 'shop-cart-mobile-claude',
  },
  {
    id: 'bot-crm',
    av: 'bot-crm',
    namePl: 'Bot CRM',
    nameEn: 'CRM bot',
    lastPl: 'Zsynchronizowano 14 zadań',
    lastEn: 'Synced 14 tasks',
    timePl: '2 godz.',
    timeEn: '2 h',
    detailPl:
      'Pobrał bieżące zadania przez serwer MCP w sieci WireGuard. Następne porządkowanie pamięci o 02:00.',
    detailEn:
      'Pulled current tasks via the MCP server over WireGuard. Next memory cleanup at 02:00.',
    sessionSlug: 'acme-crm-webhook-retry-claude',
  },
];

export const DEMO_WORKED_TOOLS: WorkedToolItem[] = [
  {
    id: 't1',
    labelPl: 'Przeczytał src/webhooks/queue.ts',
    labelEn: 'Read src/webhooks/queue.ts',
    meta: '142 linie',
    tone: 'subtle',
  },
  {
    id: 't2',
    labelPl: 'Użył skillu crm-db-rules',
    labelEn: 'Used skill crm-db-rules',
    meta: 'OK',
    tone: 'emerald',
  },
  {
    id: 't3',
    labelPl: 'Zmienił src/webhooks/queue.ts',
    labelEn: 'Edited src/webhooks/queue.ts',
    meta: '+3 −1',
    tone: 'emerald',
  },
  {
    id: 't4',
    labelPl: 'Uruchomił pnpm test -- queue',
    labelEn: 'Ran pnpm test -- queue',
    meta: '11/11',
    tone: 'emerald',
  },
  {
    id: 't5',
    labelPl: 'Uruchomił gh pr create --fill',
    labelEn: 'Ran gh pr create --fill',
    meta: '#418',
    tone: 'emerald',
  },
];

export const DEMO_INITIAL_FILES: DiffFile[] = [
  {
    path: 'src/webhooks/queue.ts',
    add: 3,
    del: 1,
    staged: true,
    open: true,
    lines: [
      { kind: 'ctx', text: '  const event = parseWebhook(payload);' },
      { kind: 'del', text: "- await queue.add('order', event);" },
      { kind: 'add', text: "+ await queue.add('order', event, {" },
      { kind: 'add', text: '+   jobId: event.id, attempts: 5 });' },
    ],
  },
  {
    path: 'tests/queue.test.ts',
    add: 48,
    del: 0,
    staged: true,
    open: false,
    lines: [
      { kind: 'add', text: "+ it('pomija duplikat event.id', async () => {" },
      { kind: 'add', text: '+   await Promise.all([send(ev), send(ev)]);' },
      { kind: 'add', text: '+   expect(await queue.count()).toBe(1);' },
      { kind: 'add', text: '+ });' },
    ],
  },
  {
    path: 'CHANGELOG.md',
    add: 2,
    del: 2,
    staged: false,
    open: false,
    lines: [
      { kind: 'del', text: '- Kolejka webhooków przyjmuje duplikaty.' },
      { kind: 'add', text: '+ Deduplikacja webhooków po kluczu event.id.' },
    ],
  },
];

export const DEMO_TERM_SEED: TermLine[] = [
  { id: 's1', kind: 'cmd', text: '$ pnpm dev' },
  { id: 's2', kind: 'muted', text: '> acme-crm@2.4.0 dev ~/Documents/projects/acme-crm' },
  { id: 's3', kind: 'muted', text: '> vite --port 5173' },
  { id: 's4', kind: 'ok', text: 'VITE v6.1.0  ready in 312 ms' },
  { id: 's5', kind: 'link', text: 'Local:   http://localhost:5173/' },
  { id: 's6', kind: 'muted', text: 'Network: http://10.20.30.24:5173/' },
  { id: 's7', kind: 'out', text: '21:36:12 [vite] hmr update /src/webhooks/queue.ts' },
  { id: 's8', kind: 'ok', text: '21:38:04 [vitest] 11 passed (11)' },
];

export const DEMO_TERM_HISTORY: string[] = ['pnpm dev', 'git status', 'pnpm test'];

export const DEMO_CALL_SCRIPT_PL: string[] = [
  'Cześć Adam, tu Claude z acme-crm. Worker testy skończył, wszystkie 11 testów jest zielonych.',
  'Sub-agent Explore dodał jeszcze limit pięciu prób i kolejkę błędów po stronie CRM.',
  'Została migracja bazy na stagingu. Zatwierdzasz głosem?',
];

export const DEMO_CALL_SCRIPT_EN: string[] = [
  'Hi Adam, Claude from acme-crm here. Worker testy finished and all 11 tests are green.',
  'Sub-agent Explore also added a five-retry cap and dead-letter queue on the CRM side.',
  'Only the staging database migration is left. Approve by voice?',
];

export const DEMO_NOTIFS: NotificationItem[] = [
  {
    id: 'n1',
    group: 'today',
    av: 'claude',
    titlePl: 'Claude czeka na zgodę · acme-crm',
    titleEn: 'Claude needs approval · acme-crm',
    descPl: 'Uruchomić migrację kolejki na stagingu?',
    descEn: 'Run the queue migration on staging?',
    timePl: '21:41',
    timeEn: '21:41',
    tone: 'amber',
    target: 'zgoda',
  },
  {
    id: 'n2',
    group: 'today',
    av: 'codex',
    titlePl: 'Codex skończył testy · webhook-retry',
    titleEn: 'Codex finished tests · webhook-retry',
    descPl: '11/11 testów zielonych, 8 nowych regresji.',
    descEn: '11/11 tests green, 8 new regressions.',
    timePl: '21:38',
    timeEn: '21:38',
    tone: 'emerald',
    target: 'codex',
  },
  {
    id: 'n3',
    group: 'today',
    av: 'bot-pr',
    titlePl: 'Bot przeglądu PR · raport',
    titleEn: 'PR review bot · report',
    descPl: 'acme-crm #212 czeka na 3 komentarze, #88 zielony.',
    descEn: 'acme-crm #212 waits for 3 comments, #88 green.',
    timePl: '20:15',
    timeEn: '20:15',
    tone: 'emerald',
    target: 'start',
  },
  {
    id: 'n4',
    group: 'today',
    av: 'bot-fix',
    titlePl: 'CI czerwone · shop-frontend',
    titleEn: 'Red CI · shop-frontend',
    descPl: 'Test koszyka na wąskim ekranie nie przeszedł.',
    descEn: 'Mobile cart test failed on narrow viewport.',
    timePl: '18:52',
    timeEn: '18:52',
    tone: 'rose',
    target: 'zmiany',
  },
  {
    id: 'n5',
    group: 'yesterday',
    av: 'gemini',
    titlePl: 'Gemini zakończył przegląd · acme-crm',
    titleEn: 'Gemini finished review · acme-crm',
    descPl: 'Sprawdzone uprawnienia CSV i reguły VAT.',
    descEn: 'Checked CSV permissions and VAT rules.',
    timePl: 'wczoraj',
    timeEn: 'yesterday',
    tone: 'emerald',
    target: 'sesja',
  },
  {
    id: 'n6',
    group: 'yesterday',
    av: 'bot-crm',
    titlePl: 'Bot CRM · podsumowanie',
    titleEn: 'CRM bot · summary',
    descPl: 'Zsynchronizowano 14 zadań przez WireGuard.',
    descEn: 'Synced 14 tasks over WireGuard.',
    timePl: 'wczoraj',
    timeEn: 'yesterday',
    tone: 'muted',
    target: 'start',
  },
];

export const DEMO_QUICK_INSERTS: QuickInsertItem[] = [
  {
    token: '@src/webhooks/queue.ts',
    descPl: 'Załącz główny plik kolejki',
    descEn: 'Attach the main queue file',
  },
  {
    token: '@tests/queue.test.ts',
    descPl: 'Załącz testy regresji',
    descEn: 'Attach regression tests',
  },
  {
    token: '/review-diff',
    descPl: 'Poproś o przegląd aktualnego diffu',
    descEn: 'Ask for a review of the current diff',
  },
  {
    token: '/crm-db-rules',
    descPl: 'Użyj reguł bazy CRM',
    descEn: 'Apply CRM database rules',
  },
];

export const DEMO_PERMISSION_META: Record<string, PermissionCardMeta> = {
  mig: {
    id: 'mig',
    slug: 'acme-crm-webhook-retry-claude',
    av: 'claude',
    titlePl: 'Claude czeka na zgodę · acme-crm',
    titleEn: 'Claude needs approval · acme-crm',
    descPl: 'Uruchomić migrację na stagingu?',
    descEn: 'Run the migration on staging?',
    envLabel: 'acme-crm · staging',
    detailPl:
      'Uruchomić migrację kolejki na stagingu? Zmiana dodaje klucz idempotentności event.id i limit 5 prób.',
    detailEn:
      'Run the queue migration on staging? Adds an event.id idempotency key and a 5-retry limit.',
    diffPath: 'src/webhooks/queue.ts',
    diffAdd: 2,
    diffDel: 1,
    diffLines: [
      { kind: 'del', text: "- await queue.add('order', event);" },
      { kind: 'add', text: "+ await queue.add('order', event, {" },
      { kind: 'add', text: '+   jobId: event.id, attempts: 5 });' },
    ],
  },
  pr: {
    id: 'pr',
    slug: 'acme-crm-webhook-retry-claude',
    av: 'bot-pr',
    titlePl: 'Bot przeglądu PR · acme-crm #212',
    titleEn: 'PR review bot · acme-crm #212',
    descPl: 'Opublikować 3 komentarze do diffu?',
    descEn: 'Post 3 review comments to the diff?',
    envLabel: 'acme-crm · PR #212',
    detailPl:
      'Opublikować 3 komentarze z przeglądu w acme-crm #212 dotyczące walidacji event.id i obsługi błędu 429?',
    detailEn:
      'Post 3 review comments on acme-crm #212 about event.id validation and 429 error handling?',
    diffPath: 'src/webhooks/retry.ts',
    diffAdd: 1,
    diffDel: 1,
    diffLines: [
      { kind: 'del', text: '- if (res.status >= 500) retry();' },
      { kind: 'add', text: '+ if (res.status === 429 || res.status >= 500) retry();' },
    ],
  },
};

export const DEMO_HOME_STATS: HomeStatItem[] = [
  { id: 'agents', num: '128', labelKey: 'statAgents' },
  { id: 'hours', num: '41 h', labelKey: 'statHours' },
  { id: 'prs', num: '23', labelKey: 'statPrs' },
];

export const DEMO_USAGE_ROWS: UsageRowItem[] = [
  { accountId: 'claude-max', name: 'Claude · Max', av: 'claude', h5: 42, d7: 61 },
  { accountId: 'codex-pro', name: 'Codex · Pro', av: 'codex', h5: 18, d7: 35 },
];

export const DEMO_ACCOUNT_USAGE: AccountUsage[] = [
  {
    accountId: 'claude-max',
    agent: 'claude',
    windows: [
      { label: '5h', usedPercent: 42, resetsAt: 1766196000 },
      { label: '7d', usedPercent: 61, resetsAt: 1766628000 },
    ],
  },
  {
    accountId: 'codex-pro',
    agent: 'codex',
    windows: [
      { label: '5h', usedPercent: 18, resetsAt: 1766196000 },
      { label: '7d', usedPercent: 35, resetsAt: 1766628000 },
    ],
  },
];

const INITIAL_LINES: Record<string, string> = {
  'acme-crm-webhook-retry-claude': [
    'Otworzyłem #418 Kolejka webhooków i limit ponowień. CI właśnie ruszyło.',
    'testy zabezpieczyły duplikaty po event.id, a Explore dodał 8 testów regresji.',
  ].join('\n'),
  'acme-crm-webhook-retry-codex': [
    'vitest run tests/queue.test.ts',
    '✓ 11/11 passed · deduplikacja po kluczu event.id działa.',
  ].join('\n'),
  'acme-crm-webhook-retry-shell': DEMO_TERM_SEED.map((l) => l.text).join('\n'),
  'acme-crm-order-filter-gemini': 'Przegląd filtrów handlowców zakończony bez uwag.',
  'shop-cart-mobile-claude': 'Poprawiam odstępy podsumowania koszyka na szerokości 390px.',
  'desk2-app-claude': 'Przywracanie ostatnio aktywnej sesji po ponownym uruchomieniu gotowe.',
};

function makeInitialPermissions(): RemotePermissionRequest[] {
  const nowSec = Math.floor(Date.now() / 1000);
  return [
    {
      id: 'mig',
      slug: 'acme-crm-webhook-retry-claude',
      message: 'Uruchomić migrację kolejki na stagingu?',
      ts: nowSec - 90,
    },
    {
      id: 'pr',
      slug: 'acme-crm-webhook-retry-claude',
      message: 'Opublikować 3 komentarze do diffu PR #212?',
      ts: nowSec - 420,
    },
  ];
}

function makeInitialDevices(): RemoteDevice[] {
  const nowSec = Math.floor(Date.now() / 1000);
  return [
    {
      name: 'MacBook Pro (Adam)',
      nodeId: 'node-mbp-adam-9f41a2',
      pairedAt: nowSec - 86400 * 6,
      lastSeen: nowSec - 2,
      route: { kind: 'lan', latencyMs: 4 },
    },
    {
      name: 'mac-mini',
      nodeId: 'node-mini-home-3c82b7',
      pairedAt: nowSec - 86400 * 14,
      lastSeen: nowSec - 18,
      route: { kind: 'lan', latencyMs: 5 },
    },
    {
      name: 'vps-crm',
      nodeId: 'node-vps-crm-7d19e5',
      pairedAt: nowSec - 86400 * 30,
      lastSeen: nowSec - 9,
      route: { kind: 'relay', latencyMs: 38 },
    },
  ];
}

/**
 * In-memory implementation of `DeskTransport` seeded with the exact demo state
 * from `Telefon.dc.html` so the mobile app runs standalone without a desktop host.
 */
export class MockTransport implements DeskTransport {
  readonly kind = 'mock' as const;

  private sessions: RemoteSession[] = INITIAL_SESSIONS.map((s) => ({ ...s }));
  private permissions: RemotePermissionRequest[] = makeInitialPermissions();
  private devices: RemoteDevice[] = makeInitialDevices();
  private linesBySlug: Record<string, string> = { ...INITIAL_LINES };
  private settings: RemoteSettings = {
    relayUrl: null,
    cloudflareTunnel: 'desk-macbook',
  };

  async listSessions(): Promise<RemoteSession[]> {
    return this.sessions.map((s) => ({ ...s }));
  }

  async getDeskInfo(): Promise<DeskInfoResult> {
    const host = DEMO_HOSTS[0];
    return {
      info: {
        name: host.name,
        os: 'macos',
        worktrees: host.worktreesCount,
        activeSessions: host.activeCount,
        stats: {
          agentsLaunched: 128,
          agentHours: 41,
          prsCreated: 23,
        },
      },
      latencyMs: host.lanMs,
    };
  }

  async readLines(slug: string, lines: number): Promise<string> {
    const raw = this.linesBySlug[slug] ?? '';
    if (!raw) return '';
    const rows = raw.split('\n');
    return rows.slice(-Math.max(1, lines)).join('\n');
  }

  async sendText(slug: string, text: string): Promise<void> {
    const prev = this.linesBySlug[slug] ?? '';
    this.linesBySlug[slug] = prev ? `${prev}\n> ${text}` : `> ${text}`;
  }

  // The demo call is simulated in the app; there is no agent to talk to.
  async callStart(): Promise<StartedCall> {
    throw new Error('Voice calls need a paired desktop');
  }

  async callSay(): Promise<string> {
    throw new Error('Voice calls need a paired desktop');
  }

  async callEnd(): Promise<void> {}

  async pendingCalls(): Promise<RemotePendingCall[]> {
    return [];
  }

  async listPermissions(): Promise<RemotePermissionRequest[]> {
    return this.permissions.map((p) => ({ ...p }));
  }

  async answerPermission(id: string, _allow: boolean): Promise<void> {
    this.permissions = this.permissions.filter((p) => p.id !== id);
  }

  async pair(payload: string, deviceName = 'iPhone (Adam)'): Promise<PairResult> {
    const clean = payload.trim();
    if (!clean) {
      throw new Error('Empty pairing payload');
    }
    const nowSec = Math.floor(Date.now() / 1000);
    const device: RemoteDevice = {
      name: deviceName,
      nodeId: `node-paired-${clean.slice(0, 6).toLowerCase()}`,
      pairedAt: nowSec,
      lastSeen: nowSec,
      route: { kind: 'lan', latencyMs: 4 },
    };
    const exists = this.devices.some((d) => d.name === device.name);
    if (!exists) {
      this.devices = [device, ...this.devices];
    }
    return { paired: true, device };
  }

  async getDevices(): Promise<RemoteDevice[]> {
    return this.devices.map((d) => ({
      ...d,
      route: d.route ? { ...d.route } : null,
    }));
  }

  async getSettings(): Promise<RemoteSettings> {
    return { ...this.settings };
  }

  async updateSettings(next: RemoteSettings): Promise<RemoteSettings> {
    this.settings = {
      relayUrl: next.relayUrl && next.relayUrl.trim() ? next.relayUrl.trim() : null,
      cloudflareTunnel:
        next.cloudflareTunnel && next.cloudflareTunnel.trim()
          ? next.cloudflareTunnel.trim()
          : null,
    };
    return { ...this.settings };
  }

  async getPairingPreview(): Promise<RemotePairing> {
    const nowSec = Math.floor(Date.now() / 1000);
    return {
      payload: 'desk2://pair?node=node-mbp-adam-9f41a2&token=482910&lan=10.20.30.24',
      expiresAt: nowSec + 300,
    };
  }

  async getMetadata(): Promise<DeskDemoMetadata> {
    return {
      hosts: DEMO_HOSTS.map((h) => ({ ...h })),
      models: DEMO_MODELS.map((m) => ({ ...m })),
      permOptions: DEMO_PERMS.map((p) => ({ ...p })),
      projects: DEMO_PROJECTS.map((pr) => ({
        ...pr,
        worktrees: pr.worktrees.map((wt) => ({
          ...wt,
          sessions: wt.sessions.map((ss) => ({ ...ss })),
        })),
      })),
      enrichedSessions: ENRICHED_SESSIONS.map((s) => ({ ...s })),
      sessionTabs: SESSION_TABS.map((t) => ({ ...t })),
      bots: DEMO_BOTS.map((b) => ({ ...b })),
      workedTools: DEMO_WORKED_TOOLS.map((w) => ({ ...w })),
      initialFiles: DEMO_INITIAL_FILES.map((f) => ({
        ...f,
        lines: f.lines.map((l) => ({ ...l })),
      })),
      termSeed: DEMO_TERM_SEED.map((l) => ({ ...l })),
      termHistory: DEMO_TERM_HISTORY.slice(),
      callScriptPl: DEMO_CALL_SCRIPT_PL.slice(),
      callScriptEn: DEMO_CALL_SCRIPT_EN.slice(),
      notifications: DEMO_NOTIFS.map((n) => ({ ...n })),
      quickInserts: DEMO_QUICK_INSERTS.map((q) => ({ ...q })),
      permissionMeta: { ...DEMO_PERMISSION_META },
      homeStats: DEMO_HOME_STATS.map((h) => ({ ...h })),
      usageRows: DEMO_USAGE_ROWS.map((u) => ({ ...u })),
      accountUsage: DEMO_ACCOUNT_USAGE.map((a) => ({
        ...a,
        windows: a.windows.map((w) => ({ ...w })),
      })),
    };
  }

  async resetDemoState(): Promise<void> {
    this.sessions = INITIAL_SESSIONS.map((s) => ({ ...s }));
    this.permissions = makeInitialPermissions();
    this.devices = makeInitialDevices();
    this.linesBySlug = { ...INITIAL_LINES };
    this.settings = {
      relayUrl: null,
      cloudflareTunnel: 'desk-macbook',
    };
  }
}

export function createMockTransport(): MockTransport {
  return new MockTransport();
}
