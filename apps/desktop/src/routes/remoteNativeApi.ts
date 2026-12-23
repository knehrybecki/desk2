import { invoke } from "@tauri-apps/api/core";
import type { PhoneRights, RemoteDevice, RemotePushSubscription, ServerHost, ServerInventory } from "@desk2/protocol";

export type PushEvent = "approval" | "finished" | "botReply" | "call";
export interface PushPreferences { events: PushEvent[]; quiet: boolean; quietStart: number; quietEnd: number }
export interface PushDelivery { at: number; accepted: number; confirmed?: number; failed: number; code: string | null }
export interface PushView {
  server: string; hasToken: boolean; preferences: PushPreferences; devices: Record<string, boolean>;
  /** Phones that Desk reaches through Apple. */
  apple: string[];
  /** Phones with Android that come for their notices, and whether notifications are allowed on them. */
  direct?: Record<string, boolean>;
  channels: { kind: string; enabled: boolean; configured: boolean }[]; lastDelivery: PushDelivery | null;
}
export interface AppleKey { configured: boolean; teamId: string; keyId: string; bundleId: string; /** iPhones are reached without a key too. */ server: boolean }
export interface TailscaleStatus { state: string; name: string | null; addresses: string[] }
export const remoteNative = {
  push: () => invoke<PushView>("remote_push_settings"),
  savePush: (settings: { server: string; token: string | null; preferences: PushPreferences }) =>
    invoke<void>("remote_set_push_settings", { settings }),
  device: (nodeId: string, enabled: boolean) => invoke<void>("remote_set_push_device", { nodeId, enabled }),
  rights: (nodeId: string, rights: PhoneRights) => invoke<boolean>("remote_set_rights", { nodeId, rights }),
  channel: (channel: { kind: string; enabled: boolean; endpoint?: string; token?: string; target?: string }) =>
    invoke<void>("remote_set_push_channel", { channel }),
  appleKey: () => invoke<AppleKey>("apns_status"),
  /** Without `keyId` the id is read from the name of the file; "KEY_ID" says that it is not there. */
  addAppleKey: (p8Path: string, keyId?: string) => invoke<AppleKey>("apns_configure", { input: { p8Path, keyId } }),
  removeAppleKey: () => invoke<AppleKey>("apns_remove"),
  testPush: () => invoke<PushDelivery>("remote_test_push"),
  tailscale: () => invoke<TailscaleStatus>("remote_tailscale_status"),
  addHost: (host: ServerHost) => invoke<ServerInventory>("remote_add_host", { host }),
  removeHost: (alias: string) => invoke<ServerInventory>("remote_remove_host", { alias }),
  testHost: (alias: string) => invoke<{ ok: boolean; code: string }>("remote_test_host", { alias }),
  sshCommand: (alias: string) => invoke<string>("remote_ssh_command", { alias }),
};
/** What a phone may do now. One paired before the rights existed had a single switch for sessions and approvals. */
export function rightsOf(d: Pick<RemoteDevice, "terminalAccess" | "rights">): PhoneRights {
  const sessions = !!d.terminalAccess;
  return { ...(d.rights ?? { approvals: sessions, screen: false, power: false, unlock: false, files: false }), sessions };
}
const DELIVERY_HELP: Record<string, string> = {
  NO_PHONE: "Żaden telefon nie ma włączonych powiadomień.",
  PHONE_OFF: "Powiadomienia są wyłączone w telefonie. Włącz je w aplikacji Desk, w Ustawieniach.",
  PHONE_AWAY: "Telefon nie ma teraz połączenia z tym komputerem. Sprawdź w nim internet i otwórz Desk.",
  PHONE_SILENT: "Telefon jest połączony, ale nie potwierdził powiadomienia. Otwórz na nim Desk i spróbuj ponownie.",
  PHONE_OLD_APP: "Aplikacja w telefonie nie zgłosiła się po powiadomienia. Zaktualizuj ją i otwórz.",
  APPLE_KEY: "Dodaj klucz Apple, żeby wysyłać na iPhone’a.",
  APPLE_KEY_FILE: "Zapisany klucz Apple jest uszkodzony. Dodaj go jeszcze raz.",
  APPLE_GONE: "Apple nie zna już tego iPhone’a. Otwórz na nim Desk, a zgłosi się od nowa.",
  APPLE_NETWORK: "Brak połączenia z Apple. Desk spróbuje ponownie.",
  RELAY_OLD_APP: "Zaktualizuj Desk na iPhonie i otwórz go, a powiadomienia włączą się same.",
  RELAY_PHONE: "Serwer powiadomień nie zna jeszcze tego iPhone’a. Otwórz na nim Desk przy działającym internecie.",
  RELAY_LIMIT: "Za dużo powiadomień naraz na ten telefon. Spróbuj za chwilę.",
  RELAY_APPLE: "Serwer powiadomień nie może teraz wysyłać przez Apple. Spróbuj później. Zwykłe powiadomienia Desk ponowi sam.",
  RELAY_DOWN: "Serwer powiadomień nie odpowiada. Sprawdź internet i spróbuj później. Zwykłe powiadomienia Desk ponowi sam.",
  APPLE_InvalidProviderToken: "Apple odrzuca ten klucz. Sprawdź, czy nie jest usunięty i czy pochodzi z tego samego konta co aplikacja.",
  APPLE_BadEnvironmentKeyIdInToken: "Ten klucz nie działa z tą wersją aplikacji. Utwórz w Apple klucz dla Sandbox i Production.",
};
export function deliveryLabel(value: PushDelivery, tr: (text: string) => string = (text) => text): string {
  const help = value.code ? DELIVERY_HELP[value.code] : undefined;
  const confirmed = value.confirmed ? `${tr("Telefon pokazał powiadomienie")}: ${value.confirmed}.` : "";
  if (help) return [confirmed, tr(help)].filter(Boolean).join(" ");
  if (confirmed && value.confirmed === value.accepted && !value.failed) return confirmed;
  return `${tr("Serwer przyjął")}: ${value.accepted}. ${tr("Błędy")}: ${value.failed}${value.code ? " (" + value.code + ")" : ""}. ${tr("To nie jest potwierdzenie odbioru telefonu.")}`;
}
/** Why a phone gets no notifications although nothing is wrong in Desk; null when there is nothing to say. */
export function phoneNoticeHelp(d: Pick<RemoteDevice, "nodeId" | "name">, push: PushView | undefined): string | null {
  if (!push || push.apple.includes(d.nodeId)) return null;
  const allowed = push.direct?.[d.nodeId];
  if (allowed === false) return DELIVERY_HELP.PHONE_OFF;
  return allowed === undefined && d.name === "Android" ? DELIVERY_HELP.PHONE_OLD_APP : null;
}
export function minuteInput(value: number): string {
  return `${String(Math.floor(value / 60)).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`;
}
export function minuteValue(value: string): number {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) throw new Error("Nieprawidłowa godzina.");
  return Number(match[1]) * 60 + Number(match[2]);
}
export type { RemotePushSubscription };
