import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "@/lib/runtime";
import type { ApiSnapshot } from "./apiBotsModel";

export async function apiBotCommand<T>(command: string, args: Record<string, unknown> = {}): Promise<T> {
  if (!isTauriRuntime()) throw new Error("Konfiguracja API jest dostępna w aplikacji Desk. Podgląd nie wysyła danych.");
  return invoke<T>(command, args);
}
export function apiBotsSnapshot(): Promise<ApiSnapshot> {
  if (!isTauriRuntime()) return Promise.resolve({ profiles: [], credentials: [], costs: [], web: { enabled: false, dailyLimit: 10 }, tickets: [] });
  return apiBotCommand("api_bots_snapshot");
}
export function profileAgents(data?: ApiSnapshot) {
  return (data?.profiles ?? []).filter(p => p.enabled).map(p => ({ id: "api:" + p.id, name: p.name + " · API (" + p.provider + ")", label: p.name + " · API" }));
}
