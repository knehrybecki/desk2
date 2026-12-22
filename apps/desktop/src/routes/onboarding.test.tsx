import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { OnboardingWizard } from "./onboarding";
import { Rail } from "@/components/Rail";
import { emptyOnboarding, type OnboardingSnapshot } from "@/lib/onboarding";
import { onboardingEn } from "@/i18n/onboarding";
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));

const fresh = (): OnboardingSnapshot => ({
  state: emptyOnboarding(), systemName: "Zofia", projectExists: false,
  agents: [{ id: "claude", name: "Claude Code", command: "claude", installed: true, installable: false, builtin: true, acp: false, installHint: "" }],
  accounts: [{ id: "a", agent: "claude", name: "Moje konto testowe", present: true, loginHint: "claude auth login" }],
  permissions: { microphone: "notDetermined", camera: "denied", screen: "denied", accessibility: "denied", fullDisk: "denied" },
  legacy: "missing", paired: false, platform: "macos",
});
const render = (snapshot: OnboardingSnapshot) => renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}><OnboardingWizard snapshot={snapshot} refresh={vi.fn()} /></QueryClientProvider>);
const rail = (snapshot: OnboardingSnapshot) => renderToStaticMarkup(<Rail active="start" onboarding={snapshot} go={vi.fn()} onSearch={vi.fn()} onNews={vi.fn()} onLock={vi.fn()} onDrop={vi.fn()} onKawa={vi.fn()} kawaLevel={0} listening={false} onToggleListen={vi.fn()} onOnboarding={vi.fn()} />);

beforeEach(() => vi.stubGlobal("window", { __TAURI_INTERNALS__: {} }));
afterEach(() => vi.unstubAllGlobals());

describe("first-run view and real rail progress", () => {
  it("prefills the supplied system name but does not show demo projects or credentials", () => {
    const html = render(fresh());
    expect(html).toContain('value="Zofia"');
    expect(html).toContain("onboarding-name");
    expect(html).not.toMatch(/acme-crm|shop-frontend|Adam|fixture-pairing/);
  });
  it("the rail has real 0/7, not the fixed preview 3/8", () => {
    const html = rail(fresh());
    expect(html).toContain("0/7");
    expect(html).not.toContain("3/8");
  });
  it("hides the ring only when all real choices are complete", () => {
    const data = fresh();
    data.state = { shown: true, ownerName: "Zofia", agent: "claude", projectPath: "", permissionsReviewed: true, voiceEnabled: false, gesturesEnabled: false, windowTheme: "obsidian", phone: "skipped", legacy: "skipped" };
    expect(rail(data)).not.toContain("ring-mini");
    data.state.permissionsReviewed = false;
    expect(rail(data)).toContain("6/7");
  });
  it("renders only installed available agents as tiles and hides uninstalled entries", () => {
    const data = fresh();
    data.state.ownerName = "Zofia";
    data.agents.push(
      { id: "cursor", name: "Cursor", command: "cursor-agent", installed: false, installable: true, builtin: true, acp: false, installHint: "" },
      { id: "devin", name: "Devin", command: "devin", installed: true, installable: false, builtin: false, acp: false, installHint: "" },
    );
    const html = render(data);
    expect(html).toContain('class="onboard-agent-grid"');
    expect(html).toContain('class="badge badge--emerald"');
    expect(html).toContain('data-installed="true"');
    expect(html).not.toContain('data-installed="false"');
    expect(html).not.toContain("Cursor");
    expect(html).not.toContain("Devin");
    expect(html).toContain("(+1)");
    expect(html).not.toContain("fixture");
  });
  it("missing OS permissions are displayed with direct request actions, not a checked box pretending consent", () => {
    const data = fresh();
    data.state.ownerName = "Zofia"; data.state.agent = "claude";
    const html = render(data);
    expect(html.match(/class="onboard-permission"/g)).toHaveLength(5);
    expect(html).toContain(onboardingEn["onboard.denied"]);
    expect(html).toContain(onboardingEn["onboard.notDetermined"]);
    expect(html).toContain(onboardingEn["onboard.requestPermission"]);
    expect(html).not.toContain('type="checkbox"');
  });
  it("full disk access is optional: explained, not marked as missing and not part of asking for all", () => {
    const data = fresh();
    data.state.ownerName = "Zofia"; data.state.agent = "claude";
    data.permissions = { microphone: "granted", camera: "granted", screen: "granted", accessibility: "granted", fullDisk: "denied" };
    const html = render(data);
    expect(html).toContain(onboardingEn["onboard.fullDiskHint"]);
    expect(html).toContain(onboardingEn["onboard.optional"]);
    expect(html).not.toContain(onboardingEn["onboard.denied"]);
    expect(html).not.toContain(onboardingEn["onboard.requestAllPermissions"]);
  });
  it("keeps capture choices off until explicitly confirmed and offers the current theme picker", () => {
    const data = fresh();
    data.state = { ...data.state, ownerName: "Zofia", agent: "claude", permissionsReviewed: true };
    const features = render(data);
    expect(features.match(/role="switch"/g)).toHaveLength(2);
    expect(features.match(/aria-checked="false"/g)).toHaveLength(2);
    data.state.voiceEnabled = false; data.state.gesturesEnabled = false;
    const theme = render(data);
    expect(theme.match(/role="radio"/g)).toHaveLength(12);
    expect(theme).toContain('data-theme="obsidian"');
  });
  it("offers the shared resumable Reverb download only after voice is switched on", () => {
    const data = fresh();
    data.state = { ...data.state, ownerName: "Zofia", agent: "claude", permissionsReviewed: true, voiceEnabled: false, gesturesEnabled: null };
    expect(render(data)).not.toContain("data-reverb-download");
    data.state.voiceEnabled = true;
    expect(render(data)).toContain("data-reverb-download");
  });
  it("offers real pairing only on action and an explicit skip, never a fictional QR", () => {
    const data = fresh();
    data.state = { ...data.state, ownerName: "Zofia", agent: "claude", permissionsReviewed: true, voiceEnabled: false, gesturesEnabled: false, windowTheme: "obsidian" };
    const phone = render(data);
    expect(phone).toContain(onboardingEn["onboard.notPaired"]);
    expect(phone).toContain(onboardingEn["onboard.makeQr"]);
    expect(phone).toContain(onboardingEn["onboard.skipPhone"]);
    expect(phone).not.toContain('class="onboard-qr"');
    data.state.phone = "skipped";
    const legacy = render(data);
    expect(legacy).toContain(onboardingEn["onboard.legacyMissing"]);
    expect(legacy).not.toContain(`>${onboardingEn["onboard.import"]}</button>`);
  });
});
