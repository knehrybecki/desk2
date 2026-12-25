import { invoke } from "@tauri-apps/api/core";
import type { Account } from "@desk2/protocol";
import { usageFixture } from "./eveningFixture";
import { isTauriRuntime } from "./runtime";

export type ApiProvider = "openai" | "anthropic" | "grok";
export interface UsageSample {
  accountId: string;
  agent: string;
  recordedAt: number;
  label: string;
  usedPercent: number;
  resetsAt: number;
}
export const accountDataApi = {
  history: (): Promise<UsageSample[]> => isTauriRuntime() ? invoke("account_usage_history") : Promise.resolve(usageFixture()),
  addApi: (provider: ApiProvider, name: string, secret: string, model: string | null): Promise<Account> => {
    if (!isTauriRuntime()) return Promise.reject(new Error("Konta API można zapisać tylko w aplikacji."));
    return invoke("account_api_add", { provider, name, secret, model });
  },
};
