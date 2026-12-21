import type { ReactNode } from "react";
import type { Layout } from "@desk2/protocol";
import { chatAppearance, chatSettings } from "@/lib/chatUi";

/** The shared conversation root, including tile mirrors and standalone conversations. */
export function ChatAppearance({ layout, children }: { layout?: Partial<Layout> | null; children: ReactNode }) {
  return <div className="chat-appearance" data-match-terminal={chatSettings(layout ?? {}).matchTerminal} style={chatAppearance(layout ?? {})}>{children}</div>;
}
