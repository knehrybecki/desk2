import type { SessionInfo } from "@desk2/protocol";

export type InFlightInstances = Map<string, Set<number>>;

function keyOf(path: string, agent: string): string {
  return `${path}\0${agent}`;
}

/**
 * Reserves the next unused instance number for `(path, agent)` synchronously
 * before awaiting backend session creation, preventing concurrent launches
 * (such as two rapid Run targets) from colliding on the same instance.
 */
export function reserveNextInstance(
  inFlight: InFlightInstances,
  sessions: readonly Pick<SessionInfo, "path" | "agent" | "instance">[],
  path: string,
  agent: string,
): number {
  const key = keyOf(path, agent);
  const reserved = inFlight.get(key) ?? new Set<number>();
  const used = new Set(sessions.filter((s) => s.path === path && s.agent === agent).map((s) => s.instance));
  let next = 0;
  while (used.has(next) || reserved.has(next)) next++;
  reserved.add(next);
  inFlight.set(key, reserved);
  return next;
}

/** Releases an in-flight instance reservation once the launch completes and sessions refresh. */
export function releaseReservedInstance(
  inFlight: InFlightInstances,
  path: string,
  agent: string,
  instance: number,
): void {
  const key = keyOf(path, agent);
  const reserved = inFlight.get(key);
  if (!reserved) return;
  reserved.delete(instance);
  if (reserved.size === 0) inFlight.delete(key);
}
