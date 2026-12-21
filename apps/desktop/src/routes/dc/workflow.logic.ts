// @ts-nocheck -- logic ported from Workflow.dc.html (mockup runtime contract). Both team and sub-agents views run on real data from props (routes/workflow.tsx, workflowModel.ts); preview fixtures remain restricted to browser preview.
import { isBrowserPreview } from "@/lib/runtime";
import { nativePl } from "@/i18n/native";
import { mapAvatarState } from "@desk2/protocol";
import { DCLogic } from "@/dc/logic";
import { AGENTS, BUS_FILTERS, MODES, STATUS, STEP_KINDS, agentName, buildRealSubagentSets, clock, graphLayout, inFilter, nodePath, nodeState, overallState, party } from "../workflowModel";

const reducedMotion = () => typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const SA_STATUS = {
  done:    {text:'skończył',   color:'var(--emerald)',   dotBg:'var(--emerald)',   pulse:false},
  running: {text:'pracuje',    color:'var(--amber)',     dotBg:'var(--amber)',     pulse:true},
  waiting: {text:'czeka',      color:'var(--amber)',     dotBg:'var(--amber)',     pulse:true},
  failed:  {text:'błąd',       color:'var(--rose)',      dotBg:'var(--rose)',      pulse:false},
  stopped: {text:'zatrzymany', color:'var(--rose)',      dotBg:'var(--rose)',      pulse:false},
  queued:  {text:'w kolejce',  color:'var(--fg-subtle)', dotBg:'var(--fg-subtle)', pulse:false}
};
const SA_AGENTS = [
  {id:'claude', label:'Claude Code · Opus 5.5', short:'Claude', full:'Claude Code'},
  {id:'codex',  label:'Codex · gpt-6.3',        short:'Codex',  full:'Codex'},
  {id:'gemini', label:'Gemini',                 short:'Gemini', full:'Gemini'}
];
const fmtSec = sec => {
  if (!sec || sec <= 0) return '—';
  if (sec < 60) return sec + ' s';
  return Math.floor(sec / 60) + ' min ' + (sec % 60) + ' s';
};
const fmtTokShort = k => (!k ? '0 tok.' : k.toFixed(1).replace('.', ',') + ' tys. tok.');
const fmtTokFull = k => (!k ? '0 tokenów' : k.toFixed(1).replace('.', ',') + ' tys. tokenów');
const saClock = ago => new Date(Date.now() - ago * 1000).toTimeString().slice(0, 8);
const saTypeFlags = (type, prefix) => {
  const f = {};
  f[prefix + 'Explore'] = type === 'Explore';
  f[prefix + 'Reviewer'] = type === 'reviewer';
  f[prefix + 'Tests'] = type === 'tests';
  f[prefix + 'General'] = type === 'general-purpose';
  return f;
};
const SA_GP_SEQ = [
  {tool:'Edit tests/queue.test.ts',              tokensK:19.8, tools:[{name:'Read',count:12},{name:'Grep',count:4},{name:'Edit',count:1}], line:'> Edit tests/queue.test.ts (+28 / -0) — przypadki ponowień i duplikatów'},
  {tool:'Bash pnpm test queue.test.ts',          tokensK:21.1, tools:[{name:'Read',count:12},{name:'Grep',count:4},{name:'Edit',count:1},{name:'Bash',count:1}], line:'> Bash pnpm test queue.test.ts → 7/8 passed, 1 failed (429 Retry-After)'},
  {tool:'Edit tests/queue.test.ts (asercja 429)',tokensK:22.9, tools:[{name:'Read',count:12},{name:'Grep',count:4},{name:'Edit',count:2},{name:'Bash',count:1}], line:'> Edit tests/queue.test.ts (+14 / -4) — uwzględnienie nagłówka Retry-After'},
  {tool:'Bash pnpm test queue.test.ts',          tokensK:24.1, tools:[{name:'Read',count:12},{name:'Grep',count:4},{name:'Edit',count:2},{name:'Bash',count:2}], line:'> Bash pnpm test queue.test.ts → 8/8 passed (1,4 s)'}
];
const SA_REV_SEQ = [
  {tool:'Bash git diff main..wt/tests', tokensK:2.1, tools:[{name:'Bash',count:1}], line:'> Bash git diff main..wt/tests (142 linie zmian w 2 plikach)'},
  {tool:'Read src/webhooks/retry.ts',   tokensK:5.8, tools:[{name:'Bash',count:1},{name:'Read',count:1}], line:'> Read src/webhooks/retry.ts (linie 1–84) — kontrola klucza idempotencji'},
  {tool:'Read tests/queue.test.ts',     tokensK:9.2, tools:[{name:'Bash',count:1},{name:'Read',count:2}], line:'> Read tests/queue.test.ts — weryfikacja timeoutu w teście backoff'}
];
function makeSaMsg(fromName, toName, fromAv, fromType, text, kind, ago) {
  return {fromName, toName, fromAv:fromAv || '', fromType:fromType || '', text, kind, time:saClock(ago || 0)};
}
function makeSubSets(finishAll) {
  const gpLinesBase = [
    '[start] Kontekst utworzony w worktree wt/tests.',
    '> Read src/webhooks/dispatch.ts (linie 1–96)',
    '> Read src/webhooks/retry.ts (linie 1–84)',
    '> Grep "queue.add" w src/ (3 dopasowania)',
    '> Read tests/helpers/mockQueue.ts',
    '> Task → Explore · fixtures (wyszukaj przykłady 429)',
    '< Explore · fixtures: 3 pliki JSON w tests/fixtures/webhooks/',
    '> Edit tests/queue.test.ts (+28 / -0) — przypadki ponowień i duplikatów'
  ];
  const gpFinalLines = gpLinesBase.concat([
    SA_GP_SEQ[1].line, SA_GP_SEQ[2].line, SA_GP_SEQ[3].line,
    '[wynik] 8/8 testów przeszło. Diff gotowy w wt/tests.'
  ]);
  const revFinalLines = [
    '[start] Przegląd tylko do odczytu na gałęzi wt/tests.',
    SA_REV_SEQ[0].line, SA_REV_SEQ[1].line, SA_REV_SEQ[2].line,
    '[wynik] 0 błędów blokujących, 1 drobna uwaga (timeout backoff).'
  ];
  const claudeBus = [
    makeSaMsg('Claude', 'Explore', 'claude', '', 'Znajdź wszystkie wywołania queue.add i przekazywane opcje retry.', 'handoff', 142),
    makeSaMsg('Claude', 'Explore', 'claude', '', 'Sprawdź helpery mockujące kolejkę w katalogu tests/.', 'handoff', 138),
    makeSaMsg('Explore', 'Claude', '', 'Explore', '3 miejsca: dispatch.ts:42, retry.ts:19, sync.ts:88. Lista plików gotowa.', 'result', 124),
    makeSaMsg('Explore', 'Claude', '', 'Explore', 'Istnieje createMockQueue() w tests/helpers/mockQueue.ts. Brak testów 429.', 'result', 117),
    makeSaMsg('Claude', 'general-purpose', 'claude', '', 'Napisz testy kolejki w worktree wt/tests na bazie znalezionych miejsc.', 'handoff', 110),
    makeSaMsg('general-purpose', 'Explore', '', 'general-purpose', 'Znajdź przykładowe ładunki webhooków z status 429 w tests/fixtures/.', 'handoff', 94),
    makeSaMsg('Explore', 'general-purpose', '', 'Explore', '3 gotowe pliki JSON, najpełniejszy: invoice-retry-429.json.', 'result', 85)
  ];
  if (finishAll) {
    claudeBus.push(
      makeSaMsg('general-purpose', 'Claude', '', 'general-purpose', '8/8 testów przeszło. Diff gotowy w wt/tests.', 'result', 26),
      makeSaMsg('Claude', 'reviewer', 'claude', '', 'Przejrzyj diff main..wt/tests pod kątem reguł CRM i timeoutów.', 'handoff', 24),
      makeSaMsg('reviewer', 'Claude', '', 'reviewer', 'Bez błędów blokujących. 1 drobna uwaga o timeoutcie w teście backoff.', 'result', 12)
    );
  }
  return {
    claude: {
      selected:'c-gp1',
      root:{
        id:'root', project:'acme-crm', title:'Kolejka webhooków · acme-crm', av:'claude', model:'Opus 5.5',
        branch:'feat/webhook-queue', baseTokensK:41.6, baseElapsed:258, saved:'równolegle: −3 min',
        brief:'Przeanalizuj obsługę kolejki webhooków w acme-crm, dopisz testy ponowień i błędu 429 w osobnym worktree, a następnie sprawdź diff przed scaleniem.',
        tools:[{name:'Task',count:4},{name:'Read',count:6},{name:'Bash',count:2}],
        lines:[
          '[sesja] Otwarto feat/webhook-queue w ~/acme-crm.',
          '> Task → Explore · szukaj użyć queue.add (Haiku 5.5, tylko odczyt)',
          '> Task → Explore · testy kolejki (Haiku 5.5, tylko odczyt)',
          '< Explore (2/2): zebrano 3 wywołania oraz createMockQueue()',
          '> Task → general-purpose · napisz test (Sonnet 5.5, wt/tests)',
          '> Task → reviewer · przegląd diffu (Opus 5.5, w kolejce)',
          finishAll ? '< general-purpose: 8/8 testów przeszło w wt/tests.' : '[stan] Czekam na zakończenie testów w wt/tests…',
          finishAll ? '< reviewer: 0 błędów blokujących, 1 drobna uwaga.' : '[stan] Po testach uruchomię przegląd diffu.'
        ],
        result:'Wszystkie sub-agenty zakończyły pracę. 8/8 testów przeszło, przegląd bez błędów blokujących.'
      },
      subs:[
        {
          id:'c-exp1', parentId:'root', parentLabel:'Claude', depth:1, type:'Explore', task:'szukaj użyć queue.add',
          model:'Haiku 5.5', readOnly:true, worktree:'', status:'done', elapsed:14, tokensK:8.2, currentTool:'', stepIdx:0,
          brief:'Znajdź wszystkie miejsca w repozytorium acme-crm, w których wywoływane jest queue.add. Zwróć listę plików, numery linii i przekazywane opcje retry. Nie modyfikuj plików.',
          tools:[{name:'Grep',count:6},{name:'Glob',count:3},{name:'Read',count:12}],
          lines:[
            '[start] Tryb tylko odczyt w ~/acme-crm.',
            '> Glob src/**/*.{ts,tsx} (48 plików)',
            '> Grep "queue.add(" src/ → 3 dopasowania',
            '> Read src/webhooks/dispatch.ts:28-64',
            '> Read src/webhooks/retry.ts:1-52',
            '> Read src/jobs/sync.ts:70-112',
            '> Grep "idempotencyKey" src/webhooks/ → 2 dopasowania',
            '[wynik] 3 wywołania queue.add; brak klucza idempotencji w retry.ts:19.'
          ],
          result:'Znaleziono 3 wywołania queue.add w 3 plikach (dispatch.ts:42, retry.ts:19, sync.ts:88). Brak wspólnego klucza idempotencji w retry.ts.'
        },
        {
          id:'c-exp2', parentId:'root', parentLabel:'Claude', depth:1, type:'Explore', task:'testy kolejki',
          model:'Haiku 5.5', readOnly:true, worktree:'', status:'done', elapsed:19, tokensK:6.4, currentTool:'', stepIdx:0,
          brief:'Sprawdź strukturę istniejących testów w katalogu tests/ i wskaż helpery do mockowania kolejki oraz bazy. Raport ma ułatwić napisanie testów regresji.',
          tools:[{name:'Glob',count:4},{name:'Read',count:9},{name:'Grep',count:2}],
          lines:[
            '[start] Tryb tylko odczyt w ~/acme-crm/tests.',
            '> Glob tests/**/*.test.ts (19 plików)',
            '> Glob tests/helpers/**/*.ts (4 pliki)',
            '> Read tests/helpers/mockQueue.ts',
            '> Read tests/setup.ts',
            '> Grep "429|Retry-After" tests/ → 0 dopasowań',
            '> Read tests/webhooks/dispatch.test.ts',
            '[wynik] Jest createMockQueue(); brak testów dla 429 i limitu 3 prób.'
          ],
          result:'Istnieje helper createMockQueue() w tests/helpers/mockQueue.ts. Brak testów dla limitu 3 ponowień i odpowiedzi 429.'
        },
        {
          id:'c-gp1', parentId:'root', parentLabel:'Claude', depth:1, type:'general-purpose', task:'napisz test',
          model:'Sonnet 5.5', readOnly:false, worktree:'wt/tests',
          status:finishAll ? 'done' : 'running', elapsed:finishAll ? 37 : 27,
          tokensK:finishAll ? 24.6 : 19.8, currentTool:finishAll ? '' : SA_GP_SEQ[0].tool, stepIdx:finishAll ? SA_GP_SEQ.length : 0,
          brief:'W osobnym worktree wt/tests dopisz testy kolejki webhooków: limit 3 prób, odpowiedź 429 z Retry-After i duplikat tego samego klucza. W razie potrzeby zleć Explore wyszukanie fixtures.',
          tools:finishAll ? [{name:'Read',count:12},{name:'Grep',count:4},{name:'Edit',count:2},{name:'Bash',count:2}] : SA_GP_SEQ[0].tools,
          lines:finishAll ? gpFinalLines : gpLinesBase,
          result:'Dodano 8 przypadków testowych w tests/queue.test.ts (limit 3 prób, 429 z Retry-After, duplikat klucza). 8/8 przeszło.'
        },
        {
          id:'c-rev1', parentId:'root', parentLabel:'Claude', depth:1, type:'reviewer', task:'przegląd diffu',
          model:'Opus 5.5', readOnly:false, worktree:'',
          status:finishAll ? 'done' : 'queued', elapsed:finishAll ? 8 : 0,
          tokensK:finishAll ? 11.4 : 0, currentTool:'', stepIdx:finishAll ? SA_REV_SEQ.length : 0,
          brief:'Przejrzyj diff między main a wt/tests pod kątem reguł CRM, wyścigów przy ponowieniach oraz kompletności asercji. Zwróć listę konkretnych uwag z numerami linii.',
          tools:finishAll ? [{name:'Bash',count:1},{name:'Read',count:2}] : [],
          lines:finishAll ? revFinalLines : ['[kolejka] Czeka na zakończenie general-purpose · napisz test.'],
          result:'Przegląd zakończony: 0 błędów blokujących. Jedna drobna uwaga: zwiększ timeout w teście backoff z 50 ms do 100 ms.'
        },
        {
          id:'c-exp3', parentId:'c-gp1', parentLabel:'general-purpose', depth:2, type:'Explore', task:'fixtures',
          model:'Haiku 5.5', readOnly:true, worktree:'', status:'done', elapsed:9, tokensK:3.1, currentTool:'', stepIdx:0,
          brief:'Znajdź gotowe przykłady ładunków webhooków w tests/fixtures/, które zawierają pole idempotencyKey i status 429. Zwróć tylko ścieżki i podsumowanie pól.',
          tools:[{name:'Glob',count:2},{name:'Read',count:5}],
          lines:[
            '[start] Poziom zagnieżdżenia 2 z maks. 2 (tylko odczyt).',
            '> Glob tests/fixtures/webhooks/*.json (6 plików)',
            '> Read tests/fixtures/webhooks/invoice-created.json',
            '> Read tests/fixtures/webhooks/invoice-retry-429.json',
            '> Read tests/fixtures/webhooks/duplicate-event.json',
            '> Read tests/fixtures/webhooks/timeout-503.json',
            '[wynik] 3 pasujące pliki; najpełniejszy: invoice-retry-429.json.'
          ],
          result:'3 gotowe pliki JSON w tests/fixtures/webhooks/. Najpełniejszy: invoice-retry-429.json.'
        }
      ],
      bus:claudeBus
    },
    codex: {
      selected:'x-test1',
      root:{
        id:'root', project:'shop-frontend', title:'Walidacja faktur · shop-frontend', av:'codex', model:'gpt-6.3',
        branch:'fix/invoice-vat', baseTokensK:22.4, baseElapsed:114, saved:'równolegle: −1 min',
        brief:'Popraw walidację numeru NIP i stawek VAT w formularzu faktury. Uruchom testy w worktree i zweryfikuj zgodność ze schematem Zod.',
        tools:[{name:'Task',count:3},{name:'Read',count:4}],
        lines:[
          '[sesja] Otwarto fix/invoice-vat w ~/shop-frontend.',
          '> Task → Explore · walidatory NIP (gpt-6.3-mini, tylko odczyt)',
          '> Task → tests · testy formularza (gpt-6.3, wt/vat-tests)',
          '< tests: 1 asercja nie przeszła (NIP z myślnikami)',
          '[stan] reviewer · zgodność Zod wstrzymany w kolejce.'
        ],
        result:'Czekam na poprawkę walidacji NIP przed uruchomieniem przeglądu schematu.'
      },
      subs:[
        {
          id:'x-exp1', parentId:'root', parentLabel:'Codex', depth:1, type:'Explore', task:'walidatory NIP',
          model:'gpt-6.3-mini', readOnly:true, worktree:'', status:'done', elapsed:11, tokensK:5.8, currentTool:'', stepIdx:0,
          brief:'Zlokalizuj wszystkie funkcje sprawdzające poprawność NIP w katalogu src/lib/ oraz komponentach formularza faktury.',
          tools:[{name:'Grep',count:4},{name:'Read',count:6}],
          lines:[
            '[start] Tryb tylko odczyt w ~/shop-frontend.',
            '> Grep "isValidNip|nipSchema" src/',
            '> Read src/lib/tax.ts:1-60',
            '> Read src/components/InvoiceForm.tsx:88-140',
            '> Read src/schemas/invoice.ts:1-48',
            '[wynik] 2 miejsca walidacji; formatowanie myślników tylko w InvoiceForm.'
          ],
          result:'Walidacja jest w src/lib/tax.ts i src/schemas/invoice.ts. Normalizacja myślników odbywa się dopiero przy wysyłce.'
        },
        {
          id:'x-test1', parentId:'root', parentLabel:'Codex', depth:1, type:'tests', task:'testy formularza',
          model:'gpt-6.3', readOnly:false, worktree:'wt/vat-tests', status:'failed', elapsed:24, tokensK:12.1, currentTool:'', stepIdx:0,
          brief:'Uruchom testy formularza faktury w osobnym worktree wt/vat-tests i sprawdź przypadki brzegowe dla NIP oraz stawki 23% i zw.',
          tools:[{name:'Read',count:7},{name:'Bash',count:2}],
          lines:[
            '[start] Kontekst utworzony w worktree wt/vat-tests.',
            '> Read src/schemas/invoice.ts',
            '> Read tests/invoice-form.test.tsx',
            '> Bash pnpm test invoice-form',
            'FAIL tests/invoice-form.test.tsx > akceptuje NIP z myślnikami',
            '[błąd] Oczekiwano true, otrzymano false (znak "-" nieusunięty przed regex).'
          ],
          result:'1 z 6 testów nie przeszedł: invoiceSchema odrzuca NIP z myślnikami przed normalizacją.'
        },
        {
          id:'x-rev1', parentId:'root', parentLabel:'Codex', depth:1, type:'reviewer', task:'zgodność Zod',
          model:'gpt-6.3', readOnly:false, worktree:'', status:'queued', elapsed:0, tokensK:0, currentTool:'', stepIdx:0,
          brief:'Porównaj schemat invoiceSchema po poprawce z kontraktem API backendu faktur. Zgłoś niezgodne pola opcjonalne.',
          tools:[],
          lines:['[kolejka] Czeka na przejście testów formularza w wt/vat-tests.'],
          result:''
        }
      ],
      bus:[
        makeSaMsg('Codex', 'Explore', 'codex', '', 'Znajdź wszystkie walidatory NIP w src/.', 'handoff', 95),
        makeSaMsg('Explore', 'Codex', '', 'Explore', '2 miejsca: src/lib/tax.ts i src/schemas/invoice.ts.', 'result', 82),
        makeSaMsg('Codex', 'tests', 'codex', '', 'Uruchom testy formularza faktury w wt/vat-tests.', 'handoff', 68),
        makeSaMsg('tests', 'Codex', '', 'tests', 'Błąd: 1/6 testów nie przeszedł (NIP z myślnikami).', 'result', 41)
      ]
    },
    gemini: {
      selected:'g-gp1',
      root:{
        id:'root', project:'mmcad', title:'Mapa tras dostaw · mmcad', av:'gemini', model:'Gemini Pro',
        branch:'refactor/routes', baseTokensK:18.2, baseElapsed:86, saved:'równolegle: −2 min',
        brief:'Uporządkuj typy GeoJSON dla modułu tras dostaw w mmcad, zachowując zgodność z istniejącym parserem współrzędnych.',
        tools:[{name:'Task',count:2},{name:'Read',count:5}],
        lines:[
          '[sesja] Otwarto refactor/routes w ~/mmcad.',
          '> Task → Explore · moduł tras (Gemini Flash, tylko odczyt)',
          '< Explore: zmapowano 5 plików i 2 wspólne interfejsy',
          '> Task → general-purpose · typy GeoJSON (Gemini Pro, wt/geojson)',
          '< general-purpose: typy wyodrębnione, typecheck czysty',
          '[wynik] Gotowe do przeglądu.'
        ],
        result:'Oba sub-agenty zakończyły pracę. Typecheck przeszedł bez błędów.'
      },
      subs:[
        {
          id:'g-exp1', parentId:'root', parentLabel:'Gemini', depth:1, type:'Explore', task:'moduł tras',
          model:'Gemini Flash', readOnly:true, worktree:'', status:'done', elapsed:16, tokensK:7.4, currentTool:'', stepIdx:0,
          brief:'Przeskanuj moduł tras dostaw i wypisz wszystkie miejsca definiujące struktury punktów, odcinków oraz warstw GeoJSON.',
          tools:[{name:'Glob',count:3},{name:'Grep',count:4},{name:'Read',count:8}],
          lines:[
            '[start] Tryb tylko odczyt w ~/mmcad/src/routes.',
            '> Glob src/routes/**/*.ts (12 plików)',
            '> Grep "FeatureCollection|LineString" src/routes/',
            '> Read src/routes/geometry.ts',
            '> Read src/routes/layer.ts',
            '[wynik] 5 plików używa własnych duplikatów typów GeoJSON.'
          ],
          result:'Zmapowano 5 plików i 2 wspólne interfejsy do przeniesienia do src/routes/types.ts.'
        },
        {
          id:'g-gp1', parentId:'root', parentLabel:'Gemini', depth:1, type:'general-purpose', task:'typy GeoJSON',
          model:'Gemini Pro', readOnly:false, worktree:'wt/geojson', status:'done', elapsed:32, tokensK:14.9, currentTool:'', stepIdx:0,
          brief:'Wydziel wspólne typy GeoJSON do src/routes/types.ts w worktree wt/geojson i podmień lokalne deklaracje w 5 plikach.',
          tools:[{name:'Read',count:6},{name:'Edit',count:5},{name:'Bash',count:1}],
          lines:[
            '[start] Kontekst utworzony w worktree wt/geojson.',
            '> Read src/routes/geometry.ts',
            '> Edit src/routes/types.ts (+62 / -0)',
            '> Edit src/routes/layer.ts (+3 / -18)',
            '> Edit src/routes/parser.ts (+4 / -14)',
            '> Bash pnpm typecheck → 0 błędów',
            '[wynik] Wspólne typy wdrożone w 5 plikach.'
          ],
          result:'Wyodrębniono typy GeoJSON do src/routes/types.ts. pnpm typecheck zwrócił 0 błędów.'
        }
      ],
      bus:[
        makeSaMsg('Gemini', 'Explore', 'gemini', '', 'Zmapuj definicje GeoJSON w module tras dostaw.', 'handoff', 92),
        makeSaMsg('Explore', 'Gemini', '', 'Explore', '5 plików duplikuje typy FeatureCollection i LineString.', 'result', 74),
        makeSaMsg('Gemini', 'general-purpose', 'gemini', '', 'Wydziel wspólne typy do src/routes/types.ts w wt/geojson.', 'handoff', 58),
        makeSaMsg('general-purpose', 'Gemini', '', 'general-purpose', 'Gotowe w 5 plikach. Typecheck przeszedł bez błędów.', 'result', 22)
      ]
    }
  };
}

