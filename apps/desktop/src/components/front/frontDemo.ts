import type {
  FrontDataMode,
  FrontEvent,
  FrontProblem,
  FrontProject,
  FrontRect,
  FrontShot,
  FrontSize,
  FrontSnapshot,
  FrontState,
  FrontView,
} from "@desk2/protocol";
import type { FrontConsentChange } from "@/lib/api";

export type DemoSceneId =
  | "mapping"
  | "result"
  | "repair"
  | "fast"
  | "stress3000"
  | "detect"
  | "edge-failed"
  | "edge-consent"
  | "edge-login"
  | "edge-clean"
  | "edge-ai-limit"
  | "edge-stopped";

export interface DemoAiLimit {
  exhausted: boolean;
  resetsAt: string;
  fallbackAccount: string;
}

export interface DemoScenario {
  id: DemoSceneId;
  snapshot: FrontSnapshot;
  /** Emitted incrementally during playback (or applied immediately when reduced motion / jump to end). */
  playbackEvents: FrontEvent[];
  stepIntervalMs: number;
  aiLimit?: DemoAiLimit;
  consentChanged?: FrontConsentChange;
}

export const DEMO_PROJECT: FrontProject = {
  root: "/proj/czajnik-i-lisc",
  dir: "",
  label: "React + Vite",
  start: "pnpm dev --port 4173",
  screens: 14,
  sizes: ["desktop", "phone"],
  themes: ["light", "dark"],
  languages: ["pl", "de"],
  dataModes: ["normal", "empty", "long"],
  allowed: true,
};

const DEMO_SCREENS: { id: string; screen: string; path: string; files: string[] }[] = [
  { id: "home", screen: "Strona główna", path: "/", files: ["src/pages/Home.tsx", "src/components/Navbar.tsx"] },
  { id: "catalog", screen: "Katalog herbat", path: "/sklep", files: ["src/pages/Catalog.tsx", "src/components/ProductCard.tsx", "src/data/catalog.ts"] },
  { id: "product", screen: "Karta produktu", path: "/produkt/sencha", files: ["src/pages/Product.tsx", "src/components/AddToCartButton.tsx", "src/components/ProductCard.tsx"] },
  { id: "cart", screen: "Koszyk", path: "/koszyk", files: ["src/pages/Cart.tsx", "src/components/CartSummary.tsx"] },
  { id: "checkout", screen: "Kasa i dostawa", path: "/kasa", files: ["src/pages/CheckoutSummary.tsx", "src/pages/Cart.tsx"] },
  { id: "thanks", screen: "Podziękowanie", path: "/zamowienie", files: ["src/pages/Thanks.tsx"] },
  { id: "search", screen: "Wyszukiwarka", path: "/szukaj", files: ["src/pages/Search.tsx"] },
  { id: "guide", screen: "Poradnik parzenia", path: "/parzenie", files: ["src/pages/Guide.tsx", "src/styles/guide.css"] },
  { id: "article", screen: "Artykuł o herbacie", path: "/artykul", files: ["src/pages/Article.tsx", "src/styles/guide.css"] },
  { id: "about", screen: "O palarni liści", path: "/o-nas", files: ["src/pages/About.tsx"] },
  { id: "contact", screen: "Kontakt", path: "/kontakt", files: ["src/pages/Contact.tsx"] },
  { id: "account", screen: "Moje konto", path: "/konto", files: ["src/pages/Account.tsx"] },
  { id: "fav", screen: "Ulubione", path: "/ulubione", files: ["src/pages/Favorites.tsx", "src/pages/Cart.tsx"] },
  { id: "help", screen: "Pytania i zwroty", path: "/pomoc", files: ["src/pages/Help.tsx"] },
];

const STATE_VARIANTS = ["", "z produktami", "po kliknięciu"] as const;
const DATA_BY_VARIANT: FrontDataMode[] = ["normal", "long", "empty"];

interface ShotSpec {
  width: number;
  height: number;
  rect: FrontRect;
}

const PROBLEM_SHOT_SPECS: Record<string, ShotSpec> = {
  "undefined-text": {
    width: 520,
    height: 360,
    rect: { x: 356, y: 158, width: 120, height: 28 },
  },
  // Tall phone page (height 780) so detail view auto-scrolls to the button at y=636 and syncs before/after scroll!
  "overflow-phone": {
    width: 390,
    height: 780,
    rect: { x: 24, y: 634, width: 362, height: 52 },
  },
  "dead-click": {
    width: 520,
    height: 360,
    rect: { x: 286, y: 214, width: 112, height: 50 },
  },
  "de-truncate": {
    width: 520,
    height: 360,
    rect: { x: 40, y: 248, width: 156, height: 38 },
  },
  // Tall desktop guide page (height 1040) so detail view scrolls right down to the low-contrast section at y=680
  "low-contrast": {
    width: 520,
    height: 1040,
    rect: { x: 40, y: 682, width: 440, height: 112 },
  },
  "broken-img": {
    width: 520,
    height: 360,
    rect: { x: 196, y: 104, width: 126, height: 90 },
  },
};

function defaultShotDims(size: FrontSize): { width: number; height: number } {
  if (size === "phone") return { width: 390, height: 680 };
  if (size === "tablet") return { width: 768, height: 640 };
  if (size === "window") return { width: 800, height: 600 };
  return { width: 520, height: 360 };
}

function makeShot(
  viewId: string,
  dims: { width: number; height: number },
  tag: string,
  detailKey?: string,
  variant: "before" | "after" = "before",
): FrontShot {
  const name = detailKey
    ? `detail:${detailKey}:${variant}:${viewId}@${tag}`
    : `thumb:${viewId}@${tag}`;
  return { name, width: dims.width, height: dims.height };
}

interface TeaFixture {
  states: FrontState[];
  views: FrontView[];
  problems: FrontProblem[];
}

