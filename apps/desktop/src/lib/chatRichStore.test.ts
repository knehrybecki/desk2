import {it,expect,vi} from "vitest";
import {ChatStore,type ChatBackend} from "./chatStore";
import {chooseAuto} from "./chatChoices";
const backend=():ChatBackend=>({start:vi.fn(async()=>{}),send:vi.fn(async()=>{}),interrupt:vi.fn(async()=>{}),close:vi.fn(async()=>{}),answer:vi.fn(async()=>{})});
it("passes actual model, effort and per-chat MCP exclusions to the process",async()=>{
 const b=backend(),s=new ChatStore(b),id=s.create({cwd:"/project",projectPath:"/project",projectName:"project",perm:"ask"});
 expect(s.configure(id,{selectedModel:{agent:"codex",id:"discovered-model",name:"Discovered",efforts:["low","xhigh"],effort:"xhigh"},disabledMcp:["files"]})).toBe(true);
 await s.send(id,"question");expect(b.start).toHaveBeenCalledWith(id,"codex","/project","discovered-model","xhigh","ask",null,{disabledMcp:["files"],account:undefined});
});
it("forks only text context, not a running process, session, or permission grant",async()=>{
 const b=backend(),s=new ChatStore(b,()=>42),id=s.create({cwd:"/project",projectPath:"/project",projectName:"project",perm:"yolo",tile:"x",tileAgent:"gemini"});
 await s.send(id,"start");
 s.handleEvent({chatId:id,type:"text_delta",text:"Answer"});
 s.handleEvent({chatId:id,type:"turn_end",sessionId:"old-session",interrupted:false});s.flush();
 const turn=s.get(id)!.chat.turns.at(-1)!;
 const copy=s.fork(id,turn.id)!;expect(copy).not.toBe(id);
 expect(s.get(copy)!.meta).toMatchObject({tile:null,started:false,perm:"ask"});
 expect(s.get(copy)!.meta.selectedModel?.agent).toBe("gemini");
 expect(s.get(copy)!.chat.sessionId).toBeNull();expect(s.get(copy)!.chat.pending).toBeNull();
 await s.send(copy,"follow-up");expect(b.send).toHaveBeenLastCalledWith(copy,expect.stringContaining("Answer"),[]);
});
it("does not start any process when Auto is missing or resolves to unsafe ACP permissions, while allowing agy in yolo",async()=>{
 const b=backend(),s=new ChatStore(b),id=s.create({cwd:"/project",projectPath:"/project",projectName:"project",perm:"yolo",autoModel:true});
 await s.send(id,"question");expect(b.start).not.toHaveBeenCalled();expect(s.get(id)!.chat.error).toContain("Auto");
 b.resolveAuto=vi.fn(async()=>({agent:"gemini",accountId:"",model:"g-fast",effort:"",reason:"rule",skipped:[]}));
 await s.send(id,"question");expect(b.start).not.toHaveBeenCalled();
 b.resolveAuto=vi.fn(async()=>({agent:"agy",accountId:"agy-default",model:"gemini-4-neon",effort:"medium",reason:"rule",skipped:[]}));
 await s.send(id,"question");
 expect(b.start).toHaveBeenCalledWith(id,"gemini","/project","gemini-4-neon","medium","yolo",null,{disabledMcp:undefined,account:"agy-default",provider:"agy"});
});

it("routes Auto once, pins the selected account and keeps the conversation across an MCP change", async () => {
 const b = backend();
 const decision = {agent:"agy",accountId:"agy-default",model:"",effort:"",reason:"First usable rule",skipped:["claude: full"]};
 b.resolveAuto = vi.fn(async () => decision);
 const s = new ChatStore(b);
 const id = s.create({cwd:"/project",projectPath:"/project",projectName:"project",perm:"ask"});
 expect(s.configure(id,{autoModel:true})).toBe(true);
 await s.send(id,"review it");
 expect(b.resolveAuto).toHaveBeenCalledWith("review it",{permission:"ask",unscoped:false,hasImages:false});
 expect(b.start).toHaveBeenLastCalledWith(id,"gemini","/project",null,null,"ask",null,
  {provider:"agy",account:"agy-default",disabledMcp:undefined});
 expect(s.get(id)?.meta.autoDecision).toEqual(decision);
 s.handleEvent({chatId:id,type:"models",models:[{id:"fast",name:"Fast"}],current:"fast"});
 s.handleEvent({chatId:id,type:"turn_end",sessionId:"same-conversation",interrupted:false});
 s.flush();
 await s.setMcp(id,"docs",false);
 await s.send(id,"continue");
 expect(b.close).toHaveBeenCalledWith(id);
 expect(b.resolveAuto).toHaveBeenCalledTimes(1);
 expect(b.start).toHaveBeenLastCalledWith(id,"gemini","/project",null,null,"ask","same-conversation",
  {provider:"agy",account:"agy-default",disabledMcp:["docs"]});
});

