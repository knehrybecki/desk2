import {describe,it,expect,vi} from "vitest";
import {catalogRows,chooseAuto,effortIndex,modelChoiceKey,agentLabel,routedModel} from "./chatChoices";
describe("discovered chat choices",()=>{
 it("keeps unavailable limits visible but disabled, filters by provider/search",()=>{
  const models=[{agent:"claude" as const,id:"sonnet",name:"Sonnet",efforts:["low","high"]},{agent:"codex" as const,id:"code-a",name:"Code A",efforts:["low","xhigh"]}];
  expect(catalogRows(models,"code","codex",[{agent:"codex",windows:[{label:"week",usedPercent:100,resetsAt:0}]}])[0]).toMatchObject({disabled:true});
  expect(catalogRows(models,"nothing","all",[])).toEqual([]);
  expect(effortIndex(["low","high"],"max")).toBe(1);
  expect(modelChoiceKey(models[0])).toBe("claude:sonnet");
 });
 it("Auto uses the actual router contract; a missing router is never replaced with a static model",async()=>{
  const invoke=vi.fn().mockResolvedValue({agent:"codex",accountId:"",model:"code-a",effort:"high",reason:"rule",skipped:[]});
  expect(await chooseAuto(invoke,"Review it")).toMatchObject({agent:"codex",model:"code-a"});
  expect(invoke).toHaveBeenCalledWith("routing_resolve",{agent:"auto",model:"",effort:"",prompt:"Review it",accountId:"",excluded:[],candidates:["claude","codex","gemini"]});
  await expect(chooseAuto(vi.fn().mockRejectedValue("unknown command"),"text")).rejects.toThrow("Auto");
 });
 it("Auto routes only among the installed catalog agents it was given",async()=>{
  const invoke=vi.fn().mockResolvedValue({agent:"goose",accountId:"",model:"m",effort:"",reason:"rule",skipped:[]});
  expect(await chooseAuto(invoke,"x",["claude","goose"])).toMatchObject({agent:"goose"});
  expect(invoke.mock.calls[0][1]).toMatchObject({candidates:["claude","goose"]});
  await expect(chooseAuto(invoke,"x",["claude"])).rejects.toThrow("nieprawidłowy");
 });
});
it("labels the Antigravity runtime without guessing model vendors",()=>{
 expect(agentLabel("gemini","agy")).toBe("Antigravity");
 expect(agentLabel("gemini","gemini")).toBe("Gemini CLI");
 const models=["Gemini Fast","Claude High","GPT Code"].map((name,i)=>({agent:"gemini" as const,id:`pool-${i}`,name,efforts:[]}));
 expect(catalogRows(models,"","gemini",[]).map(m=>m.name)).toEqual(["Gemini Fast","Claude High","GPT Code"]);
});

it("does not apply Gemini CLI limits to the Antigravity account",()=>{
 const models=[{agent:"gemini" as const,id:"pool-a",name:"Listed",efforts:[]}];
 const full=[{agent:"gemini",windows:[{label:"day",usedPercent:100,resetsAt:0}]}];
 expect(catalogRows(models,"","all",full,{gemini:"agy"})[0].disabled).toBe(false);
 expect(catalogRows(models,"","all",[{...full[0],agent:"agy"}],{gemini:"agy"})[0].disabled).toBe(true);
});

it("preserves the concrete Auto runtime and rejects unsupported Antigravity accounts",()=>{
 const d={agent:"agy",accountId:"agy-default",model:"pool-gpt",effort:"",reason:"rule",skipped:[]};
 expect(routedModel(d)).toMatchObject({agent:"gemini",program:"agy",id:"pool-gpt"});
 expect(routedModel({...d,agent:"gemini",accountId:"gemini-default"}).program).toBe("gemini");
 expect(()=>routedModel({...d,accountId:"unknown"})).toThrow("konto Antigravity");
});
