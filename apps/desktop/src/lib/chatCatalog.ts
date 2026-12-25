import type { ChatAgent, ChatPermission } from "@desk2/protocol";

/** Models, efforts and permission modes of the Rozmowy composer (Rozmowa.dc.html MODELS / EFFORTS / PERMS). */
export interface ChatModelOption { name: string; vendor: string; agent: ChatAgent; author: string; short: string; id: string }

export const CHAT_MODELS: ChatModelOption[] = [
  { name: "Opus 5.6", vendor: "Anthropic", agent: "claude", author: "Claude", short: "Claude", id: "opus" },
  { name: "Sonnet 5.6", vendor: "Anthropic", agent: "claude", author: "Claude", short: "Claude", id: "sonnet" },
  { name: "GPT-6.3-Astra", vendor: "OpenAI", agent: "codex", author: "Codex", short: "Astra", id: "gpt-6.3-astra" },
  { name: "GPT-6.1 Terra", vendor: "OpenAI", agent: "codex", author: "Codex", short: "Terra", id: "gpt-6.1-terra" },
  { name: "GPT-6.2-Sol", vendor: "OpenAI", agent: "codex", author: "Codex", short: "Sol", id: "gpt-6.2-sol" },
  { name: "Gemini", vendor: "Google", agent: "gemini", author: "Gemini", short: "Gemini", id: "" },
  { name: "Lokalny (OpenCode)", vendor: "Lokalny", agent: "opencode", author: "Lokalny", short: "Lokalny", id: "" },
];

export const CHAT_EFFORTS = ["Niski", "Średni", "Wysoki", "Maks"];

/** Effort flag per agent: Claude `--effort`, Codex `model_reasoning_effort`. */
export function effortArg(agent: ChatAgent, effort: number): string {
  const claude = ["low", "medium", "high", "max"];
  const codex = ["low", "medium", "high", "xhigh"];
  return (agent === "claude" ? claude : codex)[Math.max(0, Math.min(3, effort))];
}

export interface ChatPermOption { id: ChatPermission; name: string; note: string }
export const CHAT_PERMS: ChatPermOption[] = [
  { id: "ask", name: "Pytaj o zgodę", note: "Agent pyta przed każdą zmianą pliku i poleceniem." },
  { id: "read", name: "Tylko odczyt", note: "Agent czyta i planuje, niczego nie zmienia." },
  { id: "yolo", name: "YOLO", note: "Domyślnie. Pracuje bez pytania. Pyta tylko przed wysłaniem na obcy adres, płatnością, publikacją i trwałym usunięciem." },
];

/** YOLO of an agent whose steps the safety brake does not see. */
export const NO_BRAKE_NOTE = "Domyślnie. Zmienia pliki i uruchamia polecenia bez pytania. Bez hamulca: nie pyta też przed publikacją, płatnością ani usunięciem.";

export const DEFAULT_CHAT = { modelIdx: 0, effort: 2, perm: "yolo" as ChatPermission };
