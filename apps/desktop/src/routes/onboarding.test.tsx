import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { OnboardingWizard } from "./onboarding";
import { emptyOnboarding, onboardingProgress, type OnboardingSnapshot } from "@/lib/onboarding";
import { onboardingEn, onboardingPl } from "@/i18n/onboarding";
import { setPrefs } from "@/state/prefs";
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));

const fresh = (): OnboardingSnapshot => ({
  state: emptyOnboarding(), systemName: "Zofia", projectExists: false,
  agents: [{ id: "claude", name: "Claude Code", command: "claude", installed: true, installable: false, builtin: true, acp: false, installHint: "" }],
  accounts: [{ id: "a", agent: "claude", name: "Moje konto testowe", present: true, loginHint: "claude auth login" }],
  permissions: { microphone: "notDetermined", camera: "denied", screen: "denied", accessibility: "denied", fullDisk: "denied" },
  legacy: "missing", paired: false, platform: "macos",
});
const render = (snapshot: OnboardingSnapshot) => renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}><OnboardingWizard snapshot={snapshot} refresh={vi.fn()} /></QueryClientProvider>);

beforeEach(() => vi.stubGlobal("window", { __TAURI_INTERNALS__: {} }));
afterEach(() => vi.unstubAllGlobals());

describe("first-run view", () => {
  it("prefills the supplied system name but does not show demo projects or credentials", () => {
    const html = render(fresh());
    expect(html).toContain('value="Zofia"');
    expect(html).toContain("onboarding-name");
    expect(html).not.toMatch(/acme-crm|shop-frontend|Adam|fixture-pairing/);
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
  it("keeps capture choices off until explicitly confirmed and explains default free clicking with Stop / Esc Esc in EN and PL", () => {
    const data = fresh();
    data.state = { ...data.state, ownerName: "Zofia", agent: "claude", permissionsReviewed: true };
    const features = render(data);
    expect(features.match(/role="switch"/g)).toHaveLength(2);
    expect(features.match(/aria-checked="false"/g)).toHaveLength(2);
    expect(features).toContain(onboardingEn["onboard.clickFreeHint"]);
    try {
      setPrefs({ lang: "pl" });
      expect(render(data)).toContain(onboardingPl["onboard.clickFreeHint"]);
    } finally {
      setPrefs({ lang: "en" });
    }
    data.state.voiceEnabled = false; data.state.gesturesEnabled = false;
    const theme = render(data);
    expect(theme.match(/role="radio"/g)).toHaveLength(12);
    expect(theme).toContain('data-theme="obsidian"');
  });
  it("offers the shared resumable ZONOS3-Mini download only after voice is switched on across all platforms", () => {
    const data = fresh();
    data.state = { ...data.state, ownerName: "Zofia", agent: "claude", permissionsReviewed: true, voiceEnabled: false, gesturesEnabled: null };
    expect(render(data)).not.toContain("data-zonos3-download");
    data.state.voiceEnabled = true;
    expect(render(data)).toContain("data-zonos3-download");
    for (const platform of ["linux", "windows"] as const) {
      expect(render({ ...data, platform })).toContain("data-zonos3-download");
    }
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

  it("explains what is missing when Save and continue is disabled (M-3)", () => {
    const data = fresh();
    data.state.ownerName = "Zofia";
    // On agents step with no agent chosen yet: Save and continue is disabled and shows a clear hint.
    const agentsStep = render(data);
    expect(agentsStep).toContain(onboardingEn["onboard.needAgent"]);
    expect(agentsStep).toMatch(/<button(?=[^>]*class="btn-primary")(?=[^>]*disabled="")/);

    // On phone step before pairing: shows phone skip hint.
    data.state = { ...data.state, agent: "claude", permissionsReviewed: true, voiceEnabled: false, gesturesEnabled: false, windowTheme: "obsidian" };
    const phoneStep = render(data);
    expect(phoneStep).toContain(onboardingEn["onboard.needPhone"]);
  });

  it("shows how to install an agent when only the plain terminal is available (L-15)", () => {
    const data = fresh();
    data.state.ownerName = "Zofia";
    data.agents = [
      { id: "shell", name: "shell", command: "", installed: true, installable: false, builtin: true, acp: false, installHint: "" },
      { id: "claude", name: "Claude Code", command: "claude", installed: false, installable: true, builtin: true, acp: false, installHint: "curl -fsSL https://claude.ai/install.sh | bash" },
      { id: "codex", name: "Codex", command: "codex", installed: false, installable: true, builtin: true, acp: false, installHint: "npm install -g @openai/codex" },
    ];
    const html = render(data);
    expect(html).toContain(onboardingEn["onboard.noCodingAgentTitle"]);
    expect(html).toContain("curl -fsSL https://claude.ai/install.sh | bash");
    expect(html).toContain("npm install -g @openai/codex");
    expect(html).not.toContain('data-installed="false"');
    expect(html).toContain(onboardingEn["onboard.installCommand"]);
    // No sentence about a command without one.
    data.agents = data.agents.slice(0, 1);
    expect(render(data)).toContain(onboardingEn["onboard.noCodingAgentTitle"]);
    expect(render(data)).not.toContain(onboardingEn["onboard.installCommand"]);
  });
});

it.each(["windows", "linux"])("skips macOS permissions in the wizard and progress on %s", platform => {
  const data = fresh();
  data.platform = platform;
  data.state.ownerName = "Zofia";
  data.state.agent = "claude";
  expect(onboardingProgress(data)).toMatchObject({ done: 2, steps: { length: 6 } });
  expect(render(data)).not.toContain(onboardingEn["onboard.permissions"]);
  expect(render(data)).toContain(onboardingEn["onboard.voice"]);
});
