import {it,expect} from "vitest";
import {orderedAgents} from "./ChatLauncher";
it("puts the last used CLI first without inventing installations",()=>{
 const base={acp:false,installHint:"",builtin:true,installable:false};
 const a=[{...base,id:"claude",name:"Claude Code",command:"claude",installed:true},{...base,id:"codex",name:"Codex",command:"codex",installed:false,installable:true},{...base,id:"shell",name:"shell",command:"",installed:true}];
 expect(orderedAgents(a,"codex").map(a=>a.id)).toEqual(["codex","claude"]);
 expect(orderedAgents(a,"codex")[0].installed).toBe(false);
});
it("lists installed catalog agents before missing ones",()=>{
 const base={acp:false,installHint:"",builtin:true,installable:false};
 const a=[{...base,id:"claude",name:"Claude Code",command:"claude",installed:false},{...base,id:"goose",name:"Goose",command:"goose",installed:true},{...base,id:"amp",name:"Amp",command:"amp",installed:true}];
 expect(orderedAgents(a,"").map(a=>a.id)).toEqual(["goose","amp","claude"]);
});
