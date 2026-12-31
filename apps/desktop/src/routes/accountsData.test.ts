import { afterEach, describe, expect, it, vi } from "vitest";
import { accountWeek } from "./accountsModel";
import { Component } from "./dc/accounts.logic";
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
describe("real account data", () => {
  it("uses persisted observations for the displayed week and never fills missing days", () => {
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
    const monday = new Date(2026, 11, 14, 12).getTime() / 1000;
    vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 11, 16, 12));
    const logic = new Component({ rows: [{ id: "fixture", agent: "claude", name: "Fixture", isDefault: true, windows: [] }], actions: {},
      history: [{accountId:"fixture", agent:"claude", recordedAt:monday, label:"5h", usedPercent:22.5, resetsAt:monday+18000}] });
    const vals = logic.renderVals();
    expect(vals.days[0].readout).toBe("23%");
    expect(vals.days[1].readout).toBe("brak");
    expect(vals.usageUnavailable).toBe(false);
  });
  it("keeps unavailable usage distinct from zero and does not label a weekly quota as five-hour usage", () => {
    const logic = new Component({rows:[{id:"fixture",agent:"codex",name:"Fixture",isDefault:true,windows:[{label:"7d",percent:90,resetsAt:9999999999}]}],history:[],actions:{}});
    const vals=logic.renderVals();
    expect(vals.chartPercent).toBe("Brak odczytu");
    expect(vals.usageUnavailable).toBe(true);
    expect(vals.days.every((d: {readout:string})=>d.readout==="brak")).toBe(true);
  });
  it("submits API accounts and clears the typed secret after success", async () => {
    const addApi = vi.fn(async () => {});
    const logic = new Component({ rows: [], history: [], actions: {addApi} });
    const options = logic.renderVals().providers;
    options.find((p: {name: string}) => p.name === "OpenAI API")!.pick();
    logic.setState({name:"API fixture",secret:"synthetic-test-secret"});
    await logic.renderVals().addAccount();
    expect(addApi).toHaveBeenCalledWith("openai","API fixture","synthetic-test-secret",null);
    expect(logic.state.secret).toBe("");
    expect(logic.state.dialog).toBe(false);
  });
  it("shows failed API persistence without retaining or reflecting a secret", async () => {
    const addApi = vi.fn().mockRejectedValueOnce("Brakuje programu secret-tool. Zainstaluj pakiet libsecret-tools. synthetic-test-secret")
      .mockRejectedValueOnce("Brakuje programu secret-tool. Zainstaluj pakiet libsecret-tools.")
      .mockRejectedValueOnce("Uruchom usługę Secret Service i odblokuj systemowy pęk kluczy.");
    const logic = new Component({ rows: [], history: [], actions: {addApi} });
    logic.renderVals().providers.find((p: {name: string}) => p.name === "Anthropic API")!.pick();
    logic.setState({name:"API fixture",secret:"synthetic-test-secret",dialog:true});
    await logic.renderVals().addAccount();
    expect(logic.state.dialog).toBe(true);
    expect(logic.state.secret).toBe("");
    expect(logic.state.error).toContain("pęku kluczy");
    expect(logic.state.error).not.toContain("synthetic-test-secret");
    for (const hint of ["libsecret-tools", "odblokuj"]) {
      logic.setState({secret:"synthetic-test-secret"});
      await logic.renderVals().addAccount();
      expect(logic.state.secret).toBe("");
      expect(logic.state.error).toContain(hint);
      expect(logic.state.error).not.toContain("synthetic-test-secret");
    }
  });
  it("uses only the selected account's five-hour observations with daily maxima", () => {
    const date=new Date(2026,11,14,12), recordedAt=date.getTime()/1000;
    const one={accountId:"a",agent:"codex",recordedAt,label:"5h",usedPercent:20,resetsAt:recordedAt+100};
    const days=accountWeek([one,{...one,usedPercent:45},{...one,label:"7d",usedPercent:99},{...one,group:"Gemini",usedPercent:98},{...one,accountId:"b",usedPercent:90}],"a",date);
    expect(days[0].value).toBe(45);
    expect(days.slice(1).every(d=>d.value===null)).toBe(true);
  });
  it("does not submit a Grok account without an explicit valid model", async () => {
    const addApi=vi.fn();
    const logic=new Component({rows:[],history:[],actions:{addApi}});
    logic.renderVals().providers.find((p: {name:string})=>p.name==="Grok API")!.pick();
    logic.setState({secret:"fixture",name:"Grok fixture"});
    await logic.renderVals().addAccount();
    expect(addApi).not.toHaveBeenCalled();
    expect(logic.state.error).toContain("xai/");
    logic.setState({model:"xai/test-model"});
    await logic.renderVals().addAccount();
    expect(addApi).toHaveBeenCalledWith("grok","Grok fixture","fixture","xai/test-model");
  });

});