function buildTeaFixture(): TeaFixture {
  const states: FrontState[] = [];
  const views: FrontView[] = [];

  for (const s of DEMO_SCREENS) {
    for (let stIdx = 0; stIdx < STATE_VARIANTS.length; stIdx++) {
      const stateId = `st-${s.id}-${stIdx}`;
      const steps =
        stIdx === 0
          ? [{ act: "open" as const, target: s.path }]
          : stIdx === 1
            ? [
                { act: "open" as const, target: "/sklep" },
                { act: "click" as const, target: "Dodaj do koszyka" },
                { act: "open" as const, target: s.path },
              ]
            : [
                { act: "open" as const, target: s.path },
                { act: "click" as const, target: "Dodaj do koszyka" },
              ];
      states.push({
        id: stateId,
        screen: s.screen,
        name: STATE_VARIANTS[stIdx],
        steps,
        files: s.files,
      });

      const dataMode = DATA_BY_VARIANT[stIdx];
      for (const size of ["desktop", "phone"] as FrontSize[]) {
        for (const theme of ["light", "dark"]) {
          for (const language of ["pl", "de"]) {
            const viewId = `v-${s.id}-${stIdx}-${size}-${theme}-${language}`;
            views.push({
              id: viewId,
              state: stateId,
              size,
              theme,
              language,
              data: dataMode,
              status: "ok",
              changed: false,
              shot: makeShot(viewId, defaultShotDims(size), "v1"),
            });
          }
        }
      }
    }
  }

  const pickViews = (pred: (v: FrontView) => boolean, limit: number) =>
    views.filter(pred).slice(0, limit);

  const attachProblem = (
    id: string,
    selected: FrontView[],
    specKey: string,
  ): { view: string; rects: FrontRect[] }[] => {
    const spec = PROBLEM_SHOT_SPECS[specKey];
    for (const v of selected) {
      v.status = "problem";
      v.shot = makeShot(v.id, { width: spec.width, height: spec.height }, "v1", specKey, "before");
    }
    return selected.map((v) => ({ view: v.id, rects: [spec.rect] }));
  };

  const pUndefinedViews = pickViews((v) => v.state.startsWith("st-checkout-"), 16);
  const pOverflowViews = pickViews(
    (v) =>
      v.size === "phone" &&
      (v.state === "st-cart-1" || v.state === "st-checkout-1" || v.state === "st-fav-1"),
    12,
  );
  const pDeadClickViews = pickViews((v) => v.state === "st-product-2", 8);
  const pDeTruncViews = pickViews(
    (v) => v.language === "de" && (v.state.startsWith("st-catalog-") || v.state.startsWith("st-product-")),
    24,
  );
  const pContrastViews = pickViews(
    (v) => v.theme === "dark" && (v.state.startsWith("st-guide-") || v.state.startsWith("st-article-")),
    16,
  );
  const pBrokenImgViews = pickViews((v) => v.state === "st-catalog-0", 8);

  const problems: FrontProblem[] = [
    {
      id: "undefined-text",
      kind: "leak",
      severity: "high",
      title: {
        pl: "Zamiast ceny dostawy widać słowo z kodu programu",
        en: "A word from the code is shown instead of the shipping price",
      },
      places: attachProblem("undefined-text", pUndefinedViews, "undefined-text"),
      file: "src/pages/CheckoutSummary.tsx",
      line: 118,
      steps: [
        { act: "open", target: "/sklep" },
        { act: "click", target: "Dodaj do koszyka" },
        { act: "open", target: "/kasa" },
      ],
      status: "new",
    },
    {
      id: "overflow-phone",
      kind: "off-screen",
      severity: "high",
      title: {
        pl: "Przycisk „Zamawiam” wychodzi poza ekran telefonu",
        en: "The \"Order\" button extends past the phone screen",
      },
      places: attachProblem("overflow-phone", pOverflowViews, "overflow-phone"),
      file: "src/pages/Cart.tsx",
      line: 84,
      steps: [
        { act: "open", target: "/sklep" },
        { act: "click", target: "Dodaj do koszyka" },
        { act: "open", target: "/koszyk" },
      ],
      status: "new",
    },
    {
      id: "dead-click",
      kind: "dead-click",
      severity: "high",
      title: {
        pl: "Kliknięcie „Dodaj do koszyka” nic nie robi",
        en: "Clicking \"Add to cart\" does nothing",
      },
      places: attachProblem("dead-click", pDeadClickViews, "dead-click"),
      file: "src/components/AddToCartButton.tsx",
      line: 42,
      steps: [
        { act: "open", target: "/produkt/sencha" },
        { act: "click", target: "Dodaj do koszyka" },
      ],
      status: "new",
    },
    {
      id: "de-truncate",
      kind: "text-cut",
      severity: "medium",
      title: {
        pl: "Tekst ucięty w wersji niemieckiej",
        en: "Text cut off in the German version",
      },
      places: attachProblem("de-truncate", pDeTruncViews, "de-truncate"),
      file: "src/components/ProductCard.tsx",
      line: 61,
      status: "new",
    },
    {
      id: "low-contrast",
      kind: "contrast",
      severity: "medium",
      title: {
        pl: "Za słaby kontrast opisu w ciemnym motywie",
        en: "Description text has too little contrast in dark theme",
      },
      places: attachProblem("low-contrast", pContrastViews, "low-contrast"),
      file: "src/styles/guide.css",
      line: 29,
      status: "new",
    },
    {
      id: "broken-img",
      kind: "broken-image",
      severity: "medium",
      title: {
        pl: "Zdjęcie herbaty się nie wczytuje",
        en: "Tea photo fails to load",
      },
      places: attachProblem("broken-img", pBrokenImgViews, "broken-img"),
      file: "src/data/catalog.ts",
      line: 14,
      status: "new",
    },
  ];

  return { states, views, problems };
}

