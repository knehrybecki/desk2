// Pure helpers for live transcription (zero React/Tauri dependencies).
import type {
  TranscriptionRecord,
  TranscriptionSummaryAgent,
  TranscriptionTask,
  TranscriptionTaskStatus,
} from "@desk2/protocol";

export function formatTimestamp(ms: number): string {
  const safe = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function formatDateShort(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "";
  try {
    return new Date(ms).toLocaleString("pl-PL", {
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return new Date(ms).toISOString().slice(0, 16).replace("T", " ");
  }
}

export function normalizeSearch(text: string): string {
  return text
    .toLowerCase()
    .replace(/ł/g, "l")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const SPEAKER_COLORS = [
  "var(--accent)",
  "var(--emerald)",
  "var(--amber)",
  "var(--accent-2)",
  "var(--rose)",
  "var(--agent-gemini)",
  "var(--agent-amp)",
  "var(--agent-claude)",
] as const;

export function speakerColor(speakerId: string): string {
  if (speakerId === "me") return "var(--accent)";
  let hash = 0;
  for (let i = 0; i < speakerId.length; i++) {
    hash = (hash * 31 + speakerId.charCodeAt(i)) | 0;
  }
  return SPEAKER_COLORS[Math.abs(hash) % SPEAKER_COLORS.length];
}

export function speakerDisplayName(
  speakers: Record<string, string>,
  speakerId: string,
): string {
  const custom = speakers[speakerId]?.trim();
  return custom || (speakerId === "me" ? "Ja" : speakerId);
}

export function isCloudAgent(agent: string): boolean {
  return SUMMARY_AGENTS.some((option) => option.id === agent && option.cloud);
}

export function canRunSummary(agent: string, allowCloud: boolean): boolean {
  return agent === "local" || (allowCloud && isCloudAgent(agent));
}

export function buildTaskSessionPrompt(
  record: Pick<TranscriptionRecord, "title" | "createdMs">,
  task: Pick<TranscriptionTask, "title" | "owner" | "due">,
): string {
  const lines = [
    `Zadanie z transkrypcji „${record.title}” (${formatDateShort(record.createdMs)}):`,
    task.title.trim(),
  ];
  if (task.owner.trim()) lines.push(`Odpowiedzialny: ${task.owner.trim()}`);
  if (task.due.trim()) lines.push(`Termin: ${task.due.trim()}`);
  return lines.join("\n");
}

export function taskStatusLabel(status: TranscriptionTaskStatus): string {
  switch (status) {
    case "open": return "Do decyzji";
    case "session": return "Wysłano do sesji";
    case "workflow": return "W workflow";
    case "task": return "Dodano do planu";
    case "notes": return "W notatkach";
    case "skipped": return "Pominięto";
  }
}

export const RETENTION_OPTIONS: readonly { label: string; value: number | null }[] = [
  { label: "Bez auto-usuwania", value: null },
  { label: "7 dni", value: 7 },
  { label: "30 dni", value: 30 },
  { label: "90 dni", value: 90 },
];

export const SUMMARY_AGENTS: readonly { id: TranscriptionSummaryAgent; label: string; cloud: boolean }[] = [
  { id: "local", label: "Lokalny skrót (offline, bez AI)", cloud: false },
  { id: "claude", label: "Claude (chmura)", cloud: true },
  { id: "codex", label: "Codex (chmura)", cloud: true },
  { id: "antigravity", label: "Antigravity (chmura)", cloud: true },
];
