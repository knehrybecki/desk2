// What the light of the message field says (docs/UI.md, "Pole pisania"), and the words about the agent at work.
import type { QuietStep } from "./answerParts";
import { describeTool, type Block } from "./chatModel";

import type { LightState, LiveState } from "@desk2/ui";
export { runClock, type LightState, type LiveState } from "@desk2/ui";

/** One light at a time: a conversation first, then what the owner does, then the agent. `waits`: the agent stands until the owner answers. */
export function lightState(now: { live?: LiveState | null; dictating: boolean; improving: boolean; busy: boolean; waits: boolean; ready: boolean }): LightState {
  if (now.live) return now.live;
  if (now.dictating) return "dictating";
  if (now.improving) return "improving";
  if (now.busy && !now.waits) return "working";
  return now.ready ? "ready" : "rest";
}

type Tr = (text: string) => string;

/** A step that only looks, while it runs: its own words say what was done, not what is being done. */
export function quietNow(kind: QuietStep["kind"], tr: Tr): string {
  switch (kind) {
    case "read": return tr("Czyta pliki");
    case "search": case "list": return tr("Przeszukuje pliki");
    case "git": return tr("Sprawdza repozytorium");
    case "web": return tr("Szuka w sieci");
    case "browser": return tr("Używa przeglądarki");
    case "skill": return tr("Używa skilla");
    case "task": return tr("Uruchamia pomocnika");
    case "session": return tr("Pracuje z sesjami");
    default: return tr("Używa narzędzia");
  }
}

/** What the agent does right now, in a few words. */
export function workStep(blocks: Block[], tr: Tr): string {
  const last = blocks.at(-1);
  const helpers = blocks.filter((b) => b.kind === "subagent" && b.status === "running").length;
  if (helpers) return helpers > 1 ? tr("Pracują pomocnicy") : tr("Pracuje pomocnik");
  const tool = blocks.findLast((b) => b.kind === "tool" && b.status === "running");
  if (tool?.kind === "tool") {
    const { kind, target } = describeTool(tool.name, tool.input);
    const with_ = (verb: string) => [verb, target.split("\n")[0].slice(0, 80)].filter(Boolean).join(" ");
    switch (kind) {
      case "read": return with_(tr("Czyta"));
      case "search": case "list": return tr("Przeszukuje pliki");
      case "edit": return with_(tr("Zmienia"));
      case "shell": return with_(tr("Uruchamia"));
      case "web": return tr("Szuka w sieci");
      case "browser": return tr("Używa przeglądarki");
      case "plan": return tr("Układa plan");
      case "task": return tr("Uruchamia pomocnika");
      default: return with_(tr("Używa"));
    }
  }
  if (last?.kind === "compaction" && last.state === "running") return tr("Skraca rozmowę");
  if (last?.kind === "text") return tr("Pisze odpowiedź");
  return tr("Myśli…");
}