/** Builds a 3,000-view stress fixture to benchmark and verify smooth virtualized wall scrolling. */
export function buildStress3000Fixture(): TeaFixture {
  const states: FrontState[] = [];
  const views: FrontView[] = [];
  const sizes: FrontSize[] = ["desktop", "tablet", "phone"];
  const themes = ["light", "dark"];
  const langs = ["pl", "de"];
  const dataModes: FrontDataMode[] = ["normal", "empty", "long"];

  // 250 states × 3 sizes × 2 themes × 2 langs = 3,000 views
  for (let i = 0; i < 250; i++) {
    const base = DEMO_SCREENS[i % DEMO_SCREENS.length];
    const stId = `stress-st-${i}`;
    states.push({
      id: stId,
      screen: `${base.screen} #${Math.floor(i / DEMO_SCREENS.length) + 1}`,
      name: STATE_VARIANTS[i % STATE_VARIANTS.length],
      steps: [{ act: "open", target: base.path }],
      files: base.files,
    });
    const dm = dataModes[i % dataModes.length];
    for (const size of sizes) {
      for (const theme of themes) {
        for (const language of langs) {
          const id = `stress-v-${i}-${size}-${theme}-${language}`;
          views.push({
            id,
            state: stId,
            size,
            theme,
            language,
            data: dm,
            status: "ok",
            changed: false,
            shot: makeShot(id, defaultShotDims(size), "v1"),
          });
        }
      }
    }
  }

  const p1Views = views.slice(48, 120);
  const p2Views = views.slice(300, 336);
  const spec1 = PROBLEM_SHOT_SPECS["overflow-phone"];
  const spec2 = PROBLEM_SHOT_SPECS["low-contrast"];
  for (const v of p1Views) {
    v.status = "problem";
    v.shot = makeShot(v.id, { width: spec1.width, height: spec1.height }, "v1", "overflow-phone", "before");
  }
  for (const v of p2Views) {
    v.status = "problem";
    v.shot = makeShot(v.id, { width: spec2.width, height: spec2.height }, "v1", "low-contrast", "before");
  }

  const problems: FrontProblem[] = [
    {
      id: "overflow-phone",
      kind: "off-screen",
      severity: "high",
      title: {
        pl: "Przycisk „Zamawiam” wychodzi poza ekran telefonu",
        en: "The \"Order\" button extends past the phone screen",
      },
      places: p1Views.map((v) => ({ view: v.id, rects: [spec1.rect] })),
      file: "src/pages/Cart.tsx",
      line: 84,
      status: "new",
    },
    {
      id: "low-contrast",
      kind: "contrast",
      severity: "medium",
      title: {
        pl: "Za słaby kontrast opisu w ciemnym motywie",
        en: "Description text has too little contrast in dark theme",
      },
      places: p2Views.map((v) => ({ view: v.id, rects: [spec2.rect] })),
      file: "src/styles/guide.css",
      line: 29,
      status: "new",
    },
  ];

  return { states, views, problems };
}

/** Creates an updated repaired view with distinct `before` and `shot` names. */
export function makeRepairedView(view: FrontView, problemId: string, revision: string): FrontView {
  const spec = PROBLEM_SHOT_SPECS[problemId];
  const beforeShot =
    view.before ??
    view.shot ??
    makeShot(
      view.id,
      spec ? { width: spec.width, height: spec.height } : defaultShotDims(view.size),
      "v1",
      spec ? problemId : undefined,
      "before",
    );
  const afterShot = makeShot(
    view.id,
    { width: beforeShot.width, height: beforeShot.height },
    revision,
    spec ? problemId : undefined,
    "after",
  );
  return {
    ...view,
    status: "ok",
    changed: true,
    before: beforeShot,
    shot: afterShot,
  };
}

