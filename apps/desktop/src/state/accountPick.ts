import type { Account, Layout } from "@desk2/protocol";

/** Shows the account list (current first) and resolves the chosen id, or null on cancel. */
export type AskAccount = (accounts: Account[], current: string) => Promise<string | null>;

/**
 * Account for a Claude session opened by hand (as the classic Desk did with two or more accounts).
 * undefined: no choice needed (the backend uses the saved/default account); null: cancelled.
 */
export async function chooseNewSessionAccount(
  agent: string, explicit: string | undefined, accounts: readonly Account[], current: string, ask: AskAccount,
): Promise<string | null | undefined> {
  if (explicit !== undefined || agent !== "claude") return explicit;
  const claude = accounts.filter((a) => a.agent === "claude");
  if (claude.length < 2) return undefined;
  return ask(claude, current);
}

/** The project's saved Claude account while it still exists, otherwise the default one. */
export function currentClaudeAccount(layout: Pick<Partial<Layout>, "projectAccounts">, path: string, accounts: readonly Account[]): string {
  const claude = accounts.filter((a) => a.agent === "claude");
  const saved = layout.projectAccounts?.[path];
  if (saved && claude.some((a) => a.id === saved)) return saved;
  return claude.find((a) => a.isDefault)?.id ?? claude[0]?.id ?? "claude-default";
}

/** A different choice becomes the project's account for later sessions; null when unchanged. */
export function pickedAccountLayout(
  layout: Pick<Partial<Layout>, "projectAccounts">, path: string, picked: string, current: string,
): Partial<Layout> | null {
  if (picked === current) return null;
  return { projectAccounts: { ...(layout.projectAccounts ?? {}), [path]: picked } };
}
