import { invoke } from "@tauri-apps/api/core";
import type { Layout, Project, SessionInfo } from "@desk2/protocol";
import { rootPathOf } from "@/routes/sessionsModel";
import { legacySessionKey, storedSessionKey } from "@/state/sessionParity";
import { agentName } from "./projectView";
import { isTauriRuntime } from "./runtime";

/** What src-tauri/src/cpu.rs reads. */
export interface CpuSample { at: number; user: number; system: number }
export interface CpuProcess {
  name: string;
  /** % of one core. */
  percent: number;
  /** The tile or the chat it runs in. */
  owner: string | null;
}
export interface CpuDetails {
  celsius: number | null;
  cores: number;
  /** The last 1, 5 and 15 minutes. */
  load: [number, number, number];
  /** One for every 5 s, oldest first. */
  history: CpuSample[];
  top: CpuProcess[];
  busiest: { owner: string; program: string; percent: number } | null;
}

export const cpuApi = {
  /** Null where Desk has no sensor to read: Windows, Linux, Macs with Intel. */
  temperature: (): Promise<number | null> => (isTauriRuntime() ? invoke("cpu_temperature") : Promise.resolve(null)),
  details: (): Promise<CpuDetails> => invoke("cpu_details"),
};

/** Ten minutes of the chart. */
export const HISTORY = 120;

/** The colour of a temperature; none while it is an ordinary one. */
export const heat = (celsius: number): string | undefined =>
  celsius >= 90 ? "var(--rose)" : celsius >= 75 ? "var(--amber)" : undefined;

export const busy = (s: CpuSample) => Math.min(100, s.user + s.system);

export const average = (history: CpuSample[]): number =>
  history.length ? history.reduce((sum, s) => sum + busy(s), 0) / history.length : 0;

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
  if (!session) return chat ? { label: chat.title, slug: null } : null;
  const root = rootPathOf(session.path, desk.projects);
  const project = desk.titles[root] ?? desk.projects.find((p) => p.path === root)?.name ?? root.split(/[\\/]/).filter(Boolean).pop() ?? root;
  // The first Claude tile is stored under the folder alone, and so is the name of the project.
  const own = [slug, storedSessionKey(session), legacySessionKey(session)].find((key) => key !== root && desk.titles[key]);
  const talk = chats.find((c) => c.tile === slug && !c.mirror)?.title.trim();
  const agent = agentName(session.agent) + (session.instance > 0 ? ` #${session.instance + 1}` : "");
  return { label: `${project} · ${(own && desk.titles[own]) || talk || agent}`, slug };
}
