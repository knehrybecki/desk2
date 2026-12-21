import type {ChatAgent,ChatPermission,Usage} from "@desk2/protocol";
export interface DiscoveredModel {agent:ChatAgent;id:string;name:string;efforts:string[];program?:string}
export interface Catalog {models:DiscoveredModel[];errors:string[];programs?:Record<string,string>}
export interface SelectedModel {agent:ChatAgent;id:string;name:string;efforts:string[];effort:string|null;program?:string}
export interface RouteDecision {agent:string;accountId:string;model:string;effort:string;reason:string;skipped:string[]}
export interface ChatRouteOptions {permission: ChatPermission; unscoped: boolean; hasImages: boolean}
export const modelChoiceKey=(m:DiscoveredModel)=>m.agent+":"+m.id;
export function catalogRows(models:DiscoveredModel[],search:string,provider:string,usage:Pick<Usage,"agent"|"windows">[],programs:Record<string,string>={}){
 return models.filter(m=>(provider==="all"||m.agent===provider)&&(m.name+" "+m.id).toLowerCase().includes(search.toLowerCase())).map(m=>({...m,disabled:usage.some(u=>u.agent===(m.agent==="gemini"&&(m.program??programs.gemini)==="agy"?"agy":m.agent)&&u.windows.some(w=>w.usedPercent>=99.5))}));
}
export const effortIndex=(efforts:string[],value:string)=>Math.max(0,efforts.includes(value)?efforts.indexOf(value):efforts.length-1);
export async function chooseAuto(
 call: (name: string, args: Record<string, unknown>) => Promise<unknown>,
 prompt: string,
 options: ChatRouteOptions | string[] = ["claude", "codex", "gemini"],
): Promise<RouteDecision> {
 const candidates = Array.isArray(options) ? options : ["claude", "codex", "gemini", "agy", "opencode"];
 try {
  const d = await call("routing_resolve", {
   agent: "auto", model: "", effort: "", prompt, accountId: "", excluded: [], candidates,
   ...(Array.isArray(options) ? {} : options),
  }) as RouteDecision;
  if (d && candidates.includes(d.agent) && typeof d.model === "string" && typeof d.accountId === "string") return d;
  throw new Error("Auto zwróciło nieprawidłowy wybór agenta lub modelu.");
 } catch (error) {
  throw new Error("Auto: " + (error instanceof Error ? error.message : String(error)));
 }
}

/** Wire IDs stay compatible with saved sessions; labels name the actual executable. */
export function agentLabel(id:string,program?:string,name?:string){
 if(id==="gemini")return program==="gemini"?"Gemini CLI":"Antigravity";
 return ({claude:"Claude Code",codex:"Codex",opencode:"OpenCode",aider:"Aider",cursor:"Cursor"} as Record<string,string>)[id]??name??id;
}

/** Keep the router's concrete runtime and account; never substitute another provider. */
export function routedModel(d:RouteDecision):SelectedModel {
 if(d.agent==="agy"&&d.accountId&&!["agy-default"].includes(d.accountId))throw new Error("Auto wybrało nieobsługiwane konto Antigravity.");
 const agent=(d.agent==="agy"?"gemini":d.agent) as ChatAgent;
 const effort = agent==="gemini" || agent==="opencode" || d.effort==="none" ? null : d.effort || null;
 return {agent,id:d.model,name:d.model||"Model domyślny",efforts:effort?[effort]:[],effort,program:d.agent==="agy"?"agy":d.agent==="gemini"?"gemini":undefined};
}
