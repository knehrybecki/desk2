import type { KeepChoice, LinkChoice, SharedLink, SharedOverview, SharedSkill } from "@/lib/skillsShareApi";

/** What Claude has and the others can get. The skills of Desk, of a project or of one agent do not count. */
export const givenSkills = (all: SharedOverview): SharedSkill[] => all.skills.filter((s) => s.kind === "claude" && s.claude);
export const givenLinks = (all: SharedOverview): SharedLink[] => all.links.filter((l) => l.kind === "claude" && l.claude && !l.onlyClaude);

export const cannot = (link: SharedLink, agent: string) => link.cannot.find((c) => c.agent === agent);
export const lacksSkills = (all: SharedOverview, agent: string) => givenSkills(all).filter((s) => !s.on.includes(agent));
/** Without what the agent cannot have at all: nobody can help that with a click. */
export const possibleLinks = (all: SharedOverview, agent: string) => givenLinks(all).filter((l) => l.on.includes(agent) || !cannot(l, agent));
export const lacksLinks = (all: SharedOverview, agent: string) => possibleLinks(all, agent).filter((l) => !l.on.includes(agent));
export const conflicts = (all: SharedOverview) => givenLinks(all).flatMap((link) => link.conflicts.map((c) => ({ ...c, link })));
export const everybodyHas = (all: SharedOverview) => all.damaged.length === 0 && all.agents.every((a) => !lacksSkills(all, a).length && !lacksLinks(all, a).length);

export interface Picks {
  agents: string[];
  /** Connections left out with their switch. */
  skipped: string[];
  /** Desk keeps them the same from now on. */
  keep: boolean;
  /** The one consent of the window, to the keys of the connections it names; with `keep` also to those that come later. */
  keys: boolean;
  /** `id|agent`: the settings of Claude instead of those of the agent. */
  replace: string[];
}
/** Before the first answer the switch is on, as in the accepted mockup; later it says what the person chose. */
export const firstPicks = (all: SharedOverview): Picks => ({
  agents: all.agents.filter((a) => !all.damaged.some((d) => d.agent === a)), skipped: [], keep: all.keep || !all.asked, keys: all.keep && all.keys, replace: [],
});
/** A consent given for the keys of today does not become one for all later keys. */
export const withKeep = (picks: Picks, keep: boolean): Picks => ({ ...picks, keep, keys: picks.keys && !keep });
export const keepOf = (all: SharedOverview, picks: Picks): KeepChoice => ({
  on: picks.keep, keys: picks.keep && picks.keys, skipped: picks.skipped,
  // One that cannot be ticked now was not left out by the person.
  left: all.agents.filter((a) => !picks.agents.includes(a) && !all.damaged.some((d) => d.agent === a)),
});

const taken = (picks: Picks, link: SharedLink, agent: string) => picks.replace.includes(`${link.id}|${agent}`);

/** Connections that go out with these picks. One with a key goes only with the consent. */
export function choices(all: SharedOverview, picks: Picks): LinkChoice[] {
  return givenLinks(all)
    .filter((l) => !picks.skipped.includes(l.id) && (!l.key || picks.keys))
    .map((l) => ({ id: l.id, place: l.place, key: l.key, replace: picks.agents.filter((a) => l.conflicts.some((c) => c.agent === a) && taken(picks, l, a)) }));
}

/** Who gets a connection now: those who lack it, and those whose own settings give way. */
export const receivers = (picks: Picks, link: SharedLink) =>
  picks.agents.filter((a) => !cannot(link, a) && (link.conflicts.some((c) => c.agent === a) ? taken(picks, link, a) : !link.on.includes(a)));

export function gets(all: SharedOverview, picks: Picks, agent: string): { skills: number; links: number } {
  const one = { ...picks, agents: [agent] };
  const sent = choices(all, picks).map((c) => c.id);
  return { skills: lacksSkills(all, agent).length, links: givenLinks(all).filter((l) => sent.includes(l.id) && receivers(one, l).length).length };
}

/** Connections that this agent would get if the person agreed to their keys. */
export const heldBack = (all: SharedOverview, picks: Picks, agent: string): SharedLink[] =>
  picks.keys ? [] : givenLinks(all).filter((l) => l.key && !picks.skipped.includes(l.id) && receivers({ ...picks, agents: [agent] }, l).length);

/** Folder and name of a file, on Windows too. */
export function split(path: string): [folder: string, file: string] {
  const at = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return [path.slice(0, at), path.slice(at + 1)];
}