it("turns an ACP tile connector back on in the same conversation", async () => {
 const b = backend(), s = new ChatStore(b);
 const id = s.create({cwd:"/project",projectPath:"/project",projectName:"project",tile:"x",tileAgent:"opencode",
  perm:"ask",sessionId:"same-conversation",disabledMcp:["docs"]});
 await s.send(id,"start");
 expect(b.start).toHaveBeenLastCalledWith(id,"opencode","/project",null,null,"ask","same-conversation",
  {disabledMcp:["docs"],account:undefined});
 s.handleEvent({chatId:id,type:"turn_end",sessionId:"same-conversation",interrupted:false});
 await s.setMcp(id,"docs",true);
 await s.send(id,"continue");
 expect(b.start).toHaveBeenLastCalledWith(id,"opencode","/project",null,null,"ask","same-conversation");
});

it("passes excluded providers/accounts from chooseAuto to routing_resolve", async () => {
 const invoke = vi.fn().mockResolvedValue({
  agent: "codex", accountId: "codex-default", model: "", effort: "low",
  reason: "krótka odpowiedź, małe zadanie: reguła codex (konto codex-default); pominięto konto claude-default: limit podczas tej próby",
  skipped: ["konto claude-default: limit podczas tej próby"],
 });
 const d = await chooseAuto(invoke, "co to 2+2", {
  permission: "ask", unscoped: false, hasImages: false, excluded: ["account:claude-default"],
 });
 expect(d.agent).toBe("codex");
 expect(invoke).toHaveBeenCalledWith("routing_resolve", {
  agent: "auto", model: "", effort: "", prompt: "co to 2+2", accountId: "",
  candidates: ["claude", "codex", "gemini", "agy", "opencode"],
  permission: "ask", unscoped: false, hasImages: false,
  excluded: ["account:claude-default"],
 });
});

it("automatically excludes exhausted account and retries on next model when Auto hits weekly limit at runtime", async () => {
 const b = backend();
 const first = { agent: "claude", accountId: "claude-default", model: "sonnet", effort: "", reason: "kod, średnie zadanie: reguła claude/sonnet", skipped: [] };
 const second = { agent: "codex", accountId: "codex-default", model: "", effort: "", reason: "kod, średnie zadanie: reguła codex; pominięto konto claude-default: limit podczas tej próby", skipped: ["konto claude-default: limit podczas tej próby"] };
 b.resolveAuto = vi.fn(async (_prompt, opts) => (opts.excluded?.includes("account:claude-default") ? second : first));
 const s = new ChatStore(b, () => 10_000);
 const id = s.create({ cwd: "/project", projectPath: "/project", projectName: "project", perm: "ask", autoModel: true });

 await s.send(id, "napraw parser");
 expect(b.resolveAuto).toHaveBeenCalledTimes(1);
 expect(b.start).toHaveBeenLastCalledWith(id, "claude", "/project", "sonnet", null, "ask", null, { disabledMcp: undefined, account: "claude-default" });

 // Runtime weekly limit with identical error text echoed into text_delta (no real answer).
 s.handleEvent({ chatId: id, type: "turn_start" });
 s.handleEvent({ chatId: id, type: "text_delta", text: "You've hit your weekly limit · resets Fri 10:00" });
 s.handleEvent({ chatId: id, type: "error", message: "You've hit your weekly limit · resets Fri 10:00" });
 s.handleEvent({ chatId: id, type: "turn_end", sessionId: "claude-s1", interrupted: false });
 s.flush();

 await vi.waitFor(() => expect(b.resolveAuto).toHaveBeenCalledTimes(2));
 expect(b.resolveAuto).toHaveBeenLastCalledWith("napraw parser", {
  permission: "ask", unscoped: false, hasImages: false, excluded: ["account:claude-default"],
 });
 expect(b.close).toHaveBeenCalledWith(id);
 await vi.waitFor(() => expect(b.start).toHaveBeenCalledTimes(2));
 expect(b.start).toHaveBeenLastCalledWith(id, "codex", "/project", null, null, "ask", null, { disabledMcp: undefined, account: "codex-default" });
 expect(b.send).toHaveBeenCalledTimes(2);
 expect(b.send).toHaveBeenLastCalledWith(id, "napraw parser", []);
 expect(s.get(id)?.meta.autoDecision).toEqual(second);

 // Second model answers cleanly; user turn was not duplicated and old error turn was removed.
 s.handleEvent({ chatId: id, type: "turn_start" });
 s.handleEvent({ chatId: id, type: "text_delta", text: "Naprawione!" });
 s.handleEvent({ chatId: id, type: "turn_end", sessionId: "codex-s1", interrupted: false });
 s.flush();

 const turns = s.get(id)!.chat.turns;
 expect(turns.filter((t) => t.role === "user")).toHaveLength(1);
 expect(turns).toHaveLength(2);
 expect(turns[1].role === "agent" && turns[1].agent).toBe("codex");
 expect(s.get(id)!.chat.error).toBeNull();
});

