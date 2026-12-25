import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { AgentTalkEvent } from "./callEngine";
import { isTauriRuntime } from "./runtime";
export interface CallRules {
  approval: boolean; approvalMinutes: number; tests: boolean; deploy: boolean; limit: boolean;
  agents: string[]; destination: "mac" | "phone" | "both";
  quiet: boolean; quietStart: number; quietEnd: number;
}
export interface CallSession { slug: string; agent: string; path: string }
export interface CallHistory {
  id: string; session: CallSession; reason: string; at: number; destination: CallRules["destination"];
  status: string; laterAt: number | null;
}
export interface CallStatus {
  rules: CallRules; agents: string[]; sessions: CallSession[]; history: CallHistory[]; phoneReady: boolean;
}
export const defaultCallRules = (): CallRules => ({
  approval: false, approvalMinutes: 2, tests: false, deploy: false, limit: false, agents: [],
  destination: "mac", quiet: true, quietStart: 1320, quietEnd: 420,
});
let preview: CallStatus = { rules: defaultCallRules(), agents: [], sessions: [], history: [], phoneReady: false };
export const callTime = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
export function callMinutes(value: string): number | null {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) return null;
  const [h,m] = value.split(":").map(Number); return h*60+m;
}
export interface TestCallResult {
  status: "mac_only" | "confirmed" | "unknown_old_app";
  confirmed: boolean;
  message: string;
}
export const agentCalls = {
  status: (): Promise<CallStatus> => isTauriRuntime() ? invoke("agent_calls_status") : Promise.resolve(preview),
  save: async (rules: CallRules): Promise<void> => {
    if (isTauriRuntime()) await invoke("agent_calls_save", { rules });
    else preview = { ...preview, rules };
  },
  test: (slug: string): Promise<TestCallResult> => invoke("agent_calls_test", { slug }),
  finish: (id: string, status: "declined" | "later" | "ended"): Promise<void> => invoke("agent_call_finish", { id, status }),
  answer: (id: string): Promise<string> => invoke("agent_call_answer", { id }),
  say: (id: string, text: string): Promise<string> => invoke("agent_call_say", { id, text }),
  talk: (id: string): Promise<void> => invoke("agent_call_talk", { id }),
  mute: (id: string): Promise<void> => invoke("agent_call_mute", { id }),
  onTalk: async (cb: (ev: AgentTalkEvent) => void): Promise<() => void> =>
    isTauriRuntime() ? listen<AgentTalkEvent>("agent-call://talk", (ev) => cb(ev.payload)) : () => {},
  end: (id: string): Promise<void> => invoke("agent_call_end", { id }),
};
