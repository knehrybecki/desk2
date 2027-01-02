export type ChatSecretState = "active" | "revoked" | "expired" | "missing";

export interface ChatSecretMeta {
  id: string;
  label: string;
  conversationId?: string;
  createdAtMs: number;
  expiresAtMs: number;
  revoked: boolean;
}

export interface ChatSecretStatus {
  id: string;
  state: ChatSecretState;
  expiresAtMs: number | null;
}

export interface DetectedSecret {
  raw: string;
  suggestedName: string;
}

const TOKEN_PATTERNS: Array<{ re: RegExp; name: string }> = [
  { re: /\b(sk-ant-[A-Za-z0-9_-]{16,})\b/, name: "ANTHROPIC_API_KEY" },
  { re: /\b(sk-proj-[A-Za-z0-9_-]{16,})\b/, name: "OPENAI_API_KEY" },
  { re: /\b(sk-(?:live|test)_[A-Za-z0-9]{16,})\b/, name: "STRIPE_API_KEY" },
  { re: /\b(whsec_[A-Za-z0-9]{16,})\b/, name: "STRIPE_WEBHOOK_SECRET" },
  { re: /\b(sk-[A-Za-z0-9_-]{20,})\b/, name: "API_KEY" },
  { re: /\b(gh[pousr]_[A-Za-z0-9]{20,})\b/, name: "GITHUB_TOKEN" },
  { re: /\b(github_pat_[A-Za-z0-9_]{22,})\b/, name: "GITHUB_TOKEN" },
  { re: /\b(AIza[0-9A-Za-z_-]{25,})\b/, name: "GOOGLE_API_KEY" },
  { re: /\b(xox[baprs]-[0-9A-Za-z-]{16,})\b/, name: "SLACK_TOKEN" },
  { re: /\bBearer\s+([A-Za-z0-9._~+/=-]{20,})\b/, name: "BEARER_TOKEN" },
];

const PEM_RE = /(-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]{40,}?-----END [A-Z0-9 ]*PRIVATE KEY-----)/;
const ENV_ASSIGN_RE = /\b([A-Z][A-Z0-9_]{2,}(?:_KEY|_TOKEN|_SECRET|_PASSWORD))\s*=\s*["']?([^\s"'`<>]{10,})["']?/;

/**
 * Lekki, synchroniczny detektor wklejonego klucza lub hasła.
 * Nie blokuje wklejania — służy wyłącznie do pokazania propozycji zapisania prywatnie.
 */
export function detectPastedSecret(text: string): DetectedSecret | null {
  if (!text || text.length < 12) return null;
  const pem = PEM_RE.exec(text);
  if (pem?.[1]) {
    return { raw: pem[1], suggestedName: "PRIVATE_KEY" };
  }
  const env = ENV_ASSIGN_RE.exec(text);
  if (env?.[1] && env?.[2] && !env[2].startsWith("$") && !env[2].startsWith("{") && !env[2].includes("[REDACTED]")) {
    return { raw: env[2], suggestedName: env[1] };
  }
  for (const { re, name } of TOKEN_PATTERNS) {
    const m = re.exec(text);
    if (m?.[1]) {
      return { raw: m[1], suggestedName: name };
    }
  }
  return null;
}

export function formatSecretRemaining(expiresAtMs: number, nowMs = Date.now()): string {
  const diff = expiresAtMs - nowMs;
  if (diff <= 0) return "0m";
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return "<1m";
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hours <= 0) return `${remMins}m`;
  return remMins > 0 ? `${hours}h ${remMins}m` : `${hours}h`;
}
