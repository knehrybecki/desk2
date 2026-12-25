import { createContext } from "react";
import type { ChatStore } from "@/lib/chatStore";
import type { KeptChats } from "@/lib/keptChats";
import type { MessageQueue } from "@/lib/messageQueue";
import type { NightMoves } from "@/lib/nightMoves";
import type { TeamChannel } from "@/lib/teamChannel";
import type { PhoneBridge } from "@/phone/bridge";

export interface ChatsCoreValue {
  store: ChatStore;
  /** Messages the owner wrote while an agent was working. */
  queue: MessageQueue;
  /** Conversations of Rozmowy and of the tiles, kept across a restart. */
  kept: KeptChats;
  /** The channel shared by the bots. */
  team: TeamChannel;
  phone: PhoneBridge;
  /** Sessions that go on at another account. */
  nights: NightMoves;
}

/**
 * Held in its own module so consumers (e.g. workStatus.tsx) can opt into
 * zero-rerender access in production while staying compatible with unit tests
 * that partially mock `@/state/chats` with only `useChats`.
 */
export const ChatsCoreContext = createContext<ChatsCoreValue | null>(null);
