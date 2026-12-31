import type { GraphCommit } from "@desk2/protocol";

/** One stroke of the drawing inside a row, `tone` picks its colour. */
export interface Stroke { d: string; tone: number }
export interface CommitLine { x: number; tone: number; strokes: Stroke[] }

export const ROW = 32;
const STEP = 14;
/** Further branches share the last line, so the drawing never takes the place of the commits. */
const MOST = 8;
const TONES = 4;
const xOf = (lane: number) => Math.min(lane, MOST - 1) * STEP + 8;

/** The lines between commits, for a list in topological order (a commit always stands above its parents). */
export function commitLines(commits: GraphCommit[]): { width: number; rows: CommitLine[] } {
  /** The hash each line goes down to; `null` is a free place. */
  const lanes: (string | null)[] = [];
  const free = (but = -1) => {
    const at = lanes.findIndex((hash, i) => hash === null && i !== but);
    return at < 0 ? lanes.length : at;
  };
  const mid = ROW / 2;
  const rows = commits.map(({ commit, parents }) => {
    const coming = lanes.flatMap((hash, i) => (hash === commit.hash ? [i] : []));
    const lane = coming[0] ?? free();
    const x = xOf(lane);
    const strokes: Stroke[] = [];
    lanes.forEach((hash, i) => {
      if (hash && hash !== commit.hash) strokes.push({ d: `M${xOf(i)} 0V${ROW}`, tone: i % TONES });
    });
    for (const i of coming) {
      strokes.push({ d: `M${xOf(i)} 0C${xOf(i)} 10 ${x} 6 ${x} ${mid}`, tone: i % TONES });
      lanes[i] = null;
    }
    parents.forEach((parent, n) => {
      let to = n ? lanes.indexOf(parent) : lane;
      if (to < 0) to = free(lane);
      lanes[to] = parent;
      strokes.push({ d: `M${x} ${mid}C${x} 26 ${xOf(to)} 22 ${xOf(to)} ${ROW}`, tone: Math.max(to, lane) % TONES });
    });
    // A new line may start behind the end of the list.
    for (let i = 0; i < lanes.length; i++) lanes[i] ??= null;
    return { x, tone: lane % TONES, strokes };
  });
  return { width: Math.max(1, Math.min(lanes.length, MOST)) * STEP + 2, rows };
}

export interface CommitRef { name: string; head: boolean }

/** "HEAD -> dev, origin/dev, tag: v1" as names; `head` is the branch that is checked out. */
export function commitRefs(refs: string): CommitRef[] {
  return refs.split(", ").filter((ref) => ref && !ref.endsWith("/HEAD")).map((ref) => ({
    name: ref.replace(/^HEAD -> |^tag: /, ""), head: ref.startsWith("HEAD"),
  }));
}
