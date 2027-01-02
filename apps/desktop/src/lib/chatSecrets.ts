import { invoke } from "@tauri-apps/api/core";
import type { ChatSecretMeta, ChatSecretStatus } from "@desk2/protocol";

export async function createChatSecret(
  label: string,
  value: string,
  conversationId?: string,
): Promise<ChatSecretMeta> {
  return invoke<ChatSecretMeta>("chat_secret_create", {
    label,
    value,
    conversationId: conversationId ?? null,
  });
}

export async function revokeChatSecret(id: string): Promise<ChatSecretMeta> {
  return invoke<ChatSecretMeta>("chat_secret_revoke", { id });
}

export async function getChatSecretStatus(ids: string[]): Promise<ChatSecretStatus[]> {
  if (ids.length === 0) return [];
  return invoke<ChatSecretStatus[]>("chat_secret_status", { ids });
}
