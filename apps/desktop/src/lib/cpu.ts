import { invoke } from "@tauri-apps/api/core";
import type { Layout, Project, SessionInfo } from "@desk2/protocol";
import { rootPathOf } from "@/routes/sessionsModel";
import { legacySessionKey, projectTitleKey, storedSessionKey } from "@/state/sessionParity";
import { agentName } from "./projectView";
import { isPersistentLabel } from "./chatTopic";

/** What src-tauri/src/cpu.rs reads. */
export interface CpuSample { at: number; user: number; system: number; /** The graphics card, %; null where Desk cannot tell, here and below. */ gpu: number | null }
export interface CpuProcess {
  name: string;
  /** % of one core. */
  percent: number;
  /** % of the graphics card. */
  gpu: number | null;
  /** The tile or the chat it runs in. */
  owner: string | null;
}
export interface CpuDetails {
  celsius: number | null;
  cores: number;
  /** The last 1, 5 and 15 minutes; null: Windows does not count it. */
  load: [number, number, number] | null;
  /** The graphics card in the last 10 s, %. */
  gpu: number | null;
  /** One for every 5 s, oldest first. */
  history: CpuSample[];
  top: CpuProcess[];
  busiest: { owner: string; program: string; percent: number } | null;
}

export const cpuApi = {
  /** `processes`: also what uses the processor most. */
  details: (processes: boolean): Promise<CpuDetails> => invoke("cpu_details", { processes }),
};

/** Ten minutes of the chart. */
export const HISTORY = 120;

export const busy = (s: CpuSample) => Math.min(100, s.user + s.system);

export const average = (history: CpuSample[]): number =>
  history.length ? history.reduce((sum, s) => sum + busy(s), 0) / history.length : 0;

export type Busy = "cpu" | "gpu";
/** The processes in the order of the column the person chose. */
export const sorted = (top: CpuProcess[], by: Busy): CpuProcess[] =>
  [...top].sort((a, b) => (by === "gpu" ? (b.gpu ?? 0) - (a.gpu ?? 0) || b.percent - a.percent : b.percent - a.percent)).slice(0, 8);

/** `mirror`: the chat only shows what happens in the terminal of its tile, so the tile keeps the name of the agent. */
interface Named { id: string; title: string; tile: string | null; mirror?: boolean }

/** Who a process works for, in the words of the screen: the tile ("shop · Claude #2") or the chat. */
export function ownerOf(
  id: string,
  desk: { sessions: SessionInfo[]; projects: Project[]; titles: Layout["titles"] },
  chats: Named[],
): { label: string; slug: string | null } | null {
  const chat = chats.find((c) => c.id === id);
  const slug = chat?.tile ?? id.replace(/^tile:/, "");
  const session = desk.sessions.find((s) => s.slug === slug);
  if (!session) {
    if (chat) return { label: isPersistentLabel(chat.title) ? "" : chat.title, slug: null };
    // A bot whose conversation is not open here.
    return id.startsWith("bot:") ? { label: `Bot · ${id.slice(4)}`, slug: null } : null;
  }
  const root = rootPathOf(session.path, desk.projects);
  const project = desk.titles[projectTitleKey(root)] ?? desk.projects.find((p) => p.path === root)?.name ?? root.split(/[\\/]/).filter(Boolean).pop() ?? root;
  const own = [slug, storedSessionKey(session), legacySessionKey(session)].find((key) => desk.titles[key]);
  const rawTalk = chats.find((c) => c.tile === slug && !c.mirror)?.title.trim();
  const talk = rawTalk && !isPersistentLabel(rawTalk) ? rawTalk : "";
  const agent = agentName(session.agent) + (session.instance > 0 ? ` #${session.instance + 1}` : "");
  return { label: `${project} · ${(own && desk.titles[own]) || talk || agent}`, slug };
}