it("falls back on claude_quota credits_required in Auto mode without setting paid API fallback", async () => {
 const b = backend();
 b.resolveAuto = vi.fn(async (_prompt, opts) =>
  opts.excluded?.includes("account:claude-default")
   ? { agent: "agy", accountId: "agy-default", model: "", effort: "", reason: "krótka odpowiedź: reguła agy", skipped: ["konto claude-default: limit podczas tej próby"] }
   : { agent: "claude", accountId: "claude-default", model: "haiku", effort: "", reason: "krótka odpowiedź: reguła claude/haiku", skipped: [] },
 );
 const target = vi.fn(async () => ({ profileId: "p1", name: "Zapas", sourceAccount: "claude-default" }));
 const s = new ChatStore(b, () => 20_000, null, { target, resume: vi.fn() });
 const id = s.create({ cwd: "/project", projectPath: "/project", projectName: "project", perm: "ask", autoModel: true });

 await s.send(id, "hej");
 s.handleEvent({ chatId: id, type: "turn_start" });
 s.handleEvent({ chatId: id, type: "claude_quota", status: "credits_required", resetsAt: 99_999 });
 s.handleEvent({ chatId: id, type: "turn_end", sessionId: "claude-s1", interrupted: false });
 s.flush();

 await vi.waitFor(() => expect(b.start).toHaveBeenCalledTimes(2));
 expect(b.start).toHaveBeenLastCalledWith(id, "gemini", "/project", null, null, "ask", null, { disabledMcp: undefined, account: "agy-default", provider: "agy" });
 expect(s.get(id)?.meta.apiFallback).toBeUndefined();
 expect(target).not.toHaveBeenCalled();
});

it("does not replay when Auto already produced a real answer, and bounds retries to 4", async () => {
 // 1. Real answer already streamed -> preserve answer and error, no silent retry.
 const b1 = backend();
 b1.resolveAuto = vi.fn(async () => ({ agent: "claude", accountId: "claude-default", model: "sonnet", effort: "", reason: "rule", skipped: [] }));
 const s1 = new ChatStore(b1, () => 30_000);
 const id1 = s1.create({ cwd: "/project", projectPath: "/project", projectName: "project", perm: "ask", autoModel: true });
 await s1.send(id1, "opisz architekturę");
 s1.handleEvent({ chatId: id1, type: "turn_start" });
 s1.handleEvent({ chatId: id1, type: "text_delta", text: "Architektura składa się z trzech warstw..." });
 s1.handleEvent({ chatId: id1, type: "error", message: "You've hit your weekly limit" });
 s1.handleEvent({ chatId: id1, type: "turn_end", sessionId: "s1", interrupted: false });
 s1.flush();
 await new Promise((r) => setTimeout(r, 10));
 expect(b1.resolveAuto).toHaveBeenCalledTimes(1);
 expect(s1.get(id1)!.chat.error).toContain("weekly limit");

 // 2. Chain of limit failures stops after max 4 retries (5 total attempts) and never loops.
 const b2 = backend();
 let attempt = 0;
 b2.resolveAuto = vi.fn(async () => {
  attempt += 1;
  return { agent: "claude", accountId: `acc-${attempt}`, model: "sonnet", effort: "", reason: "rule", skipped: [] };
 });
 b2.send = vi.fn(async () => { throw new Error("429 Too Many Requests"); });
 const s2 = new ChatStore(b2, () => 40_000);
 const id2 = s2.create({ cwd: "/project", projectPath: "/project", projectName: "project", perm: "ask", autoModel: true });
 await s2.send(id2, "test");
 expect(b2.resolveAuto).toHaveBeenCalledTimes(5);
 expect(b2.send).toHaveBeenCalledTimes(5);
 expect(s2.get(id2)!.chat.busy).toBe(false);
 expect(s2.get(id2)!.chat.error).toContain("429");
});

