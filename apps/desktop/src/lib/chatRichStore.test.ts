import {it,expect,vi} from "vitest";
import {ChatStore,type ChatBackend} from "./chatStore";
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
it("does not start any process when Auto is missing or resolves to unsafe ACP permissions",async()=>{
 const b=backend(),s=new ChatStore(b),id=s.create({cwd:"/project",projectPath:"/project",projectName:"project",autoModel:true});
 await s.send(id,"question");expect(b.start).not.toHaveBeenCalled();expect(s.get(id)!.chat.error).toContain("Auto");
 b.resolveAuto=vi.fn(async()=>({agent:"agy",accountId:"",model:"g-fast",effort:"",reason:"rule",skipped:[]}));
 await s.send(id,"question");expect(b.start).not.toHaveBeenCalled();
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
