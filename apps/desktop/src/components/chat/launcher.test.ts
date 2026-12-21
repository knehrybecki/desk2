import {it,expect} from "vitest";
import {orderedAgents} from "./ChatLauncher";
it("puts the last used installed CLI first and excludes uninstalled agents",()=>{
 const base={acp:false,installHint:"",builtin:true,installable:false};
 const a=[{...base,id:"claude",name:"Claude Code",command:"claude",installed:true},{...base,id:"codex",name:"Codex",command:"codex",installed:false,installable:true},{...base,id:"gemini",name:"Gemini",command:"gemini",installed:true},{...base,id:"shell",name:"shell",command:"",installed:true}];
 expect(orderedAgents(a,"gemini").map(a=>a.id)).toEqual(["gemini","claude"]);
 expect(orderedAgents(a,"codex").map(a=>a.id)).toEqual(["claude","gemini"]);
 expect(orderedAgents(a,"codex").every(a=>a.installed)).toBe(true);
});
it("lists only installed catalog agents in order",()=>{
 const base={acp:false,installHint:"",builtin:true,installable:false};
 const a=[{...base,id:"claude",name:"Claude Code",command:"claude",installed:false},{...base,id:"goose",name:"Goose",command:"goose",installed:true},{...base,id:"amp",name:"Amp",command:"amp",installed:true}];
 expect(orderedAgents(a,"").map(a=>a.id)).toEqual(["goose","amp"]);
});
