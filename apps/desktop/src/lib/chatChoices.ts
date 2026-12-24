import type {AccountUsage,ChatAgent,ChatPermission,Usage} from "@desk2/protocol";
import {decidingWindows} from "./limits";
export interface DiscoveredModel {agent:ChatAgent;id:string;name:string;efforts:string[];program?:string}
export interface Catalog {models:DiscoveredModel[];errors:string[];programs?:Record<string,string>}
export interface SelectedModel {agent:ChatAgent;id:string;name:string;efforts:string[];effort:string|null;program?:string}
export interface RouteDecision {agent:string;accountId:string;model:string;effort:string;reason:string;skipped:string[]}
export interface ChatRouteOptions {permission: ChatPermission; unscoped: boolean; hasImages: boolean; excluded?: string[]}
export const modelChoiceKey=(m:DiscoveredModel)=>m.agent+":"+m.id;

/** Maps an agent + executable program into the matching brand logo id for AgentAvatar. */
export function brandAvatarId(agent: string, program?: string): string {
  if (agent === "auto") return "auto";
  if (agent === "agy" || agent === "antigravity") return "antigravity";
  if (agent === "gemini" && (program === "agy" || program === "antigravity")) return "antigravity";
  return agent;
}

export function catalogRows(
  models: DiscoveredModel[],
  search: string,
  provider: string,
  usage: Pick<Usage, "agent" | "windows">[],
  programs: Record<string, string> = {},
  selectedAccount?: string,
  accountUsage?: Pick<AccountUsage, "accountId" | "agent" | "windows">[],
) {
 return models
  .filter(m=>(provider==="all"||m.agent===provider)&&(m.name+" "+m.id).toLowerCase().includes(search.toLowerCase()))
  .map(m=>{
   const usageAgent=m.agent==="gemini"&&(m.program??programs.gemini)==="agy"?"agy":m.agent;
   // If the user picked a specific account for this provider (e.g. secondary Claude profile),
   // evaluate exhaustion strictly against THAT profile rather than locking out all profiles.
   if (selectedAccount && accountUsage && accountUsage.length > 0) {
     const mine = accountUsage.find(
       (u) => u.agent === usageAgent && (u.accountId === selectedAccount || (!selectedAccount && u.accountId.endsWith("-default"))),
     );
     if (mine && mine.windows.length > 0) {
       const hit = decidingWindows(mine.windows)
         .filter((w) => w.usedPercent >= 99.5)
         .sort((a, b) => (a.resetsAt || Infinity) - (b.resetsAt || Infinity))[0];
       return { ...m, disabled: Boolean(hit), resetsAt: hit?.resetsAt ?? null };
     }
   }
   const providerEntries=usage.filter(u=>u.agent===usageAgent && u.windows.length>0);
   // Only disable if EVERY detected account for this provider has hit 100% on a window.
   const allExhausted=providerEntries.length>0 && providerEntries.every(u=>u.windows.some(w=>w.usedPercent>=99.5));
   const exhaustedWindow=allExhausted
    ? providerEntries.flatMap(u=>u.windows).filter(w=>w.usedPercent>=99.5).sort((a,b)=>(a.resetsAt||Infinity)-(b.resetsAt||Infinity))[0]
    : undefined;
   return {...m,disabled:Boolean(exhaustedWindow),resetsAt:exhaustedWindow?.resetsAt??null};
  });
}
export const effortIndex=(efforts:string[],value:string)=>Math.max(0,efforts.includes(value)?efforts.indexOf(value):efforts.length-1);

export type EffortTier = "low" | "mid" | "high" | "max";

export function effortLabel(level: string | null | undefined): string {
  switch ((level ?? "").toLowerCase()) {
    case "none": return "Wył.";
    case "minimal": return "Min";
    case "low":
    case "niski": return "Niski";
    case "medium":
    case "średni": return "Średni";
    case "high":
    case "wysoki": return "Wysoki";
    case "xhigh":
    case "bardzo wysoki": return "XHigh";
    case "max":
    case "maks": return "Max";
    default: return level || "";
  }
}

export function effortTier(level: string | null | undefined, efforts?: readonly string[]): EffortTier {
  const v = (level ?? "").toLowerCase();
  if (!v) return "mid";
  if (v === "max" || v === "maks" || v === "xhigh" || v === "bardzo wysoki") return "max";
  if (efforts && efforts.length >= 2) {
    const idx = efforts.findIndex((e) => e.toLowerCase() === v);
    if (idx === efforts.length - 1 && (v === "high" || v === "wysoki" || v === "max" || v === "xhigh")) return "max";
    if (idx === 0) return "low";
  }
  if (v === "high" || v === "wysoki") return "high";
  if (v === "medium" || v === "średni") return "mid";
  if (v === "low" || v === "niski" || v === "minimal" || v === "none") return "low";
  return "mid";
}
export async function chooseAuto(
 call: (name: string, args: Record<string, unknown>) => Promise<unknown>,
 prompt: string,
 options: ChatRouteOptions | string[] = ["claude", "codex", "gemini"],
): Promise<RouteDecision> {
 const candidates = Array.isArray(options) ? options : ["claude", "codex", "gemini", "agy", "opencode"];
 const routeOptions: Partial<ChatRouteOptions> = Array.isArray(options) ? {} : options;
 const excluded = Array.isArray(routeOptions.excluded) ? routeOptions.excluded : [];
 try {
  const d = await call("routing_resolve", {
   agent: "auto", model: "", effort: "", prompt, accountId: "", candidates,
   ...routeOptions,
   excluded,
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
 return ({claude:"Claude Code",codex:"Codex",opencode:"OpenCode",aider:"Aider",cursor:"Cursor","mistral-vibe":"Mistral Vibe"} as Record<string,string>)[id]??name??id;
}

/** Keep the router's concrete runtime and account; never substitute another provider. */
export function routedModel(d:RouteDecision):SelectedModel {
 if(d.agent==="agy"&&d.accountId&&!["agy-default"].includes(d.accountId))throw new Error("Auto wybrało nieobsługiwane konto Antigravity.");
 const agent=(d.agent==="agy"?"gemini":d.agent) as ChatAgent;
 const effort = (agent==="gemini" && d.agent!=="agy") || agent==="opencode" || d.effort==="none" ? null : d.effort || null;
 return {agent,id:d.model,name:d.model||"Model domyślny",efforts:effort?[effort]:[],effort,program:d.agent==="agy"?"agy":d.agent==="gemini"?"gemini":undefined};
}
