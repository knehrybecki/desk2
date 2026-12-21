export interface ChangelogSection {
  title: string;
  items: string[];
}

export interface ChangelogRelease {
  version: string;
  date: string | null;
  sections: ChangelogSection[];
}

interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  pre: string[];
}

function parseSemver(raw: string): ParsedSemver | null {
  const cleaned = raw.trim().replace(/^v/i, "").split("+")[0];
  const dash = cleaned.indexOf("-");
  const core = dash >= 0 ? cleaned.slice(0, dash) : cleaned;
  const preRaw = dash >= 0 ? cleaned.slice(dash + 1) : "";
  const parts = core.split(".");
  if (parts.length !== 3) return null;
  const nums = parts.map((p) => (/^\d+$/.test(p) ? Number(p) : Number.NaN));
  if (nums.some((n) => !Number.isFinite(n))) return null;
  const pre = preRaw ? preRaw.split(".").filter(Boolean) : [];
  return { major: nums[0], minor: nums[1], patch: nums[2], pre };
}

/** SemVer 2.0.0 comparator supporting prerelease tags (e.g. 2.0.0-alpha.1 < 2.0.0-alpha.2 < 2.0.0). */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return a.localeCompare(b);
  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  if (pa.patch !== pb.patch) return pa.patch - pb.patch;
  if (pa.pre.length === 0 && pb.pre.length === 0) return 0;
  if (pa.pre.length === 0) return 1;
  if (pb.pre.length === 0) return -1;
  const len = Math.max(pa.pre.length, pb.pre.length);
  for (let i = 0; i < len; i++) {
    const ia = pa.pre[i];
    const ib = pb.pre[i];
    if (ia === undefined) return -1;
    if (ib === undefined) return 1;
    if (ia === ib) continue;
    const na = /^\d+$/.test(ia);
    const nb = /^\d+$/.test(ib);
    if (na && nb) return Number(ia) - Number(ib);
    if (na !== nb) return na ? -1 : 1;
    return ia < ib ? -1 : 1;
  }
  return 0;
}

/** Parses a Keep a Changelog Markdown document into structured releases (skipping Unreleased). */
export function parseChangelog(markdown: string): ChangelogRelease[] {
  const releases: ChangelogRelease[] = [];
  let current: ChangelogRelease | null = null;
  let section: ChangelogSection | null = null;

  for (const rawLine of markdown.split(/\r?\n/)) {
    const line = rawLine.trim();
    const relMatch = /^##\s+\[([^\]]+)\](?:\s*-\s*(.+))?$/.exec(line);
    if (relMatch) {
      const version = relMatch[1].trim();
      if (version.toLowerCase() === "unreleased") {
        current = null;
        section = null;
        continue;
      }
      current = {
        version,
        date: relMatch[2]?.trim() || null,
        sections: [],
      };
      releases.push(current);
      section = null;
      continue;
    }
    if (!current) continue;
    const secMatch = /^###\s+(.+)$/.exec(line);
    if (secMatch) {
      section = { title: secMatch[1].trim(), items: [] };
      current.sections.push(section);
      continue;
    }
    const bulletMatch = /^[-*]\s+(.+)$/.exec(line);
    if (bulletMatch && section) {
      section.items.push(bulletMatch[1].trim());
    }
  }

  return releases.filter((r) => r.sections.some((s) => s.items.length > 0));
}

/** Returns releases strictly newer than `lastSeenVersion`, or all releases when empty. */
export function releasesNewerThan(
  releases: readonly ChangelogRelease[],
  lastSeenVersion: string | null | undefined,
): ChangelogRelease[] {
  const seen = lastSeenVersion?.trim();
  if (!seen) return [...releases];
  return releases.filter((r) => compareSemver(r.version, seen) > 0);
}

/** Highest SemVer version present in the parsed releases, or empty string. */
export function latestChangelogVersion(releases: readonly ChangelogRelease[]): string {
  if (releases.length === 0) return "";
  return releases.reduce((best, r) => (compareSemver(r.version, best) > 0 ? r.version : best), releases[0].version);
}


/** Never move the last-seen marker backwards when an older installation is opened. */
export async function saveSeenRelease(latest: string, lastSeen: string, save: (version: string) => Promise<void>) {
  if (latest && (!lastSeen || compareSemver(latest, lastSeen) > 0)) await save(latest);
}
