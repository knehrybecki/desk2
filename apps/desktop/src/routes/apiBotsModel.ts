export type ApiProvider = "openai" | "anthropic" | "gemini" | "grok";
export const DEFAULT_BUDGET = 500;
export interface ApiProfileDraft {
  name: string; provider: ApiProvider; credentialId: string; model: string;
  budgetUsd: number; inputRate: number; outputRate: number;
}
export interface ApiProfile extends ApiProfileDraft {
  id: string; maxOutput: number; enabled: boolean; fallbackFrom: string | null;
}
export interface ApiCredential { id: string; provider: ApiProvider; name: string }
export interface CostEntry {
  id: string; credentialId: string; profileId: string; month: string; startedMs: number;
  status: string; chargedMicro: number; reservedMicro: number; input: number; output: number;
}
export interface WebTicket { id: string; requester: string; provider: string; prompt: string; status: string; response: string; createdMs: number }
export interface ApiSnapshot {
  profiles: ApiProfile[]; credentials: ApiCredential[]; costs: CostEntry[];
  web: { enabled: boolean; dailyLimit: number }; tickets: WebTicket[];
}
export function apiAgent(id: string) { return "api:" + id; }
export function buildProfile(draft: ApiProfileDraft): Omit<ApiProfile, "id"> {
  if (!draft.name.trim() || !draft.credentialId || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,149}$/.test(draft.model)
    || !["openai","anthropic","gemini","grok"].includes(draft.provider)
    || !Number.isFinite(draft.budgetUsd) || draft.budgetUsd <= 0 || draft.budgetUsd > 100000
    || !Number.isFinite(draft.inputRate) || draft.inputRate <= 0
    || !Number.isFinite(draft.outputRate) || draft.outputRate <= 0) throw new Error("Sprawdź nazwę, model, konto i dodatnie stawki.");
  return { ...draft, name: draft.name.trim(), maxOutput: 4096, enabled: true, fallbackFrom: null };
}
export function webChatUrl(provider: string) {
  const urls: Record<string,string> = { chatgpt:"https://chatgpt.com/",gemini:"https://gemini.google.com/app",grok:"https://grok.com/" };
  if (!Object.hasOwn(urls,provider)) throw new Error("Nieznany czat.");
  return urls[provider];
}
export function budgetAlerts(spent: number, budget: number): number[] {
  return [50,80,100].filter(x => spent * 100 >= budget * x);
}