it("carries context on mid-conversation limit fallback and skips exhausted account on new Auto threads until cooldown expires", async () => {
 let now = 50_000;
 const b = backend();
 b.resolveAuto = vi.fn(async (_prompt, opts) =>
  opts.excluded?.includes("account:claude-default")
   ? { agent: "codex", accountId: "codex-default", model: "", effort: "", reason: "kod: reguła codex", skipped: ["konto claude-default: limit podczas tej próby"] }
   : { agent: "claude", accountId: "claude-default", model: "sonnet", effort: "", reason: "kod: reguła claude/sonnet", skipped: [] },
 );
 const s = new ChatStore(b, () => now);
 const id = s.create({ cwd: "/project", projectPath: "/project", projectName: "project", perm: "ask", autoModel: true });

 // Turn 1 succeeds on Claude.
 await s.send(id, "pierwsze pytanie");
 s.handleEvent({ chatId: id, type: "turn_start" });
 s.handleEvent({ chatId: id, type: "text_delta", text: "Pierwsza odpowiedź" });
 s.handleEvent({ chatId: id, type: "turn_end", sessionId: "claude-s1", interrupted: false });
 s.flush();

 // Turn 2 hits bare limit error without turn_start/turn_end -> switches to Codex with prior context.
 await s.send(id, "drugie pytanie");
 s.handleEvent({ chatId: id, type: "error", message: "You've hit your weekly limit" });
 s.flush();
 await vi.waitFor(() => expect(b.start).toHaveBeenCalledTimes(2));
 expect(b.send).toHaveBeenLastCalledWith(id, expect.stringContaining("Pierwsza odpowiedź"), []);
 expect(b.send).toHaveBeenLastCalledWith(id, expect.stringContaining("drugie pytanie"), []);

 // A brand-new Auto thread immediately passes the excluded account while cooldown is active.
 const id2 = s.create({ cwd: "/project", projectPath: "/project", projectName: "project", perm: "ask", autoModel: true });
 await s.send(id2, "nowy wątek");
 expect(b.resolveAuto).toHaveBeenLastCalledWith("nowy wątek", {
  permission: "ask", unscoped: false, hasImages: false, excluded: ["account:claude-default"],
 });
});

it("switches Auto from exhausted Claude to Antigravity in yolo mode and passes Antigravity effort", async () => {
 const b = backend();
 b.resolveAuto = vi.fn(async (_prompt, opts) =>
  opts.excluded?.includes("account:claude-default")
   ? { agent: "agy", accountId: "agy-default", model: "gemini-4-neon", effort: "xhigh", reason: "kod: reguła agy", skipped: ["konto claude-default: limit podczas tej próby"] }
   : { agent: "claude", accountId: "claude-default", model: "opus", effort: "high", reason: "kod: reguła claude/opus", skipped: [] },
 );
 const s = new ChatStore(b, () => 60_000);
 const id = s.create({ cwd: "/project", projectPath: "/project", projectName: "project", perm: "yolo", autoModel: true });

 await s.send(id, "napraw routing");
 s.handleEvent({ chatId: id, type: "turn_start" });
 s.handleEvent({ chatId: id, type: "error", message: "You've hit your 5-hour limit · resets 6pm (Europe/Warsaw)" });
 s.handleEvent({ chatId: id, type: "turn_end", sessionId: "c1", interrupted: false });
 s.flush();

 await vi.waitFor(() => expect(b.start).toHaveBeenCalledTimes(2));
 expect(b.start).toHaveBeenLastCalledWith(id, "gemini", "/project", "gemini-4-neon", "xhigh", "yolo", null, {
  disabledMcp: undefined, account: "agy-default", provider: "agy",
 });
});