export function buildDemoScenario(scene: DemoSceneId): DemoScenario {
  const baseTime = 1_740_000_000_000;

  if (scene === "detect") {
    return {
      id: scene,
      snapshot: {
        project: { ...DEMO_PROJECT, allowed: false },
        run: null,
        states: [],
        views: [],
        problems: [],
      },
      playbackEvents: [],
      stepIntervalMs: 0,
    };
  }

  const tea = buildTeaFixture();

  if (scene === "mapping") {
    const runId = "run-map-1";
    const playbackEvents: FrontEvent[] = [];

    // Phase 1: MAPPING (states grow live from 0 -> 42; total views unknown at start)
    for (let i = 0; i < tea.states.length; i += 3) {
      const batchStates = tea.states.slice(i, i + 3);
      const batchStateIds = new Set(batchStates.map((s) => s.id));
      const discoveredSoFar = i + batchStates.length;
      const batchViews = tea.views
        .filter((v) => batchStateIds.has(v.state))
        .map((v) => ({ ...v, status: "waiting" as const, shot: undefined }));

      playbackEvents.push({
        type: "run",
        run: {
          id: runId,
          scope: "map",
          changedFiles: [],
          phase: "mapping",
          startedAt: baseTime,
          ms: Math.round((discoveredSoFar / tea.states.length) * 14_000),
          states: discoveredSoFar,
          views: discoveredSoFar * 8,
          checked: 0,
          changed: 0,
          problems: 0,
          skipped: [],
        },
      });
      playbackEvents.push({ type: "states", run: runId, states: batchStates });
      playbackEvents.push({ type: "views", run: runId, views: batchViews });
    }

    // Phase 2: Seamless transition to CHECKING on the exact same wall
    const chunk = 24;
    for (let i = 0; i < tea.views.length; i += chunk) {
      const slice = tea.views.slice(i, i + chunk);
      const checked = Math.min(tea.views.length, i + slice.length);
      const revealedProblems = tea.problems.filter((_, idx) => checked >= (idx + 1) * 48);

      playbackEvents.push({ type: "views", run: runId, views: slice });
      if (revealedProblems.length > 0) {
        playbackEvents.push({ type: "problems", run: runId, problems: revealedProblems });
      }
      playbackEvents.push({
        type: "run",
        run: {
          id: runId,
          scope: "map",
          changedFiles: [],
          phase: checked >= tea.views.length ? "done" : "checking",
          startedAt: baseTime,
          ms: 14_000 + Math.round((checked / tea.views.length) * 28_000),
          states: tea.states.length,
          views: tea.views.length,
          checked,
          changed: 0,
          problems: revealedProblems.length,
          skipped: checked >= tea.views.length ? [{ what: "Prawdziwa płatność kartą", why: "server" }] : [],
        },
      });
    }

    return {
      id: scene,
      snapshot: {
        project: DEMO_PROJECT,
        run: {
          id: runId,
          scope: "map",
          changedFiles: [],
          phase: "mapping",
          startedAt: baseTime,
          ms: 0,
          states: 0,
          views: 0,
          checked: 0,
          changed: 0,
          problems: 0,
          skipped: [],
        },
        states: [],
        views: [],
        problems: [],
      },
      playbackEvents,
      stepIntervalMs: 180,
    };
  }

  if (scene === "fast") {
    // Starts from a saved full-project snapshot with 6 open problems.
    // Then runs a scope="changed" check on src/pages/Cart.tsx (12 views), fixing ONLY overflow-phone,
    // while leaving the other 5 open problems intact so the banner truthfully reports them!
    const fastId = "run-fast-cart";
    const cartViews = tea.views.filter(
      (v) =>
        v.size === "phone" &&
        (v.state === "st-cart-1" || v.state === "st-checkout-1" || v.state === "st-fav-1"),
    );
    const overflowProb = tea.problems.find((p) => p.id === "overflow-phone")!;

    const playbackEvents: FrontEvent[] = [
      {
        type: "run",
        run: {
          id: fastId,
          scope: "changed",
          changedFiles: ["src/pages/Cart.tsx"],
          phase: "checking",
          startedAt: baseTime,
          ms: 400,
          states: 3,
          views: cartViews.length,
          checked: 0,
          changed: 0,
          problems: tea.problems.length,
          skipped: [],
        },
      },
      {
        type: "views",
        run: fastId,
        views: cartViews.map((v) => ({ ...v, status: "waiting" as const })),
      },
    ];

    for (let i = 0; i < cartViews.length; i += 2) {
      const pair = cartViews.slice(i, i + 2).map((v) => makeRepairedView(v, "overflow-phone", "v2"));
      const checked = Math.min(cartViews.length, i + 2);
      const finished = checked >= cartViews.length;
      playbackEvents.push({ type: "views", run: fastId, views: pair });
      if (finished) {
        playbackEvents.push({
          type: "problems",
          run: fastId,
          problems: [{ ...overflowProb, status: "fixed" }],
        });
      }
      playbackEvents.push({
        type: "run",
        run: {
          id: fastId,
          scope: "changed",
          changedFiles: ["src/pages/Cart.tsx"],
          phase: finished ? "done" : "checking",
          startedAt: baseTime,
          ms: 400 + Math.round((checked / cartViews.length) * 2800),
          states: 3,
          views: cartViews.length,
          checked,
          changed: checked,
          problems: finished ? tea.problems.length - 1 : tea.problems.length,
          skipped: [],
        },
      });
    }

    return {
      id: scene,
      snapshot: {
        project: DEMO_PROJECT,
        run: {
          id: "run-base-map",
          scope: "all",
          changedFiles: [],
          phase: "done",
          startedAt: baseTime - 60_000,
          ms: 42_000,
          states: tea.states.length,
          views: tea.views.length,
          checked: tea.views.length,
          changed: 0,
          problems: tea.problems.length,
          skipped: [],
        },
        states: tea.states,
        views: tea.views,
        problems: tea.problems,
      },
      playbackEvents,
      stepIntervalMs: 220,
    };
  }

  if (scene === "repair") {
    const runId = "run-repair";
    const playbackEvents: FrontEvent[] = [];
    let fixedCount = 0;

    for (const prob of tea.problems) {
      playbackEvents.push({
        type: "problems",
        run: runId,
        problems: [{ ...prob, status: "fixing" }],
      });
      playbackEvents.push({
        type: "problems",
        run: runId,
        problems: [{ ...prob, status: "checking" }],
      });
      fixedCount++;
      const fixedViewIds = new Set(prob.places.map((p) => p.view));
      playbackEvents.push({
        type: "views",
        run: runId,
        views: tea.views
          .filter((v) => fixedViewIds.has(v.id))
          .map((v) => makeRepairedView(v, prob.id, "v2")),
      });
      playbackEvents.push({
        type: "problems",
        run: runId,
        problems: [{ ...prob, status: "fixed" }],
      });
      playbackEvents.push({
        type: "run",
        run: {
          id: runId,
          scope: "all",
          changedFiles: [],
          phase: "done",
          startedAt: baseTime,
          ms: 42_000 + fixedCount * 3000,
          states: tea.states.length,
          views: tea.views.length,
          checked: tea.views.length,
          changed: fixedCount * 12,
          problems: Math.max(0, tea.problems.length - fixedCount),
          skipped: [],
        },
      });
    }

    return {
      id: scene,
      snapshot: {
        project: DEMO_PROJECT,
        run: {
          id: runId,
          scope: "all",
          changedFiles: [],
          phase: "done",
          startedAt: baseTime,
          ms: 42_000,
          states: tea.states.length,
          views: tea.views.length,
          checked: tea.views.length,
          changed: 0,
          problems: tea.problems.length,
          skipped: [],
        },
        states: tea.states,
        views: tea.views,
        problems: tea.problems,
      },
      playbackEvents,
      stepIntervalMs: 300,
    };
  }

  if (scene === "stress3000") {
    const stress = buildStress3000Fixture();
    return {
      id: scene,
      snapshot: {
        project: { ...DEMO_PROJECT, screens: 250, sizes: ["desktop", "tablet", "phone"] },
        run: {
          id: "run-stress-3000",
          scope: "all",
          changedFiles: [],
          phase: "done",
          startedAt: baseTime,
          ms: 118_000,
          states: stress.states.length,
          views: stress.views.length,
          checked: stress.views.length,
          changed: 24,
          problems: stress.problems.length,
          skipped: [],
        },
        states: stress.states,
        views: stress.views,
        problems: stress.problems,
      },
      playbackEvents: [],
      stepIntervalMs: 0,
    };
  }

  if (scene === "edge-consent") {
    const failed = buildDemoScenario("edge-failed");
    return {
      ...failed,
      id: scene,
      snapshot: { ...failed.snapshot, project: { ...DEMO_PROJECT, allowed: false }, states: [], views: [], problems: [] },
      consentChanged: {
        files: ["package.json", "vite.config.ts"],
        diff: "--- a/vite.config.ts\n+++ b/vite.config.ts\n-    port: 5173,\n+    port: 4173,",
        previousStart: "pnpm dev",
        currentStart: DEMO_PROJECT.start,
      },
    };
  }

  if (scene === "edge-failed") {
    // Demonstrates item #12: failed run shows banner + collapsible log on top while previous results remain below!
    return {
      id: scene,
      snapshot: {
        project: DEMO_PROJECT,
        run: {
          id: "run-failed",
          scope: "changed",
          changedFiles: ["vite.config.ts"],
          phase: "failed",
          startedAt: baseTime,
          ms: 2100,
          states: 0,
          views: 0,
          checked: 0,
          changed: 0,
          problems: tea.problems.length,
          reason: "packages",
          log: "$ pnpm dev --port 4173\nError: Cannot find module 'vite-plugin-svg'\n  imported from vite.config.ts:4",
          skipped: [],
        },
        states: tea.states,
        views: tea.views,
        problems: tea.problems,
      },
      playbackEvents: [],
      stepIntervalMs: 0,
    };
  }

  if (scene === "edge-login") {
    const publicViews = tea.views.slice(0, 240);
    return {
      id: scene,
      snapshot: {
        project: DEMO_PROJECT,
        run: {
          id: "run-login",
          scope: "all",
          changedFiles: [],
          phase: "done",
          startedAt: baseTime,
          ms: 31_000,
          states: 30,
          views: 240,
          checked: 240,
          changed: 0,
          problems: 2,
          skipped: [
            { what: "Moje konto, Historia zamówień i Ulubione (72 widoki)", why: "login" },
            { what: "Płatność i status przesyłki na żywo (24 widoki)", why: "server" },
          ],
        },
        states: tea.states.slice(0, 30),
        views: publicViews,
        problems: tea.problems.slice(0, 2),
      },
      playbackEvents: [],
      stepIntervalMs: 0,
    };
  }

  if (scene === "edge-clean") {
    const okViews = tea.views.map((v) => ({ ...v, status: "ok" as const }));
    return {
      id: scene,
      snapshot: {
        project: DEMO_PROJECT,
        run: {
          id: "run-clean",
          scope: "all",
          changedFiles: [],
          phase: "done",
          startedAt: baseTime,
          ms: 41_000,
          states: tea.states.length,
          views: okViews.length,
          checked: okViews.length,
          changed: 0,
          problems: 0,
          skipped: [{ what: "Prawdziwa płatność kartą i logowanie banku", why: "server" }],
        },
        states: tea.states,
        views: okViews,
        problems: [],
      },
      playbackEvents: [],
      stepIntervalMs: 0,
    };
  }

  if (scene === "edge-stopped") {
    const partialViews = tea.views.map((v, idx) =>
      idx < 184 ? v : { ...v, status: "waiting" as const, shot: undefined },
    );
    return {
      id: scene,
      snapshot: {
        project: DEMO_PROJECT,
        run: {
          id: "run-stopped",
          scope: "all",
          changedFiles: [],
          phase: "stopped",
          startedAt: baseTime,
          ms: 23_000,
          states: tea.states.length,
          views: tea.views.length,
          checked: 184,
          changed: 0,
          problems: 3,
          reason: "person",
          skipped: [{ what: "152 niesprawdzone widoki", why: "time" }],
        },
        states: tea.states,
        views: partialViews,
        problems: tea.problems.slice(0, 3),
      },
      playbackEvents: [],
      stepIntervalMs: 0,
    };
  }

  // Default: "result" or "edge-ai-limit"
  const runId = scene === "edge-ai-limit" ? "run-ai-limit" : "run-result";
  return {
    id: scene,
    snapshot: {
      project: DEMO_PROJECT,
      run: {
        id: runId,
        scope: "all",
        changedFiles: [],
        phase: "done",
        startedAt: baseTime,
        ms: 42_000,
        states: tea.states.length,
        views: tea.views.length,
        checked: tea.views.length,
        changed: 14,
        problems: tea.problems.length,
        skipped: [{ what: "Prawdziwa płatność kartą", why: "server" }],
      },
      states: tea.states,
      views: tea.views,
      problems: tea.problems,
    },
    playbackEvents: [],
    stepIntervalMs: 0,
    aiLimit:
      scene === "edge-ai-limit"
        ? { exhausted: true, resetsAt: "19:00", fallbackAccount: "Codex (69%)" }
        : undefined,
  };
}

