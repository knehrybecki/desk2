import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { translate, type Lang, type MessageKey } from "@/i18n";
import { makeTr } from "@/i18n/tpl";
import { nativeEn, nativePl } from "@/i18n/native";
import { compile } from "@/dc/logic";
import { renderTemplate } from "@/dc/render";
import { Component as Remote } from "@/routes/dc/remote.logic";
import { Component as Voice } from "@/routes/dc/glos.logic";
import { Component as Servers } from "@/routes/dc/servers.logic";
import { Component as Options } from "@/routes/dc/options.logic";
import { Component as Skills } from "@/routes/dc/skills.logic";
import { Component as Workflow } from "@/routes/dc/workflow.logic";
import remoteTemplate from "@/routes/dc/remote.tpl.html?raw";
import skillsTemplate from "@/routes/dc/skills.tpl.html?raw";
import workflowTemplate from "@/routes/dc/workflow.tpl.html?raw";
import { newSimulatedCall } from "./callModel";
import { NativeStartContent } from "@/routes/start";
import { NewsDialog } from "@/components/dialogs";
import { Rail } from "@/components/Rail";
const state = vi.hoisted(() => ({ lang: "pl" as Lang }));
vi.mock("@/state/deskContext", () => ({ useDesk: () => ({ layout: {lastSeenVersion: ""}, updateLayout: vi.fn() }) }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/state/prefs", () => ({
  useT: () => (key: MessageKey, vars?: Record<string, string | number>) => translate(state.lang, key, vars),
  usePrefs: () => ({ lang: state.lang, windowTheme: "dark", rail: "left", nativeLights: false }),
  getPrefs: () => ({}), setPrefs: vi.fn(),
}));
beforeEach(() => vi.stubGlobal("window", { __TAURI_INTERNALS__: {}, matchMedia: () => ({ matches: true }) }));
afterEach(() => vi.unstubAllGlobals());
const render = (source: string, logic: {renderVals: () => Record<string, any>}, lang: Lang) => renderToStaticMarkup(renderTemplate(compile(source), logic.renderVals(), makeTr(lang)));

describe.each<Lang>(["pl", "en"])("installed screens in %s", lang => {
  const copy = lang === "pl" ? nativePl : nativeEn;
  const props = () => ({ tr: makeTr(lang), lang, actions: {}, toast: vi.fn() });
  it("keeps Start sections but replaces all made-up activity with instructions", () => {
    state.lang = lang;
    const html = renderToStaticMarkup(<NativeStartContent onNewProject={vi.fn()} />);
    expect(html).toContain(copy["native.summary"]);
    expect(html).toContain(copy["native.quotas"]);
    expect(html).not.toMatch(/acme-crm|shop-frontend|Adam|oauth-fix|21:38/);
    expect(html.match(/<section /g)).toHaveLength(7);
  });
  it("greets the saved owner name and shows no name when none was saved", () => {
    state.lang = lang;
    expect(renderToStaticMarkup(<NativeStartContent ownerName="Zofia" onNewProject={vi.fn()} />)).toMatch(/<h1[^>]*>[^<]+, Zofia<\/h1>/);
    expect(renderToStaticMarkup(<NativeStartContent onNewProject={vi.fn()} />)).not.toMatch(/<h1[^>]*>[^<]*,/);
  });
  it("does not announce fictional news or unread events", () => {
    state.lang = lang;
    const qc = new QueryClient();
    qc.setQueryData(["changelog-text"], "## [2.0.0] - 2026-12-20\n### Fixed\n- Fixture real release");
    const news = renderToStaticMarkup(<QueryClientProvider client={qc}><NewsDialog onClose={vi.fn()} onShow={vi.fn()} /></QueryClientProvider>);
    expect(news).toContain("Fixture real release");
    expect(news).not.toContain(translate(lang, "news.1.title"));
    const rail = renderToStaticMarkup(<Rail active="start" go={vi.fn()} onSearch={vi.fn()} onNews={vi.fn()} onLock={vi.fn()} onDrop={vi.fn()} onKawa={vi.fn()} kawaLevel={0} listening={false} onToggleListen={vi.fn()} />);
    expect(rail).not.toMatch(/3 \/ 8|3\/8|74%|class="pip"/);
  });
  it("remote shows no invented devices, terminal output or conversations", () => {
    const logic = new Remote(props());
    const html = render(remoteTemplate, logic, lang);
    expect(logic.state.machines).toEqual([]);
    expect(html).toContain(copy["native.remote"]);
    expect(html).toContain("Nie ma zapisanych hostów.");
    expect(html).not.toMatch(/acme-crm|iPhone 17|Pixel 10|gpu-box|desk.mm.local|Slack|Telegram/);
    logic.setState({host: "example.test", user: "test"});
    logic.addHost();
    expect(logic.state.machines).toEqual([]);
    expect(logic.props.toast).toHaveBeenCalledWith(copy["native.unavailable"]);
  });
  it("unsupported native controls cannot report fake success", () => {
    const logic = new Options({...props(), tab: "orchestration"});
    logic.installOrchSkill();
    expect(logic.state.orchSkill).toBe(false);
    expect(logic.props.toast).toHaveBeenCalledWith(copy["native.unavailable"]);
    const remote = new Remote(props());
    const values = remote.renderVals();
    values.sendTest(); values.testRoute();
    expect(remote.state.testStep).toBe(-1);
    expect(remote.state.delivery).toBe("");
    expect(remote.state.banner).toBe(false);
  });
  it("voice has no transcripts, sample hands or invented measurements", () => {
    const logic = new Voice(props());
    const values = logic.renderVals();
    expect(values.sampleShown).toBe(false);
    expect(values.liveHistory).toEqual([]);
    expect(values.poseTitle).toBe(copy["native.camera"]);
    expect(logic.state.demo).toBeNull();
    expect(() => newSimulatedCall()).toThrow("Browser preview");
  });
  it("plugins and subagents use localized empty states", () => {
    const skills = new Skills(props());
    skills.setState({tab: 2});
    expect(render(skillsTemplate, skills, lang)).toContain(copy["native.plugins"]);
    const workflow = new Workflow(props());
    workflow.setState({viewMode: "sub"});
    const values = workflow.renderVals();
    expect(values.isSub).toBe(false);
    expect(values.subUnavailable).toBe(true);
    expect(render(workflowTemplate, workflow, lang)).toContain(copy["native.subagents"]);
    expect(render(workflowTemplate, workflow, lang)).not.toMatch(/wt\/tests|8\/8 test|Opus 5.5/);
  });
  it("servers do not fabricate activity or permissions", () => {
    const logic = new Servers(props());
    expect(logic.state.feed).toEqual([]);
    const values = logic.renderVals();
    expect(values.feedEmptyText).toBe(copy["native.activity"]);
    expect(values.agents.every((agent: any) => agent.rights.every((right: any) => !right.on))).toBe(true);
  });
});
