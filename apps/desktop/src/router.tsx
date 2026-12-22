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
import { FlowScreen } from "@/routes/flow/FlowScreen";
import { SkillsHubView } from "@/routes/skills";
import { AutomationsView } from "@/routes/automations";
import { BotsView } from "@/routes/bots";
import { AccountsView } from "@/routes/accounts";
import { DockerView } from "@/routes/docker";
import { FilesView } from "@/routes/files";
import { BrowserView } from "@/routes/browser";
import { FreefallView } from "@/routes/freefall";
import { GlosView } from "@/routes/glos";
import { ReviewView } from "@/routes/review";
import { RemoteView } from "@/routes/remote";
import { ServersView } from "@/routes/servers";
import { SettingsView } from "@/routes/settings";
import { OnboardingView } from "@/routes/onboarding";
import { ONBOARDING_ROUTE } from "@/lib/onboarding";
import { SCREEN_ROUTE } from "@/lib/nav";

const rootRoute = createRootRoute({
  component: () => {
    // The floating Freefall HUD window must stay lightweight and NEVER mount a
    // second DeskProvider/ChatProvider/CallProvider competing for voice events.
    if (typeof window !== "undefined" && window.location.hash.startsWith("#/freefall")) {
      return <FreefallView />;
    }
    return (
      <DeskProvider>
        <ChatProvider>
          <CallProvider>
            <AppShell />
          </CallProvider>
        </ChatProvider>
      </DeskProvider>
    );
  },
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
  validateSearch: (search: Record<string, unknown>): { tile?: string; thread?: string } => ({
    tile: typeof search.tile === "string" ? search.tile : undefined,
    thread: typeof search.thread === "string" ? search.thread : undefined,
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

const freefallRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/freefall",
  component: FreefallView,
});

const routeTree = rootRoute.addChildren([
  startRoute,
  workspaceRoute,
  rozmowaRoute,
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
  freefallRoute,
]);

export const router = createRouter({
  routeTree,
  history: createHashHistory(),
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
