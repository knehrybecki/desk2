import { Suspense, lazy, type ComponentProps, type ComponentType } from "react";
import {
  createHashHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { DeskProvider } from "@/state/deskContext";
import { ChatProvider } from "@/state/chats";
import { CallProvider } from "@/state/call";
import { AppShell } from "@/components/Shell";
import { StartView } from "@/routes/start";
import { ConversationsView } from "@/routes/rozmowa";
import { SessionsView } from "@/routes/sessions";
import { ONBOARDING_ROUTE } from "@/lib/onboarding";
import { SCREEN_ROUTE } from "@/lib/nav";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function lazyScreen<T extends ComponentType<any>>(loader: () => Promise<{ default: T }>) {
  const Lazy = lazy(loader);
  return function LazyRoute(props: ComponentProps<T>) {
    return (
      <Suspense fallback={null}>
        <Lazy {...props} />
      </Suspense>
    );
  };
}

const MockupsView = lazyScreen(() => import("@/routes/artifacts/MockupsView").then((m) => ({ default: m.MockupsView })));
const FlowScreen = lazyScreen(() => import("@/routes/flow/FlowScreen").then((m) => ({ default: m.FlowScreen })));
const SkillsHubView = lazyScreen(() => import("@/routes/skills").then((m) => ({ default: m.SkillsHubView })));
const AutomationsView = lazyScreen(() => import("@/routes/automations").then((m) => ({ default: m.AutomationsView })));
const BotsView = lazyScreen(() => import("@/routes/bots").then((m) => ({ default: m.BotsView })));
const AccountsView = lazyScreen(() => import("@/routes/accounts").then((m) => ({ default: m.AccountsView })));
const DockerView = lazyScreen(() => import("@/routes/docker").then((m) => ({ default: m.DockerView })));
const FilesView = lazyScreen(() => import("@/routes/files").then((m) => ({ default: m.FilesView })));
const BrowserView = lazyScreen(() => import("@/routes/browser").then((m) => ({ default: m.BrowserView })));
const GlosView = lazyScreen(() => import("@/routes/glos").then((m) => ({ default: m.GlosView })));
const ReviewView = lazyScreen(() => import("@/routes/review").then((m) => ({ default: m.ReviewView })));
const RemoteView = lazyScreen(() => import("@/routes/remote").then((m) => ({ default: m.RemoteView })));
const ServersView = lazyScreen(() => import("@/routes/servers").then((m) => ({ default: m.ServersView })));
const SettingsView = lazyScreen(() => import("@/routes/settings").then((m) => ({ default: m.SettingsView })));
const OnboardingView = lazyScreen(() => import("@/routes/onboarding").then((m) => ({ default: m.OnboardingView })));

const rootRoute = createRootRoute({
  component: () => (
    <DeskProvider>
      <ChatProvider>
        <CallProvider>
          <AppShell />
        </CallProvider>
      </ChatProvider>
    </DeskProvider>
  ),
});

const startRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: SCREEN_ROUTE.start,
  component: StartView,
});

const workspaceRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: SCREEN_ROUTE.sesje,
  component: SessionsView,
});

const rozmowaRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: SCREEN_ROUTE.rozmowa,
  component: ConversationsView,
});
const mockupsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: SCREEN_ROUTE.makiety,
  component: MockupsView,
});
const plikiRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: SCREEN_ROUTE.pliki,
  component: FilesView,
});
const browserRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: SCREEN_ROUTE.przegladarka,
  component: BrowserView,
});
const przegladRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: SCREEN_ROUTE.przeglad,
  validateSearch: (search: Record<string, unknown>): { tile?: string; thread?: string; cloud?: string } => ({
    tile: typeof search.tile === "string" ? search.tile : undefined,
    thread: typeof search.thread === "string" ? search.thread : undefined,
    cloud: typeof search.cloud === "string" ? search.cloud : undefined,
  }),
  component: () => <ReviewView {...przegladRoute.useSearch()} />,
});
const glosRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: SCREEN_ROUTE.glos,
  component: GlosView,
});
const serweryRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: SCREEN_ROUTE.serwery,
  component: ServersView,
});
const dockerRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: SCREEN_ROUTE.docker,
  component: DockerView,
});

const workflowRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: SCREEN_ROUTE.workflow,
  validateSearch: (search: Record<string, unknown>): { flow?: string; project?: string } => ({
    flow: typeof search.flow === "string" ? search.flow : undefined,
    project: typeof search.project === "string" ? search.project : undefined,
  }),
  component: () => <FlowScreen {...workflowRoute.useSearch()} />,
});

const skillsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: SCREEN_ROUTE.skille,
  component: SkillsHubView,
});

const automationsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: SCREEN_ROUTE.automaty,
  component: AutomationsView,
});

const accountsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: SCREEN_ROUTE.konta,
  component: AccountsView,
});

const botsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: SCREEN_ROUTE.boty,
  component: BotsView,
});

const remoteRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: SCREEN_ROUTE.zdalnie,
  component: RemoteView,
});

const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: SCREEN_ROUTE.opcje,
  component: SettingsView,
});

const onboardingRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: ONBOARDING_ROUTE,
  component: OnboardingView,
});

const routeTree = rootRoute.addChildren([
  startRoute,
  workspaceRoute,
  rozmowaRoute,
  mockupsRoute,
  plikiRoute,
  browserRoute,
  przegladRoute,
  glosRoute,
  serweryRoute,
  dockerRoute,
  workflowRoute,
  skillsRoute,
  automationsRoute,
  botsRoute,
  accountsRoute,
  remoteRoute,
  settingsRoute,
  onboardingRoute,
]);

const LAST_ROUTE_KEY = "desk2.last-route";
const RESTORABLE_ROUTES = new Set<string>(Object.values(SCREEN_ROUTE));

if (typeof window !== "undefined") {
  try {
    const hash = window.location.hash;
    if (!hash || hash === "#" || hash === "#/") {
      const saved = localStorage.getItem(LAST_ROUTE_KEY);
      if (saved && saved !== SCREEN_ROUTE.start && RESTORABLE_ROUTES.has(saved)) {
        window.location.hash = `#${saved}`;
      }
    }
  } catch {
    /* ignore storage errors */
  }
}

export const router = createRouter({
  routeTree,
  history: createHashHistory(),
});

router.subscribe("onResolved", ({ toLocation }) => {
  try {
    if (RESTORABLE_ROUTES.has(toLocation.pathname)) {
      localStorage.setItem(LAST_ROUTE_KEY, toLocation.pathname);
    }
  } catch {
    /* ignore storage errors */
  }
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
