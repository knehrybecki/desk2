import type { Layout, RestoredSession, SessionInfo } from "@desk2/protocol";
import { startupKeys, startupSessionExists } from "./sessionParity";

/** A paused session stands where a live one would, for matching saved tiles. */
function asLive(r: RestoredSession): SessionInfo {
  return { slug: r.slug, path: r.path, agent: r.agent, instance: r.instance, account: r.account || undefined };
}

/**
 * The tiles autostart may open. A tile a restart took has a saved snapshot:
 * it waits paused for "Wznów" and never starts by itself.
 */
export function autostartKeys(
  layout: Pick<Layout, "lanes" | "autostart" | "tileAccounts" | "projectAccounts">,
  paused: readonly RestoredSession[],
): string[] {
  const keys = startupKeys(layout);
  if (paused.length === 0) return keys;
  const stand = paused.map(asLive);
  return keys.filter((key) => !startupSessionExists(key, layout, stand));
}

/** Resume paused sessions one after another; a failure is reported and the rest still resume. */
export async function resumeAll(
  slugs: readonly string[],
  resume: (slug: string) => Promise<unknown>,
  onError: (slug: string, err: unknown) => void,
): Promise<string[]> {
  const done: string[] = [];
  for (const slug of slugs) {
    try {
      await resume(slug);
      done.push(slug);
    } catch (err) {
      onError(slug, err);
    }
  }
  return done;
}