// ---- Clean Shot SVG Renderer (keyed strictly by shot.name; ZERO baked-in highlight boxes!) ----

function toSvgUri(svg: string): string {
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

function buildThumbSvgFromShotName(shotName: string): string {
  const isDark = shotName.includes("-dark-");
  const isPhone = shotName.includes("-phone-");
  const bg = isDark ? "#1A201D" : "#FAF7F0";
  const nav = isDark ? "#131715" : "#EDE7DA";
  const accent = isDark ? "#589C74" : "#264B37";
  const muted = isDark ? "#313A35" : "#DDD6C7";
  const text = isDark ? "#9AA79F" : "#4C5650";

  const rx = isPhone ? 22 : 2;
  const rw = isPhone ? 52 : 92;
  const hash = [...shotName].reduce((a, c) => a + c.charCodeAt(0), 0);
  const kind = hash % 4;

  let body = "";
  if (kind === 0) {
    body = `<rect x="${rx + 4}" y="17" width="${rw - 8}" height="22" rx="2" fill="${accent}"/>
            <rect x="${rx + 4}" y="43" width="${(rw - 12) / 2}" height="20" rx="2" fill="${muted}"/>
            <rect x="${rx + 8 + (rw - 12) / 2}" y="43" width="${(rw - 12) / 2}" height="20" rx="2" fill="${muted}"/>`;
  } else if (kind === 1) {
    const cw = (rw - 16) / 3;
    body = `<rect x="${rx + 4}" y="17" width="${cw}" height="20" rx="2" fill="${muted}"/>
            <rect x="${rx + 8 + cw}" y="17" width="${cw}" height="20" rx="2" fill="${muted}"/>
            <rect x="${rx + 12 + cw * 2}" y="17" width="${cw}" height="20" rx="2" fill="${muted}"/>
            <rect x="${rx + 4}" y="42" width="${rw - 8}" height="8" rx="2" fill="${text}" opacity="0.45"/>
            <rect x="${rx + 4}" y="54" width="${rw * 0.55}" height="8" rx="2" fill="${accent}"/>`;
  } else if (kind === 2) {
    body = `<rect x="${rx + 4}" y="17" width="${rw * 0.44}" height="44" rx="2" fill="${muted}"/>
            <rect x="${rx + 8 + rw * 0.44}" y="19" width="${rw * 0.44}" height="6" rx="1" fill="${text}" opacity="0.7"/>
            <rect x="${rx + 8 + rw * 0.44}" y="30" width="${rw * 0.34}" height="5" rx="1" fill="${text}" opacity="0.45"/>
            <rect x="${rx + 8 + rw * 0.44}" y="46" width="${rw * 0.42}" height="12" rx="2" fill="${accent}"/>`;
  } else {
    body = `<rect x="${rx + 4}" y="18" width="${rw - 8}" height="7" rx="1" fill="${text}" opacity="0.65"/>
            <rect x="${rx + 4}" y="29" width="${rw * 0.78}" height="5" rx="1" fill="${text}" opacity="0.4"/>
            <rect x="${rx + 4}" y="38" width="${rw * 0.85}" height="5" rx="1" fill="${text}" opacity="0.4"/>
            <rect x="${rx + 4}" y="49" width="${rw * 0.4}" height="11" rx="2" fill="${accent}"/>`;
  }

  return toSvgUri(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 68" width="96" height="68">
      <rect width="96" height="68" fill="${isDark ? "#0D100E" : "#E3DDD1"}"/>
      <rect x="${rx}" y="2" width="${rw}" height="64" rx="${isPhone ? 6 : 2}" fill="${bg}"/>
      <rect x="${rx}" y="2" width="${rw}" height="11" rx="2" fill="${nav}"/>
      <rect x="${rx + 4}" y="5.5" width="${Math.min(24, rw * 0.45)}" height="4" rx="1" fill="${accent}"/>
      ${body}
    </svg>`,
  );
}

/**
 * Clean realistic page screenshots WITHOUT any baked-in red highlight overlays!
 * The app draws defect highlights dynamically from `places[].rects` scaled by `shot.width`.
 */
function buildDetailSvg(detailKey: string, variant: "before" | "after"): string {
  const font = "-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif";
  const isAfter = variant === "after";

  if (detailKey === "overflow-phone") {
    // Tall mobile cart page (390 x 780) so detail view auto-scrolls to the bottom button
    // and Before/After scroll synchronously!
    return toSvgUri(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 390 780" width="390" height="780">
      <rect width="390" height="780" fill="#FAF7F0"/>
      <rect width="390" height="56" fill="#EDE7DA"/>
      <text x="24" y="34" font-family="${font}" font-size="16" font-weight="700" fill="#264B37">Czajnik i Liść</text>
      <text x="366" y="34" font-family="${font}" font-size="13" text-anchor="end" fill="#5C6660">Koszyk (4)</text>

      <text x="24" y="102" font-family="${font}" font-size="22" font-weight="700" fill="#1F2421">Twój koszyk</text>
      <text x="24" y="128" font-family="${font}" font-size="13" fill="#5C6660">Darmowa dostawa od 150 zł — już zakwalifikowano</text>

      <rect x="24" y="152" width="342" height="76" rx="10" fill="#FFFFFF" stroke="#E5DFD3"/>
      <text x="40" y="182" font-family="${font}" font-size="14" font-weight="600" fill="#1F2421">Zielona Sencha 100 g</text>
      <text x="40" y="206" font-family="${font}" font-size="12" fill="#5C6660">Zbiór wiosenny · 1 szt.</text>
      <text x="350" y="194" font-family="${font}" font-size="14" font-weight="700" text-anchor="end" fill="#1F2421">48,00 zł</text>

      <rect x="24" y="240" width="342" height="76" rx="10" fill="#FFFFFF" stroke="#E5DFD3"/>
      <text x="40" y="270" font-family="${font}" font-size="14" font-weight="600" fill="#1F2421">Dzbanek żeliwny 0,8 l</text>
      <text x="40" y="294" font-family="${font}" font-size="12" fill="#5C6660">Czarny mat z sitkiem · 1 szt.</text>
      <text x="350" y="282" font-family="${font}" font-size="14" font-weight="700" text-anchor="end" fill="#1F2421">129,00 zł</text>

      <rect x="24" y="328" width="342" height="76" rx="10" fill="#FFFFFF" stroke="#E5DFD3"/>
      <text x="40" y="358" font-family="${font}" font-size="14" font-weight="600" fill="#1F2421">Oolong Górski 50 g</text>
      <text x="40" y="382" font-family="${font}" font-size="12" fill="#5C6660">Tajwan · 1 szt.</text>
      <text x="350" y="370" font-family="${font}" font-size="14" font-weight="700" text-anchor="end" fill="#1F2421">62,00 zł</text>

      <rect x="24" y="416" width="342" height="76" rx="10" fill="#FFFFFF" stroke="#E5DFD3"/>
      <text x="40" y="446" font-family="${font}" font-size="14" font-weight="600" fill="#1F2421">Czarka porcelanowa</text>
      <text x="40" y="470" font-family="${font}" font-size="12" fill="#5C6660">120 ml · 2 szt.</text>
      <text x="350" y="458" font-family="${font}" font-size="14" font-weight="700" text-anchor="end" fill="#1F2421">58,00 zł</text>

      <line x1="24" y1="528" x2="366" y2="528" stroke="#D8D1C3"/>
      <text x="24" y="562" font-family="${font}" font-size="14" fill="#5C6660">Dostawa kurierem</text>
      <text x="366" y="562" font-family="${font}" font-size="14" font-weight="600" text-anchor="end" fill="#264B37">0,00 zł</text>
      <text x="24" y="600" font-family="${font}" font-size="17" font-weight="700" fill="#1F2421">Razem</text>
      <text x="366" y="600" font-family="${font}" font-size="17" font-weight="700" text-anchor="end" fill="#1F2421">297,00 zł</text>

      ${
        isAfter
          ? `<rect x="24" y="636" width="342" height="48" rx="10" fill="#264B37"/>
             <text x="195" y="666" font-family="${font}" font-size="15" font-weight="600" text-anchor="middle" fill="#FFFFFF">Zamawiam · 297 zł</text>`
          : `<rect x="24" y="636" width="412" height="48" rx="10" fill="#264B37"/>
             <text x="230" y="666" font-family="${font}" font-size="15" font-weight="600" text-anchor="middle" fill="#FFFFFF">Zamawiam i płacę · 297,00 zł</text>`
      }
      <text x="24" y="726" font-family="${font}" font-size="12" fill="#5C6660">Zwrot w ciągu 14 dni bez podawania przyczyny.</text>
    </svg>`);
  }

  if (detailKey === "undefined-text") {
    return toSvgUri(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 520 360" width="520" height="360">
      <rect width="520" height="360" fill="#FAF7F0"/>
      <rect width="520" height="48" fill="#EDE7DA"/>
      <text x="24" y="30" font-family="${font}" font-size="15" font-weight="700" fill="#264B37">Czajnik i Liść</text>
      <text x="496" y="30" font-family="${font}" font-size="12" text-anchor="end" fill="#5C6660">Krok 2 z 3 · Kasa</text>
      <text x="40" y="92" font-family="${font}" font-size="19" font-weight="700" fill="#1F2421">Podsumowanie zamówienia</text>
      <text x="40" y="138" font-family="${font}" font-size="14" fill="#3D4640">Produkty (3)</text>
      <text x="470" y="138" font-family="${font}" font-size="14" font-weight="600" text-anchor="end" fill="#1F2421">184,00 zł</text>
      <text x="40" y="176" font-family="${font}" font-size="14" fill="#3D4640">Dostawa (powyżej 150 zł)</text>
      ${
        isAfter
          ? `<text x="470" y="176" font-family="${font}" font-size="14" font-weight="700" text-anchor="end" fill="#264B37">Darmowa (0 zł)</text>`
          : `<text x="470" y="176" font-family="monospace" font-size="14" font-weight="700" text-anchor="end" fill="#1F2421">undefined zł</text>`
      }
      <line x1="40" y1="204" x2="480" y2="204" stroke="#DDD6C7"/>
      <text x="40" y="236" font-family="${font}" font-size="16" font-weight="700" fill="#1F2421">Do zapłaty</text>
      <text x="470" y="236" font-family="${font}" font-size="16" font-weight="700" text-anchor="end" fill="#1F2421">184,00 zł</text>
      <rect x="40" y="270" width="210" height="44" rx="8" fill="#264B37"/>
      <text x="145" y="297" font-family="${font}" font-size="14" font-weight="600" text-anchor="middle" fill="#FFFFFF">Potwierdź i zapłać</text>
    </svg>`);
  }

  if (detailKey === "dead-click") {
    return toSvgUri(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 520 360" width="520" height="360">
      <rect width="520" height="360" fill="#FAF7F0"/>
      <rect width="520" height="48" fill="#EDE7DA"/>
      <text x="24" y="30" font-family="${font}" font-size="15" font-weight="700" fill="#264B37">Czajnik i Liść</text>
      <text x="496" y="30" font-family="${font}" font-size="12" font-weight="600" text-anchor="end" fill="${isAfter ? "#264B37" : "#5C6660"}">${isAfter ? "Koszyk (1)" : "Koszyk (0)"}</text>
      <rect x="36" y="84" width="144" height="190" rx="10" fill="#E3EAE4"/>
      <rect x="74" y="130" width="68" height="96" rx="10" fill="#2E543E"/>
      <circle cx="108" cy="178" r="14" fill="#E8DFC8"/>
      <text x="206" y="118" font-family="${font}" font-size="18" font-weight="700" fill="#1F2421">Biała Piwonia (Pai Mu Tan)</text>
      <text x="206" y="144" font-family="${font}" font-size="13" fill="#5C6660">Delikatne liście z wiosennego zbioru · 100 g</text>
      <text x="206" y="184" font-family="${font}" font-size="20" font-weight="700" fill="#1F2421">54,00 zł</text>
      <rect x="206" y="220" width="184" height="40" rx="8" fill="#264B37"/>
      <text x="298" y="245" font-family="${font}" font-size="14" font-weight="600" text-anchor="middle" fill="#FFFFFF">Dodaj do koszyka</text>
    </svg>`);
  }

  if (detailKey === "de-truncate") {
    return toSvgUri(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 520 360" width="520" height="360">
      <rect width="520" height="360" fill="#FAF7F0"/>
      <rect width="520" height="48" fill="#EDE7DA"/>
      <text x="24" y="30" font-family="${font}" font-size="15" font-weight="700" fill="#264B37">Czajnik i Liść · DE</text>
      <rect x="36" y="76" width="212" height="236" rx="10" fill="#FFFFFF" stroke="#E5DFD3"/>
      <rect x="48" y="88" width="188" height="96" rx="6" fill="#E5EBE4"/>
      <text x="48" y="208" font-family="${font}" font-size="14" font-weight="700" fill="#1F2421">Grüner Tee Sencha</text>
      <text x="48" y="228" font-family="${font}" font-size="13" fill="#5C6660">12,50 €</text>
      <rect x="48" y="250" width="${isAfter ? 188 : 138}" height="34" rx="7" fill="#264B37"/>
      <text x="${isAfter ? 142 : 56}" y="272" font-family="${font}" font-size="12" font-weight="600" ${isAfter ? 'text-anchor="middle"' : ""} fill="#FFFFFF">${isAfter ? "In den Warenkorb" : "In den Einkaufswa…"}</text>
    </svg>`);
  }

  if (detailKey === "low-contrast") {
    // Tall dark-mode brewing guide page (520 x 1040) so detail auto-scrolls to y=682!
    return toSvgUri(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 520 1040" width="520" height="1040">
      <rect width="520" height="1040" fill="#161A18"/>
      <rect width="520" height="52" fill="#101311"/>
      <text x="24" y="32" font-family="${font}" font-size="15" font-weight="700" fill="#6BB389">Czajnik i Liść</text>
      <text x="496" y="32" font-family="${font}" font-size="12" text-anchor="end" fill="#8E9C94">Poradnik parzenia</text>

      <text x="40" y="108" font-family="${font}" font-size="22" font-weight="700" fill="#EEF2EF">Jak parzyć herbatę liściastą</text>
      <text x="40" y="142" font-family="${font}" font-size="14" fill="#B5C0B9">Temperatura wody i czas parzenia decydują o słodyczy naparu.</text>

      <rect x="40" y="176" width="440" height="140" rx="10" fill="#1D2320" stroke="#2D3631"/>
      <text x="60" y="212" font-family="${font}" font-size="16" font-weight="600" fill="#EEF2EF">1. Herbata zielona (Sencha, Lung Ching)</text>
      <text x="60" y="244" font-family="${font}" font-size="13" fill="#B5C0B9">Woda o temperaturze 75–80°C przez 2 minuty. Zbyt gorąca woda</text>
      <text x="60" y="266" font-family="${font}" font-size="13" fill="#B5C0B9">wydobywa gorycz i zasłania roślinny aromat liści.</text>

      <rect x="40" y="340" width="440" height="140" rx="10" fill="#1D2320" stroke="#2D3631"/>
      <text x="60" y="376" font-family="${font}" font-size="16" font-weight="600" fill="#EEF2EF">2. Herbata biała (Pai Mu Tan)</text>
      <text x="60" y="408" font-family="${font}" font-size="13" fill="#B5C0B9">Woda 80–85°C przez 3–4 minuty. Można parzyć te same liście</text>
      <text x="60" y="430" font-family="${font}" font-size="13" fill="#B5C0B9">nawet trzy razy, wydłużając każde kolejne parzenie o minutę.</text>

      <rect x="40" y="504" width="440" height="140" rx="10" fill="#1D2320" stroke="#2D3631"/>
      <text x="60" y="540" font-family="${font}" font-size="16" font-weight="600" fill="#EEF2EF">3. Herbata czarna (Assam, Darjeeling)</text>
      <text x="60" y="572" font-family="${font}" font-size="13" fill="#B5C0B9">Świeżo zagotowana woda 95°C przez 3 minuty w ogrzanym dzbanku.</text>
      <text x="60" y="594" font-family="${font}" font-size="13" fill="#B5C0B9">Po czasie parzenia zawsze oddziel liście od naparu.</text>

      <text x="40" y="704" font-family="${font}" font-size="17" font-weight="700" fill="#EEF2EF">4. Herbata Oolong — parametry wody</text>
      <text x="40" y="738" font-family="${font}" font-size="14" fill="${isAfter ? "#C8D4CD" : "#303834"}">Temperatura 88–92°C, czas parzenia 2–3 minuty, najlepiej w miękkiej</text>
      <text x="40" y="762" font-family="${font}" font-size="14" fill="${isAfter ? "#C8D4CD" : "#303834"}">wodzie filtrowanej. Liście rozwijają się stopniowo w kolejnych naparach.</text>

      <rect x="40" y="832" width="440" height="120" rx="10" fill="#1D2320" stroke="#2D3631"/>
      <text x="60" y="868" font-family="${font}" font-size="15" font-weight="600" fill="#EEF2EF">Przechowywanie</text>
      <text x="60" y="900" font-family="${font}" font-size="13" fill="#B5C0B9">Trzymaj herbatę w szczelnej puszce z dala od światła i przypraw.</text>
    </svg>`);
  }

  // broken-img
  return toSvgUri(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 520 360" width="520" height="360">
    <rect width="520" height="360" fill="#FAF7F0"/>
    <rect width="520" height="48" fill="#EDE7DA"/>
    <text x="24" y="30" font-family="${font}" font-size="15" font-weight="700" fill="#264B37">Czajnik i Liść</text>
    <text x="36" y="84" font-family="${font}" font-size="17" font-weight="700" fill="#1F2421">Katalog herbat</text>

    <rect x="36" y="102" width="142" height="180" rx="8" fill="#FFFFFF" stroke="#E5DFD3"/>
    <rect x="46" y="112" width="122" height="82" rx="6" fill="#E4ECE5"/>
    <circle cx="107" cy="153" r="20" fill="#3B6E4C"/>
    <text x="46" y="218" font-family="${font}" font-size="13" font-weight="600" fill="#1F2421">Zielona Sencha</text>
    <text x="46" y="240" font-family="${font}" font-size="12" fill="#5C6660">48,00 zł</text>

    <rect x="190" y="102" width="142" height="180" rx="8" fill="#FFFFFF" stroke="#E5DFD3"/>
    ${
      isAfter
        ? `<rect x="200" y="112" width="122" height="82" rx="6" fill="#EFE7D8"/>
           <circle cx="261" cy="153" r="20" fill="#9A6B32"/>`
        : `<rect x="200" y="112" width="122" height="82" rx="6" fill="#F2EFE8" stroke="#CFC7B8"/>
           <text x="261" y="150" font-family="monospace" font-size="11" text-anchor="middle" fill="#767D78">404</text>
           <text x="261" y="168" font-family="monospace" font-size="10" text-anchor="middle" fill="#767D78">oolong.webp</text>`
    }
    <text x="200" y="218" font-family="${font}" font-size="13" font-weight="600" fill="#1F2421">Oolong Górski</text>
    <text x="200" y="240" font-family="${font}" font-size="12" fill="#5C6660">62,00 zł</text>

    <rect x="344" y="102" width="142" height="180" rx="8" fill="#FFFFFF" stroke="#E5DFD3"/>
    <rect x="354" y="112" width="122" height="82" rx="6" fill="#EFE4DC"/>
    <circle cx="415" cy="153" r="20" fill="#6E3B2B"/>
    <text x="354" y="218" font-family="${font}" font-size="13" font-weight="600" fill="#1F2421">Czarna Assam</text>
    <text x="354" y="240" font-family="${font}" font-size="12" fill="#5C6660">39,00 zł</text>
  </svg>`);
}

export interface DemoShotResolver {
  getShotImage: (shotName: string) => string;
  stats: () => { shotsGenerated: number };
}

/**
 * Lazily resolves demo images strictly by `shot.name` / `before.name` (never `view.id`).
 */
export function createDemoShotResolver(): DemoShotResolver {
  const cache = new Map<string, string>();

  return {
    getShotImage(shotName: string) {
      const hit = cache.get(shotName);
      if (hit) return hit;

      let uri: string;
      if (shotName.startsWith("detail:")) {
        const [, detailKey, variant] = shotName.split(":");
        uri = buildDetailSvg(detailKey, variant === "after" ? "after" : "before");
      } else {
        uri = buildThumbSvgFromShotName(shotName);
      }
      cache.set(shotName, uri);
      return uri;
    },
    stats() {
      return { shotsGenerated: cache.size };
    },
  };
}