// Clean right-angle layout in local 796px coordinate space (readable at 1228x824).
function subTreeLayout(root, subs) {
  const planeW = 796, rootW = 336, rootH = 64, rootX = (planeW - rootW) / 2, rootY = 10;
  const rootBottom = rootY + rootH, rootCx = rootX + rootW / 2;
  const topSubs = subs.filter(n => n.depth === 1);
  const childSubs = subs.filter(n => n.depth === 2);
  const cardW = 184, cardH = 138, gap = topSubs.length <= 3 ? 28 : 12;
  const totalW = topSubs.length * cardW + Math.max(0, topSubs.length - 1) * gap;
  const startX = (planeW - totalW) / 2, row1Y = 112, busY = 92;
  const placed = {};
  const nodes = [];
  const edges = [];
  const edgeColor = st => st === 'done' ? 'var(--emerald)' : st === 'running' || st === 'waiting' ? 'var(--amber)' : st === 'failed' || st === 'stopped' ? 'var(--rose)' : 'var(--hairline-strong)';
  const parentAnyDone = topSubs.some(n => n.status === 'done');
  const parentAnyRun = topSubs.some(n => n.status === 'running' || n.status === 'waiting');
  const trunkColor = parentAnyRun ? 'var(--amber)' : parentAnyDone ? 'var(--emerald)' : 'var(--hairline-strong)';
  edges.push({d:'M ' + rootCx + ' ' + rootBottom + ' V ' + busY, stroke:trunkColor, hasPorts:true, x1:rootCx, y1:rootBottom, x2:rootCx, y2:busY});
  if (topSubs.length > 1) {
    const firstCx = startX + cardW / 2;
    const lastCx = startX + (topSubs.length - 1) * (cardW + gap) + cardW / 2;
    edges.push({d:'M ' + firstCx + ' ' + busY + ' H ' + lastCx, stroke:'var(--hairline-strong)', hasPorts:false, x1:firstCx, y1:busY, x2:lastCx, y2:busY});
  }
  topSubs.forEach((n, i) => {
    const x = startX + i * (cardW + gap), y = row1Y, cx = x + cardW / 2;
    placed[n.id] = {x, y, w:cardW, h:cardH};
    nodes.push({...n, x, y, w:cardW, h:cardH});
    edges.push({d:'M ' + cx + ' ' + busY + ' V ' + y, stroke:edgeColor(n.status), hasPorts:true, x1:cx, y1:busY, x2:cx, y2:y});
  });
  let maxBottom = row1Y + cardH, depthNote = null;
  childSubs.forEach(c => {
    const p = placed[c.parentId];
    if (!p) return;
    const w = 184, h = 100, x = p.x + 24, y = p.y + p.h + 22;
    const ax = p.x + 14, py = p.y + p.h, cy = y + h / 2;
    nodes.push({...c, x, y, w, h});
    edges.push({d:'M ' + ax + ' ' + py + ' V ' + cy + ' H ' + x, stroke:edgeColor(c.status), hasPorts:true, x1:ax, y1:py, x2:x, y2:cy});
    if (y + h > maxBottom) maxBottom = y + h;
    depthNote = {x:Math.min(planeW - 170, x + w + 14), y:y + 24, level:'2 / 2', text:'Limit zagnieżdżenia: 2'};
  });
  return {
    rootBox:{x:rootX, y:rootY, w:rootW, h:rootH},
    nodes, edges, depthNote, height:maxBottom + 12
  };
}
class Component extends DCLogic {
  constructor(props) {
    super(props);
    this.jobs = new Map();
    const quiet = reducedMotion();
    this.state = {
      selected:'', editing:false, menu:false, filter:0, draft:'', resolved:{}, notice:'',
      viewMode:'team', saAgent:'claude', saData:isBrowserPreview() ? makeSubSets(quiet) : Object.fromEntries(SA_AGENTS.map(a => [a.id, {selected:'root',root:{id:'root',av:a.id,tools:[],lines:[],baseTokensK:0,baseElapsed:0},subs:[],bus:[]}])),
      saExpanded:false, saAutoClose:false, saMaxPar:4, saAskApprove:true,
      saBusFilter:0, saDraft:''
    };
  }
  later(key, delay, fn) {
    if (reducedMotion()) { fn(); return; }
    const timer = setTimeout(() => { this.jobs.delete(timer); fn(); }, delay);
    this.jobs.set(timer,key);
  }
  cancel(key) {
    this.jobs.forEach((value,timer) => {
      if (!key || key === value) { clearTimeout(timer); this.jobs.delete(timer); }
    });
  }
  componentWillUnmount() { this.cancel(); }
  inform(text) {
    const toast = this.props.toast || (() => {});
    if (this.props.toast) { toast(text); return; }
    this.cancel('notice');
    this.setState({notice:text});
    if (!reducedMotion()) this.later('notice',3300,() => this.setState({notice:''}));
  }
  startSubTimers(force) {
    if (reducedMotion()) return;
    this.cancel('sa-elapsed');
    this.cancel('sa-step');
    if (!force && this.state.viewMode !== 'sub') return;
    if (!this.state.saData.claude.subs.some(n => n.status === 'running')) return;
    this.saElapsedLoop();
    this.saStepLoop();
  }
  saElapsedLoop() {
    if (reducedMotion()) return;
    this.later('sa-elapsed', 1000, () => {
      if (this.state.viewMode !== 'sub') return;
      if (!this.state.saData.claude.subs.some(n => n.status === 'running')) return;
      this.setState(prev => {
        if (prev.viewMode !== 'sub') return prev;
        const claude = prev.saData.claude;
        const subs = claude.subs.map(n => n.status === 'running' ? {...n, elapsed:n.elapsed + 1} : n);
        return {saData:{...prev.saData, claude:{...claude, subs}}};
      });
      this.saElapsedLoop();
    });
  }
  saStepLoop() {
    if (reducedMotion()) return;
    this.later('sa-step', 2500, () => {
      if (this.state.viewMode !== 'sub') return;
      const curSubs = this.state.saData.claude.subs;
      const curGp = curSubs.find(n => n.id === 'c-gp1');
      const curRev = curSubs.find(n => n.id === 'c-rev1');
      const gpRunning = !!(curGp && curGp.status === 'running');
      const revRunning = !!(curRev && curRev.status === 'running');
      if (!gpRunning && !revRunning) { this.cancel('sa-elapsed'); return; }
      const willContinue = gpRunning
        ? (curGp.stepIdx + 1 < SA_GP_SEQ.length || (curRev && curRev.status === 'queued'))
        : (curRev.stepIdx + 1 < SA_REV_SEQ.length);
      this.setState(prev => {
        if (prev.viewMode !== 'sub') return prev;
        const claude = prev.saData.claude;
        let subs = claude.subs;
        let bus = claude.bus;
        const gp = subs.find(n => n.id === 'c-gp1');
        const rev = subs.find(n => n.id === 'c-rev1');
        if (gp && gp.status === 'running') {
          const nextIdx = gp.stepIdx + 1;
          if (nextIdx < SA_GP_SEQ.length) {
            const st = SA_GP_SEQ[nextIdx];
            subs = subs.map(n => n.id === 'c-gp1' ? {...n, stepIdx:nextIdx, currentTool:st.tool, tokensK:st.tokensK, tools:st.tools, lines:n.lines.concat(st.line)} : n);
          } else {
            subs = subs.map(n => {
              if (n.id === 'c-gp1') {
                return {...n, status:'done', currentTool:'', tokensK:24.6, stepIdx:SA_GP_SEQ.length, lines:n.lines.concat('[wynik] 8/8 testów przeszło. Diff gotowy w wt/tests.')};
              }
              if (n.id === 'c-rev1' && n.status === 'queued') {
                const rst = SA_REV_SEQ[0];
                return {...n, status:'running', elapsed:0, stepIdx:0, currentTool:rst.tool, tokensK:rst.tokensK, tools:rst.tools, lines:['[start] Przegląd tylko do odczytu na gałęzi wt/tests.', rst.line]};
              }
              return n;
            });
            bus = bus.concat(
              makeSaMsg('general-purpose', 'Claude', '', 'general-purpose', '8/8 testów przeszło. Diff gotowy w wt/tests.', 'result', 0),
              makeSaMsg('Claude', 'reviewer', 'claude', '', 'Przejrzyj diff main..wt/tests pod kątem reguł CRM i timeoutów.', 'handoff', 0)
            );
          }
        } else if (rev && rev.status === 'running') {
          const nextIdx = rev.stepIdx + 1;
          if (nextIdx < SA_REV_SEQ.length) {
            const st = SA_REV_SEQ[nextIdx];
            subs = subs.map(n => n.id === 'c-rev1' ? {...n, stepIdx:nextIdx, currentTool:st.tool, tokensK:st.tokensK, tools:st.tools, lines:n.lines.concat(st.line)} : n);
          } else {
            subs = subs.map(n => n.id === 'c-rev1' ? {...n, status:'done', currentTool:'', tokensK:11.4, stepIdx:SA_REV_SEQ.length, lines:n.lines.concat('[wynik] 0 błędów blokujących, 1 drobna uwaga (timeout backoff).')} : n);
            bus = bus.concat(makeSaMsg('reviewer', 'Claude', '', 'reviewer', 'Bez błędów blokujących. 1 drobna uwaga o timeoutcie w teście backoff.', 'result', 0));
          }
        }
        return {saData:{...prev.saData, claude:{...claude, subs, bus}}};
      });
      if (willContinue) this.saStepLoop();
      else this.cancel('sa-elapsed');
    });
  }
  renderVals() {
    const go = this.props.go || (() => {});
    const s = this.state;
    const preview = isBrowserPreview();
    const layoutCfg = this.props.layout || {};
    const act = this.props.actions || {};
    const wf = this.props.workflow;
    const saveOrchestration = async (patch, previewPatch, message) => {
      try {
        if (preview) this.setState(previewPatch);
        else if (act.patchLayout) await act.patchLayout(patch);
        else throw new Error(this.tr(nativePl["native.unavailable"]));
        this.inform(message);
      } catch (e) { this.inform(String(e)); }
    };
    // Sub-agents mode view model (real chat sub-agents / workflow nodes in Tauri)
    const isTeam = s.viewMode === 'team';
    const realSets = preview ? null : buildRealSubagentSets(this.props.threads || [], wf, this.props.bus || [], this.props.projectName || '', this.props.projectPath);
    const activeSets = preview ? s.saData : realSets;
    const saMeta = SA_AGENTS.find(a => a.id === s.saAgent) || SA_AGENTS[0];
    const baseSaSet = activeSets[s.saAgent] || activeSets.claude;
    const saSelected = (s.saData[s.saAgent] && s.saData[s.saAgent].selected) || baseSaSet.selected || 'root';
    const saSet = preview ? baseSaSet : { ...baseSaSet, selected: saSelected };
    const hasRealSubs = preview || saSet.subs.length > 0;
    const isSub = s.viewMode === 'sub' && hasRealSubs;
    const saAutoClose = preview ? s.saAutoClose : !!layoutCfg.autoCloseWorkers;
    const saMaxPar = preview ? s.saMaxPar : (layoutCfg.nestLimit || 4);
    const saAskApprove = false;
    const saLayout = subTreeLayout(saSet.root, saSet.subs);
    const saDepthNote = saLayout.depthNote
      ? { ...saLayout.depthNote, level: '2 / ' + saMaxPar, text: this.tr('Limit zagnieżdżenia: {n}', { n: saMaxPar }) }
      : null;
    const topSubs = saSet.subs.filter(n => n.depth === 1);
    const nestedCount = saSet.subs.filter(n => n.depth > 1).length;
    const countSt = st => topSubs.filter(n => n.status === st).length;
    const saDone = countSt('done'), saRun = countSt('running') + countSt('waiting'), saQueued = countSt('queued');
    const saFailed = countSt('failed'), saStopped = countSt('stopped');
    let saSummaryText = topSubs.length + ' sub-agentów · ' + saDone + ' skończyło · ' + saRun + ' pracuje · ' + saQueued + ' czeka';
    if (saFailed) saSummaryText += ' · ' + saFailed + ' błąd';
    if (saStopped) saSummaryText += ' · ' + saStopped + ' zatrzymano';
    const saNestedNote = nestedCount ? '(+' + nestedCount + ' zagnieżdżony)' : '';
    const subTokSum = saSet.subs.reduce((acc, n) => acc + (n.tokensK || 0), 0);
    const totalTokK = saSet.root.baseTokensK === null ? null : saSet.root.baseTokensK + subTokSum;
    const unknownMetrics = this.tr("Brak danych o czasie i tokenach");
    const saRootState = saRun ? 'running' : saFailed ? 'failed' : saStopped ? 'stopped' : saDone === topSubs.length ? 'done' : 'queued';
    const saOverall = SA_STATUS[saRootState];
    const saRoot = {
      ...saSet.root, ...saLayout.rootBox,
      meta:saSet.root.model + ' · ' + (totalTokK === null ? unknownMetrics : fmtTokShort(totalTokK) + (saSet.root.baseElapsed === null ? '' : ' · ' + fmtSec(saSet.root.baseElapsed))),
      selected:saSet.selected === 'root',
      pick:() => this.setState(prev => ({saExpanded:false, saData:{...prev.saData, [prev.saAgent]:{...prev.saData[prev.saAgent], selected:'root'}}}))
    };
    const saNodes = saLayout.nodes.map(n => {
      const st = SA_STATUS[n.status] || SA_STATUS.queued;
      const isRunning = n.status === 'running';
      const autoClosedBadge = preview && n.depth === 1 && n.status === 'done' && saAutoClose && !n.worktree;
      return {
        ...n, ...saTypeFlags(n.type, 'is'),
        parentAv:saSet.root.av,
        statusColor:st.color, statusText:st.text, dotCls:st.pulse ? 'live-dot' : '',
        isRunning, autoClosedBadge,
        hasBadges:!!(n.readOnly || n.worktree || autoClosedBadge),
        metricsLabel:n.elapsed === null || n.tokensK === null ? unknownMetrics : n.status === 'queued' ? '— · 0 tok.' : fmtSec(n.elapsed) + ' · ' + fmtTokShort(n.tokensK),
        tileCls:n.depth === 2 ? 'sa-tile--sm' : '',
        tightCls:n.depth === 2 ? 'sa-pick--tight' : '',
        selected:saSet.selected === n.id,
        pick:() => this.setState(prev => ({saExpanded:false, saData:{...prev.saData, [prev.saAgent]:{...prev.saData[prev.saAgent], selected:n.id}}}))
      };
    });
    const pickedSub = saSet.subs.find(n => n.id === saSet.selected);
    const isRootSel = !pickedSub;
    const rawSel = pickedSub || saSet.root;
    const selStatusKey = pickedSub ? pickedSub.status : saRootState;
    const selSt = SA_STATUS[selStatusKey] || SA_STATUS.queued;
    const allLines = rawSel.lines || [];
    const shownLines = s.saExpanded ? allLines : allLines.slice(-6);
    const saSel = {
      ...saTypeFlags(pickedSub ? pickedSub.type : '', 'is'),
      isRoot:isRootSel, isSub:!isRootSel,
      parentAv:saSet.root.av,
      title:pickedSub ? pickedSub.type + ' · ' + pickedSub.task : saSet.root.title,
      model:rawSel.model,
      statusColor:selSt.color, statusText:selSt.text, dotCls:selSt.pulse ? 'live-dot' : '',
      detailMetrics:pickedSub
        ? (pickedSub.elapsed === null || pickedSub.tokensK === null ? unknownMetrics : pickedSub.status === 'queued' ? '0 tok.' : fmtSec(pickedSub.elapsed) + ' · ' + fmtTokFull(pickedSub.tokensK))
        : totalTokK === null ? unknownMetrics : (saSet.root.baseElapsed === null ? '' : fmtSec(saSet.root.baseElapsed) + ' · ') + fmtTokFull(totalTokK),
      readOnly:pickedSub ? !!pickedSub.readOnly : false,
      worktree:pickedSub ? pickedSub.worktree : '',
      brief:rawSel.brief,
      tools:(rawSel.tools || []).map(t => t.name + ' ×' + t.count),
      noTools:!(rawSel.tools && rawSel.tools.length),
      hasResult:isRootSel ? saDone === topSubs.length : (pickedSub.status === 'done' || pickedSub.status === 'failed'),
      resultTone:selStatusKey === 'failed' ? 'failed' : 'done',
      resultTitle:isRootSel
        ? 'Podsumowanie sesji'
        : selStatusKey === 'failed'
          ? 'Błąd → wrócił do ' + pickedSub.parentLabel
          : 'Wynik → wrócił do ' + pickedSub.parentLabel,
      resultText:rawSel.result || '',
      transcriptLabel:s.saExpanded ? 'Pełny transkrypt (' + allLines.length + ' linii)' : 'Ostatnie ' + shownLines.length + ' z ' + allLines.length + ' linii',
      termCls:s.saExpanded ? 'sa-term--full' : '',
      lines:shownLines
    };
    const saCannotStop = !preview ? saSet.source !== 'workflow' || !!pickedSub || saRun === 0 : pickedSub ? pickedSub.status !== 'running' : saRun === 0;
    const saStop = () => {
      if (saCannotStop) return;
      if (!preview) {
        if (wf && act.stop) act.stop();
        return;
      }
      const agentKey = s.saAgent;
      const targetIds = pickedSub ? [pickedSub.id] : saSet.subs.filter(n => n.status === 'running').map(n => n.id);
      const label = pickedSub ? pickedSub.type + ' · ' + pickedSub.task : saSet.root.title;
      this.setState(prev => {
        const cur = prev.saData[agentKey];
        const subs = cur.subs.map(n => targetIds.includes(n.id)
          ? {...n, status:'stopped', currentTool:'', lines:n.lines.concat('[zatrzymano] Przerwano na żądanie. Zmiany w worktree zachowane.')}
          : n);
        const targetLabel = pickedSub ? pickedSub.type : 'aktywnych sub-agentów';
        const bus = cur.bus.concat(makeSaMsg('Ty', targetLabel, 'adam', '', 'Zatrzymano przed zakończeniem.', 'handoff', 0));
        return {saData:{...prev.saData, [agentKey]:{...cur, subs, bus}}};
      });
      if (agentKey === 'claude') {
        const stillAny = saSet.subs.some(n => n.status === 'running' && !targetIds.includes(n.id));
        if (!stillAny) { this.cancel('sa-elapsed'); this.cancel('sa-step'); }
      }
      this.inform('Zatrzymano sub-agenta: ' + label);
    };
    const saOpenSessions = () => {
      go('sesje');
      if (!this.props.go) this.inform('Otwieram w Sesjach · ' + saSel.title);
    };
    const saBusMessages = saSet.bus
      .filter(m => !s.saBusFilter || (s.saBusFilter === 1 && m.kind === 'handoff') || (s.saBusFilter === 2 && m.kind === 'result'))
      .map(m => ({
        ...m, ...saTypeFlags(m.fromType, 'from'),
        fromIsAv:!!m.fromAv, fromIsSub:!m.fromAv
      }));
    const saSend = () => {
      const text = s.saDraft.trim();
      if (!text) return;
      if (!isBrowserPreview()) {
        if (saSet.source === 'workflow' && wf && act.busSend) {
          this.setState({ saDraft:'', saBusFilter:0 });
          act.busSend(text);
        } else {
          this.inform(this.tr('Brak aktywnego workflow do wysłania wiadomości.'));
        }
        return;
      }
      const agentKey = s.saAgent, short = saMeta.short, av = saSet.root.av;
      this.setState(prev => {
        const cur = prev.saData[agentKey];
        return {
          saDraft:'', saBusFilter:0,
          saData:{...prev.saData, [agentKey]:{...cur, bus:cur.bus.concat(makeSaMsg('Ty', short, 'adam', '', text, 'handoff', 0))}}
        };
      });
      const replyFn = () => this.setState(prev => {
        const cur = prev.saData[agentKey];
        return {
          saData:{...prev.saData, [agentKey]:{...cur, bus:cur.bus.concat(makeSaMsg(short, 'Ty', av, '', 'Przyjąłem wskazówkę. Uwzględnię ją w tej sesji.', 'result', 0))}}
        };
      });
      if (reducedMotion()) replyFn();
      else this.later('sa-reply', 900, replyFn);
    };
    const saBusStatus = {
      text:saRun ? 'Na żywo' : saFailed ? 'Wymaga uwagi' : saStopped ? 'Zatrzymano' : 'Zakończono',
      color:saOverall.color, dotBg:saOverall.dotBg, dotCls:saOverall.pulse ? 'live-dot' : ''
    };
    const modePickTeam = () => {
      this.cancel('sa-elapsed');
      this.cancel('sa-step');
      this.setState({viewMode:'team', menu:false});
    };
    const modePickSub = () => {
      this.setState({viewMode:'sub', menu:false, dialog:false});
      this.startSubTimers(true);
    };


    // Team view: real workflow, bus and actions from props
    const tr = (t, v) => this.tr(t, v);
    const runState = this.props.runState || 'idle';
    const steps = wf ? wf.nodes : [];
    const edgesIn = wf ? wf.edges : [];
    const layout = graphLayout(steps, edgesIn);
    const wantedId = s.selected || this.props.initialNodeId || '';
    const selIdx = Math.max(0, steps.findIndex(n => n.id === wantedId));
    const current = steps[selIdx];
    const live = runState === 'running' || runState === 'paused';
    const phase = overallState(runState, steps);
    const look = st => ({ ...STATUS[st], text:tr(STATUS[st].text) });
    const completed = steps.filter(n => n.status === 'completed').length;
    const choose = id => this.setState({ selected:id, menu:false });
    const waitingNode = steps.find(n => n.status === 'waiting');
    const nodes = steps.map((n, i) => {
      const st = nodeState(n.status), status = look(st), decision = n.decisionId;
      return {
        ...n, ...layout.boxes[i], live:st === 'live', status, selected:i === selIdx,
        avatarState:mapAvatarState({ status:st === 'live' ? 'running' : st === 'wait' ? 'waiting' : st === 'failed' || st === 'stopped' || st === 'rejected' ? 'error' : 'idle' }),
        index:String(i + 1).padStart(2, '0'), delay:i * 55, avatar:n.agent, name:agentName(n.agent),
        approval:st === 'wait' && !!decision, track:st === 'queued' ? 'var(--hairline-strong)' : status.color,
        className:st === 'live' ? 'cyan-glow live-border' : st === 'wait' ? 'amber-glow live-border is-amber' : st === 'done' ? 'node--done' : '',
        pick:() => choose(n.id),
        // bound to this node, so a second waiting gate answers itself, never the first one
        approve:() => decision && act.approve?.(n.id, decision, true), reject:() => decision && act.approve?.(n.id, decision, false)
      };
    });
    const node = nodes[selIdx];
    const account = current ? (this.props.accounts || []).find(a => a.agent === current.agent && a.id === current.accountId) : null;
    const mode = current ? MODES.find(m => m.id === current.mode) : null;
    const stateOf = current ? nodeState(current.status) : 'queued';
    const sel = current ? {
      ...node, accountId:current.accountId, requireApproval:current.requireApproval,
      agentName:agentName(current.agent), account:account ? account.name : tr('Konto domyślne'), where:tr(mode.where),
      path:nodePath(wf, current),
      tags:[tr(mode.name)].concat(current.requireApproval ? [tr('Wymaga zgody')] : []),
      command:'$ ' + (current.task || current.role),
      output:stateOf === 'done' || stateOf === 'failed' ? (current.summary || look(stateOf).text) :
        stateOf === 'live' ? tr('{task} w toku', { task:current.role }) : stateOf === 'wait' ? tr('Czekam na Twoją zgodę.') : look(stateOf).text,
      tone:stateOf === 'done' ? 't-emerald' : stateOf === 'live' ? 't-accent' : stateOf === 'wait' ? 't-amber' : stateOf === 'failed' || stateOf === 'stopped' || stateOf === 'rejected' ? 't-rose' : 'muted'
    } : { agent:'claude', agentName:'', account:'', where:'', path:'', tags:[], command:'', output:'', tone:'muted', live:false, avatarState:'idle', index:'', role:'', task:'', accountId:'', requireApproval:false };
    const terminal = () => { go('sesje'); if (!this.props.go) this.inform(tr('Terminal · {path}', { path:sel.path })); };
    const patch = p => current && act.patch && act.patch(current.id, p);
    const trees = nodes.filter(n => n.mode === 'worktree').map(n => ({
      ...n, branch:'wf/' + wf.id + '-' + n.id, name:n.name, active:n.selected, title:nodePath(wf, n), pick:n.pick, status:n.status, live:n.live
    }));
    const messages = (this.props.bus || []).filter(m => inFilter(m, s.filter)).map(m => {
      const from = party(m.from, steps), to = party(m.to, steps);
      const note = m.kind === 'finding';
      return {
        ...m, from:from.avatar, fromName:['human', 'all'].includes(m.from) ? tr(from.name) : from.name, fromColor:from.color, to:to.avatar, toName:['human', 'all'].includes(m.to) ? tr(to.name) : to.name, toColor:to.color,
        hasAvatar:to.hasAvatar, time:clock(m.ts), text:m.content, hasNote:note && !s.resolved[m.id], resolution:s.resolved[m.id] || '',
        effect:Date.now() - Date.parse(m.ts) < 2500 ? 'flash' : '',
        apply:() => { this.setState(p => ({ resolved:{ ...p.resolved, [m.id]:tr('Zastosowano poprawkę') } })); act.busSend && act.busSend(tr('Zastosuj poprawkę: {text}', { text:m.content })); this.inform(tr('Zastosowano poprawkę')); },
        skip:() => { this.setState(p => ({ resolved:{ ...p.resolved, [m.id]:tr('Pominięto uwagę') } })); this.inform(tr('Pominięto uwagę')); }
      };
    });
    const send = () => {
      const text = s.draft.trim();
      if (!text) return;
      this.setState({ draft:'', filter:0 });
      act.busSend && act.busSend(text);
    };
    const accountsOf = current ? [{ id:'', name:tr('Konto domyślne') }].concat((this.props.accounts || []).filter(a => a.agent === current.agent).map(a => ({ id:a.id, name:a.name }))) : [];

    return {
      subUnavailable:!preview && s.viewMode === 'sub' && !hasRealSubs,
      subEmpty:this.tr(nativePl["native.subagents"]),
      isTeam, isSub, modePickTeam, modePickSub,
      saAgents:SA_AGENTS.map(a => ({id:a.id, label:preview ? a.label : a.full, active:s.saAgent === a.id, pick:() => this.setState({saAgent:a.id, saExpanded:false, saBusFilter:0})})),
      saRoot, saOverall, saSummaryText, saNestedNote,
      saTokensTotal:totalTokK === null ? unknownMetrics : fmtTokFull(totalTokK), saSavedTime:saSet.root.saved,
      saHeight:saLayout.height, saViewBox:'0 0 796 ' + saLayout.height,
      saEdges:saLayout.edges, saNodes, saDepthNote,
      saSel, saExpandLabel:s.saExpanded ? 'Zwiń transkrypt' : 'Pokaż transkrypt',
      saToggleExpand:() => this.setState({saExpanded:!s.saExpanded}),
      saOpenSessions, saStop, saCannotStop,
      saAutoClose,
      saToggleAutoClose:() => {
        const next = !saAutoClose;
        return saveOrchestration({autoCloseWorkers:next}, {saAutoClose:next}, 'Automatyczne zamykanie skończonych: ' + (next ? 'włączone' : 'wyłączone'));
      },
      saMaxPar, saMinMax:saMaxPar <= 1, saMaxMax:saMaxPar >= 8,
      saDecMax:() => {
        const v = Math.max(1, saMaxPar - 1);
        return saveOrchestration({nestLimit:v}, {saMaxPar:v}, 'Limit zagnieżdżenia Desk MCP: ' + v);
      },
      saIncMax:() => {
        const v = Math.min(8, saMaxPar + 1);
        return saveOrchestration({nestLimit:v}, {saMaxPar:v}, 'Limit zagnieżdżenia Desk MCP: ' + v);
      },
      saAskApprove, saAskApproveDisabled:true,
      saToggleAskApprove:() => this.inform(this.tr('Zgody zatwierdza tylko osoba na komputerze lub sparowanym telefonie. Agent nie może zastępować tej decyzji.')),
      saBusTitle:'Przekazania · ' + saMeta.full,
      saBusStatus,
      saBusFilters:['Wszystko','Zlecenia','Wyniki'].map((name,i) => ({name, active:s.saBusFilter === i, pick:() => this.setState({saBusFilter:i})})),
      saBusMessages, saBusEmpty:!saBusMessages.length,
      saDraft:s.saDraft, saNoDraft:!s.saDraft.trim() || (!preview && saSet.source !== 'workflow'),
      saTypeDraft:e => this.setState({saDraft:e.target.value}),
      saSendKey:e => { if (e.key === 'Enter' && !e.isComposing) saSend(); },
      saSend, saPlaceholder:'Napisz do ' + saMeta.short + '…',
      plans:(this.props.plans || []).map(p => ({ id:p.id, name:p.name })), plan:wf ? wf.id : '',
      workflowBudget:wf?.tokenBudget || '', workflowTokens:(wf?.nodes || []).reduce((n,x) => n + (x.usedTokens || 0), 0),
      setWorkflowBudget:e => act.budget && act.budget(Math.max(0, Math.floor(Number(e.target.value) || 0))),
      projectName:this.props.projectName || '',
      overall:look(phase), running:live, editing:s.editing, viewing:!s.editing, menu:s.menu,
      pickPlan:e => { this.setState({ selected:'', editing:false, menu:false }); act.pick && act.pick(e.target.value); },
      runLabel:runState === 'running' ? tr('Trwa workflow…') : runState === 'paused' ? tr('Wznów workflow') : tr('Uruchom workflow'),
      start:() => { this.setState({ editing:false, menu:false, filter:0 }); act.run && act.run(); },
      cannotStart:!wf || runState === 'running',
      canPause:runState === 'running', pause:() => act.pause && act.pause(),
      editLabel:s.editing ? tr('Gotowe') : tr('Edytuj'), toggleEdit:() => this.setState({ editing:!s.editing, menu:false }),
      toggleMenu:() => this.setState({ menu:!s.menu }),
      kinds:STEP_KINDS.map((name, i) => ({ name:tr(name), add:() => { this.setState({ menu:false }); act.addStep && act.addStep(i).then(id => id && this.setState({ selected:id })); } })),
      completed, total:steps.length, nodes, edges:layout.edges, planeHeight:layout.height, viewBox:'0 0 768 ' + layout.height,
      sel: {...sel, model:current?.model || "", effort:current?.effort || "", tokenBudget:current?.tokenBudget || "", routeReason:current?.routeReason || ""}, terminal, cannotStop:!live && !waitingNode,
      stop:() => { act.stop && act.stop(); this.inform(tr('Zatrzymano workflow')); },
      agents:[...AGENTS, ...(this.props.apiAgents ?? [])], accounts:accountsOf,
      setModel:e => patch({ model:e.target.value }),
      setEffort:e => patch({ effort:e.target.value }),
      setBudget:e => patch({ tokenBudget: Math.max(0, Math.floor(Number(e.target.value) || 0)) }),
      setAgent:e => patch({ agent:e.target.value, accountId:'', ...(e.target.value.startsWith('api:') ? { mode:'read-only' } : {}) }),
      setAccount:e => patch({ accountId:e.target.value }), toggleApproval:() => current && patch({ requireApproval:!current.requireApproval }),
      setRole:e => patch({ role:e.target.value }), setTask:e => patch({ task:e.target.value }),
      targets:MODES.map(m => ({ name:tr(m.name), active:current && current.mode === m.id, pick:() => patch({ mode:m.id }) })),
      removeNode:() => current && act.removeStep && act.removeStep(current.id), cannotRemove:steps.length <= 1,
      trees, newTree:() => act.addStep && act.addStep(0).then(id => id && this.setState({ selected:id })),
      filters:BUS_FILTERS.map((name, i) => ({ name:tr(name), active:s.filter === i, pick:() => this.setState({ filter:i }) })),
      messages, empty:!messages.length, replying:false, draft:s.draft, noDraft:!s.draft.trim(), send,
      typeDraft:e => this.setState({ draft:e.target.value }), sendKey:e => { if (e.key === 'Enter' && !e.isComposing) send(); },
      escape:e => { if (e.key === 'Escape') this.setState({ menu:false, notice:'' }); },
      notice:s.notice, dismiss:() => this.setState({ notice:'' })
    };
  }
}

export { Component };
