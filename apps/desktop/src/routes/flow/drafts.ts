import type { Block } from "@/lib/chatModel";

/** A workflow put together in a conversation. What it says now comes from Desk, never from the conversation. */
export interface FlowDraft {
  project: string;
  id: string;
}

const TOOL = /workflow_draft\b/;
const DRAFTS_CACHE = new WeakMap<Block[], Map<string, FlowDraft[]>>();

/** Every workflow the agent has drafted in these blocks, in order. `project`: where to look when the answer was cut short. */
export function draftsIn(blocks: Block[], project: string): FlowDraft[] {
  if (blocks.length === 0) return [];
  let byProject = DRAFTS_CACHE.get(blocks);
  const cached = byProject?.get(project);
  if (cached) return cached;
  const result = blocks.flatMap((b) => {
    if (b.kind === "subagent") return draftsIn(b.children, project);
    // Codex calls tools from inside a script, so there the name stands in the code.
    if (b.kind !== "tool" || b.status !== "ok" || !TOOL.test(b.name === "exec" ? b.input : b.name)) return [];
    // The answer may be wrapped in other JSON, with its quotes escaped, and cut at the end.
    const text = (b.output ?? "").replace(/\\+(["\\/])/g, "$1");
    return [...text.matchAll(/"card":\s*true/g)].flatMap(({ index }) => {
      const answer = text.slice(Math.max(0, text.lastIndexOf("{", index)));
      const id = /"id":\s*"([^"]+)"/.exec(answer)?.[1];
      return id ? [{ project: /"project":\s*"([^"]+)"/.exec(answer)?.[1] ?? project, id }] : [];
    });
  });
  if (!byProject) {
    byProject = new Map();
    DRAFTS_CACHE.set(blocks, byProject);
  }
  byProject.set(project, result);
  return result;
}
