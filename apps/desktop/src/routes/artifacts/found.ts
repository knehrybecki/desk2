import type { Artifact } from "@desk2/protocol";
import type { Block, Turn } from "@/lib/chatModel";

/** A version saved in a conversation. What the artifact is now comes from Desk, never from the conversation. */
export interface SavedArtifact {
  id: string;
  version: number;
}

const TOOL = /(?:save|restore)_artifact\b/;
/** An ACP agent may tell the kind of a step ("execute" becomes Bash) and put the tool only in its fields. */
const FIELD = /"(?:ToolName|title)":"[^"\\]*(?:save|restore)_artifact"/;
const saves = (name: string, input: string) => TOOL.test(name === "exec" ? input : name) || FIELD.test(input);

/** Every artifact the agent has saved with a tool in these blocks, in order. */
export function artifactsIn(blocks: Block[]): SavedArtifact[] {
  return blocks.flatMap((b) => {
    if (b.kind === "subagent") return artifactsIn(b.children);
    // Codex calls tools from inside a script, so there the name stands in the code.
    if (b.kind !== "tool" || b.status !== "ok" || !saves(b.name, b.input)) return [];
    // The answer may be wrapped in other JSON, with its quotes escaped, and cut at the end.
    const text = (b.output ?? "").replace(/\\+(["\\/])/g, "$1");
    return [...text.matchAll(/"artifact":\s*"([^"]+)",\s*"card":\s*true/g)].flatMap(({ 1: id, index }) => {
      const rest = text.slice(index);
      const answer = rest.slice(0, rest.indexOf("}") + 1 || undefined);
      // The same content once more is no new version.
      if (/"new":\s*false/.test(answer)) return [];
      return [{ id, version: Number(/"version":\s*(\d+)/.exec(answer)?.[1] ?? 0) }];
    });
  });
}

/** What was saved in each turn, also by a file: a terminal without Desk's tools leaves no trace of it in its answers. */
export function artifactsOf(turns: Turn[], tile: string | null, all: Artifact[]): SavedArtifact[][] {
  const files = !tile
    ? []
    : all.flatMap((a) => a.versions.filter((v) => v.author.via === "file" && v.author.tile === tile).map((v) => ({ id: a.id, version: v.n, at: v.atMs })));
  return turns.map((t, i) => {
    if (t.role !== "agent") return [];
    const until = turns.slice(i + 1).find((next) => next.role === "agent")?.at ?? Infinity;
    const mine = files.filter((f) => f.at >= t.at && f.at < until).sort((a, b) => a.at - b.at);
    return [...artifactsIn(t.blocks), ...mine.map(({ id, version }) => ({ id, version }))];
  });
}
