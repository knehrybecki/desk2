import type { Account, AgentInfo, Layout } from "@desk2/protocol";
import { currentClaudeAccount } from "@/state/accountPick";
import type { ChatChange, CreateOptions, ThreadMeta } from "./chatStore";
import { threadModel } from "./tileChat";

/** What the person picked last in a session. A new session starts with it. */
export type LastChoice = Partial<Pick<ThreadMeta, "modelIdx" | "effort" | "selectedModel" | "autoModel" | "fastMode" | "ultracode">> & {
  /** Claude profile. Kept while another agent is used, so the way back to Claude still knows it. */
  claudeAccount?: string;
};

const KEY = "desk-last-session-choice";
const REMEMBERED = ["modelIdx", "effort", "selectedModel", "autoModel", "fastMode", "ultracode", "account"] as const;

export function readLastChoice(): LastChoice {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? "null");
    return v && typeof v === "object" ? v as LastChoice : {};
  } catch {
    return {};
  }
}

function save(choice: LastChoice) {
  try { localStorage.setItem(KEY, JSON.stringify(choice)); } catch { /* the choice is just not remembered */ }
}

/** After a change by hand in the chat of a session; other changes (permissions, MCP) are not remembered. */
export function rememberChoice(meta: ThreadMeta, change: ChatChange) {
  if (!REMEMBERED.some((key) => key in change)) return;
  const { modelIdx, effort, selectedModel, autoModel, fastMode, ultracode } = meta;
  const claudeAccount = (threadModel(meta).agent === "claude" && meta.account) || readLastChoice().claudeAccount;
  save({ modelIdx, effort, selectedModel, autoModel, fastMode, ultracode, claudeAccount });
}

export function rememberAccount(claudeAccount: string) {
  save({ ...readLastChoice(), claudeAccount });
}

/** Account of the new terminal and the settings of its chat. A removed account or agent is not used. */
export function startChoice(
  last: LastChoice, startAgent: string, path: string, layout: Pick<Layout, "projectAccounts" | "leaderAgent">,
  accounts: readonly Account[], agents: readonly AgentInfo[],
): { account: string; chat: Partial<CreateOptions> } {
  const claude = accounts.some((a) => a.agent === "claude" && a.id === last.claudeAccount)
    ? last.claudeAccount! : currentClaudeAccount(layout, path, accounts);
  const account = startAgent === "claude" ? claude : "";
  const { claudeAccount: _, ...picked } = last;
  const byDefault = { account, chat: { autoModel: layout.leaderAgent === "auto" } };
  if (picked.modelIdx === undefined) return byDefault;
  const model = threadModel({ modelIdx: picked.modelIdx, selectedModel: picked.selectedModel });
  const program = picked.selectedModel?.program;
  const installed = agents.some((a) => a.installed && (program
    ? a.id === program || a.command === program || (program === "agy" && a.id === "antigravity")
    : a.id === model.agent));
  if (!picked.autoModel && !installed) return byDefault;
  return { account, chat: { ...picked, autoModel: !!picked.autoModel, account: model.agent === "claude" ? claude || undefined : undefined } };
}
