import type { ReactNode, Ref } from "react";
import type { Layout } from "@desk2/protocol";
import { chatAppearance, chatSettings } from "@/lib/chatUi";

/** The shared conversation root, including tile mirrors and standalone conversations. */
export function ChatAppearance({ layout, paneRef, children }: { layout?: Partial<Layout> | null; paneRef?: Ref<HTMLDivElement>; children: ReactNode }) {
  return <div ref={paneRef} className="chat-appearance" data-match-terminal={chatSettings(layout ?? {}).matchTerminal} style={chatAppearance(layout ?? {})}>{children}</div>;
}
