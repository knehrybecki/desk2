import { createContext, useContext, type ReactNode } from "react";
import type { SchematCard } from "@desk2/protocol";
import type { PickedAttachment } from "@/lib/chatStore";

export interface ChatCardEnv {
  threadId: string;
  turnId: string;
  root: string;
  /** True for an older turn: decision and sketch cards are read-only ("stare"). */
  stale: boolean;
  /** True while this message is actively streaming from the agent. */
  streaming: boolean;
  /** True when card entrance / stroke animations are allowed (not historical, motion active). */
  animate: boolean;
  /** True while the agent is currently working (decisions still send via queue). */
  busy: boolean;
  /** Send a plain-text message (and optional attachments) through Desk's existing chat send/queue path. */
  sendMessage?: (text: string, attachments?: PickedAttachment[]) => void;
  /** Persist a rendered sketch PNG and return an attachment ready for `sendMessage`. */
  prepareSketchAttachment?: (base64Png: string) => Promise<PickedAttachment | null>;
  /** A picture that an agent on another computer had made: it is not among the artifacts of this one. */
  madePicture?: (id: string) => Promise<string>;
  /** Resolve a safe `artifact:<id>` or relative project path to a displayable URL (`still` iframe or data URL). */
  resolveImage?: (ref: string) => Promise<{ kind: "image" | "frame"; url: string } | null>;
  /** Load an earlier version of a plan `schemat` card from Desk artifacts for v1 -> v2 comparison. */
  resolvePlanVersion?: (artefaktId: string, version: number) => Promise<SchematCard | null>;
}

const DEFAULT_ENV: ChatCardEnv = {
  threadId: "",
  turnId: "",
  root: "",
  stale: false,
  streaming: false,
  animate: false,
  busy: false,
};

const ChatCardContext = createContext<ChatCardEnv>(DEFAULT_ENV);

export function ChatCardProvider({ value, children }: { value: ChatCardEnv; children: ReactNode }) {
  return <ChatCardContext.Provider value={value}>{children}</ChatCardContext.Provider>;
}

export function useChatCardEnv(): ChatCardEnv {
  return useContext(ChatCardContext);
}
