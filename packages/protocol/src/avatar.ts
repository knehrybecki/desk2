/**
 * Shared avatar types, visual specifications, and state mapping for Desk.
 * Pure TypeScript with zero runtime dependencies so both desktop and mobile
 * share silhouette families, palettes, and state rules.
 */

export const AVATAR_STATES = [
  "idle",
  "thinking",
  "working",
  "background",
  "listening",
  "speaking",
  "waiting-for-approval",
  "done",
  "error",
  "asleep",
] as const;

export type AvatarState = (typeof AVATAR_STATES)[number];

export const AVATAR_SHAPES = [
  "clover",
  "drop",
  "cloud",
  "pebble",
  "star",
  "bloom",
  "squircle",
  "pill",
  "shield",
  "sprout",
] as const;

export type AvatarShape = (typeof AVATAR_SHAPES)[number];

/**
 * Original matte silhouettes reserved exclusively for Desk bots, on the desktop and on the phone (viewBox 0 0 100 100).
 * Coordinates leave safe breathing room so animated scaling and rings stay unclipped.
 */
export const AVATAR_PATHS: Record<AvatarShape, string> = {
  clover:
    "M50 14C61 14 68 23 70 31C78 33 86 40 86 50C86 61 78 68 70 70C68 79 60 86 50 86C39 86 32 79 30 70C21 68 14 60 14 50C14 39 22 32 30 30C32 21 39 14 50 14Z",
  drop:
    "M50 13C57 13 69 31 76 45C81 55 83 62 81 70C77 82 65 87 50 87C35 87 23 82 19 70C17 62 19 55 24 45C31 31 43 13 50 13Z",
  cloud:
    "M32 28C39 21 51 19 60 25C68 23 79 29 81 40C87 46 88 58 82 67C77 75 68 78 58 78H36C24 78 14 70 14 57C14 48 19 41 26 39C27 35 29 31 32 28Z",
  pebble:
    "M47 16C64 14 82 27 85 45C88 64 76 82 56 85C37 88 18 76 15 58C12 40 27 18 47 16Z",
  star:
    "M50 12C57 12 61 28 67 34C73 40 88 43 88 50C88 57 73 61 67 67C61 73 57 88 50 88C43 88 39 73 33 67C27 61 12 57 12 50C12 43 27 40 33 34C39 28 43 12 50 12Z",
  bloom:
    "M50 15C58 15 63 22 65 27C71 25 80 28 83 36C86 43 83 50 79 54C82 60 83 69 76 75C70 81 62 80 57 77C54 83 47 86 39 84C31 82 26 76 26 69C19 67 14 60 15 52C16 44 21 39 26 37C24 31 27 23 35 20C40 18 46 15 50 15Z",
  squircle:
    "M50 16C74 16 84 26 84 50C84 74 74 84 50 84C26 84 16 74 16 50C16 26 26 16 50 16Z",
  pill:
    "M34 22H66C78 22 87 34 87 50C87 66 78 78 66 78H34C22 78 13 66 13 50C13 34 22 22 34 22Z",
  shield:
    "M50 14C63 14 78 20 82 28C86 36 86 52 79 65C72 78 61 86 50 87C39 86 28 78 21 65C14 52 14 36 18 28C22 20 37 14 50 14Z",
  sprout:
    "M36 18C42 18 47 23 48 29C51 28 55 28 59 29C61 23 66 18 72 18C77 18 81 24 78 32C77 35 76 37 74 39C81 45 84 53 82 63C79 77 67 85 50 85C33 85 21 77 18 63C16 53 19 45 26 39C24 37 23 35 22 32C19 24 23 18 28 18C31 18 34 18 36 18Z",
};

export interface AvatarEyeLayout {
  /** Left eye horizontal centre (0..100%). */
  e1x: number;
  /** Right eye horizontal centre (0..100%). */
  e2x: number;
  /** Vertical centre of both eyes (0..100%). */
  ey: number;
  /** Eye width (0..100%). */
  ew: number;
  /** Eye height (0..100%). */
  eh: number;
}

export interface AvatarVisualSpec {
  id: string;
  shape: AvatarShape;
  /** Optional CSS custom property name used as the primary tint on desktop. */
  colorVar?: string;
  /** Matte body base colour. */
  baseColor: string;
  /** Warm upper sheen colour for the shimmering surface flow. */
  highlightColor: string;
  /** Soft lower shade colour for matte depth. */
  shadowColor: string;
  /** Calm tinted tile background used on mobile and fallbacks. */
  bgColor: string;
  /** High-contrast eye colour. */
  eyeColor: string;
  eyeLayout: AvatarEyeLayout;
  blinkDelayMs: number;
  wanderDelayMs: number;
  shimmerDurationMs: number;
  breatheDurationMs: number;
  isRound?: boolean;
}

export interface AvatarStateInput {
  /** Explicit target state; takes precedence when provided. */
  state?: AvatarState | string | null;
  /** Error flag or non-empty error message. */
  error?: boolean | string | null;
  /** True while the agent or voice engine is actively speaking. */
  speaking?: boolean | null;
  /** True when waiting for user approval or answering an incoming call. */
  waitingForApproval?: boolean | null;
  /** Alias for waitingForApproval used by permission cards. */
  pendingApproval?: boolean | null;
  /** Free-form status string from sessions, workflows, bots, or calls. */
  status?: string | null;
  /** Generic active/running indicators. */
  busy?: boolean | null;
  working?: boolean | null;
  live?: boolean | null;
}

const DEFAULT_EYE_LAYOUT: AvatarEyeLayout = {
  e1x: 39,
  e2x: 61,
  ey: 47,
  ew: 8.5,
  eh: 12.5,
};

const DARK_EYE = "#1E1B18";

const VALID_STATE_SET = new Set<string>(AVATAR_STATES);

const STATUS_TO_STATE: Record<string, AvatarState> = {
  // Error / stopped states
  error: "error",
  failed: "error",
  fail: "error",
  exited: "error",
  crashed: "error",
  stopped: "error",
  rejected: "error",
  denied: "error",
  timeout: "error",
  offline: "error",

  // Speaking states
  speaking: "speaking",
  talking: "speaking",
  voice: "speaking",

  // Waiting-for-approval / ringing states
  waiting: "waiting-for-approval",
  "waiting-for-approval": "waiting-for-approval",
  wait: "waiting-for-approval",
  approval: "waiting-for-approval",
  pending: "waiting-for-approval",
  ringing: "waiting-for-approval",
  consent: "waiting-for-approval",

  // Thinking: nothing to show yet
  thinking: "thinking",
  starting: "thinking",
  connecting: "thinking",

  // Working states
  working: "working",
  running: "working",
  busy: "working",
  streaming: "working",
  looking: "working",
  acting: "working",
  active: "working",
  live: "working",
  background: "background",

  listening: "listening",

  // The work has ended well
  completed: "done",
  done: "done",
  finished: "done",
  ok: "done",

  // Wakes by itself later
  asleep: "asleep",
  wakes: "asleep",

  // Idle states
  idle: "idle",
  paused: "idle",
  ready: "idle",
  skipped: "idle",
  queued: "idle",
  ended: "idle",
  declined: "idle",
};

/**
 * Normalises heterogeneous desktop and mobile flags/statuses into one of the
 * canonical avatar states.
 *
 * Precedence:
 * 1. Explicit valid `state`
 * 2. `error` (boolean true or non-empty string)
 * 3. `speaking`
 * 4. `waitingForApproval` / `pendingApproval`
 * 5. Mapped `status` string
 * 6. `busy` / `working` / `live`
 * 7. `"idle"`
 */
export function mapAvatarState(input: AvatarStateInput | null | undefined): AvatarState {
  if (!input) return "idle";

  if (typeof input.state === "string") {
    const explicit = input.state.trim().toLowerCase();
    if (VALID_STATE_SET.has(explicit)) return explicit as AvatarState;
  }

  if (input.error === true || (typeof input.error === "string" && input.error.trim().length > 0)) {
    return "error";
  }

  if (input.speaking === true) {
    return "speaking";
  }

  if (input.waitingForApproval === true || input.pendingApproval === true) {
    return "waiting-for-approval";
  }

  if (typeof input.status === "string") {
    const key = input.status.trim().toLowerCase();
    if (Object.prototype.hasOwnProperty.call(STATUS_TO_STATE, key)) {
      return STATUS_TO_STATE[key];
    }
  }

  if (input.busy === true || input.working === true || input.live === true) {
    return "working";
  }

  return "idle";
}

/** Clamps an optional audio level into `[0, 1]`, returning `0` for invalid values. */
export function clampAudioLevel(level: number | null | undefined): number {
  if (typeof level !== "number" || !Number.isFinite(level)) return 0;
  if (level <= 0) return 0;
  if (level >= 1) return 1;
  return level;
}

/**
 * Computes a gentle speaking scale factor (`1..1.16`) driven by a normalised
 * audio level (`0..1`). Non-speaking states always return `1`.
 */
export function computeSpeakingScale(
  level: number | null | undefined,
  state: AvatarState,
): number {
  if (state !== "speaking") return 1;
  const clamped = clampAudioLevel(level);
  return Number((1 + clamped * 0.16).toFixed(4));
}

function makeSpec(
  id: string,
  shape: AvatarShape,
  baseColor: string,
  highlightColor: string,
  shadowColor: string,
  bgColor: string,
  opts: Partial<Omit<AvatarVisualSpec, "id" | "shape" | "baseColor" | "highlightColor" | "shadowColor" | "bgColor">> = {},
): AvatarVisualSpec {
  return {
    id,
    shape,
    baseColor,
    highlightColor,
    shadowColor,
    bgColor,
    eyeColor: opts.eyeColor ?? DARK_EYE,
    eyeLayout: opts.eyeLayout ?? DEFAULT_EYE_LAYOUT,
    blinkDelayMs: opts.blinkDelayMs ?? 900,
    wanderDelayMs: opts.wanderDelayMs ?? 1200,
    shimmerDurationMs: opts.shimmerDurationMs ?? 7600,
    breatheDurationMs: opts.breatheDurationMs ?? 5200,
    colorVar: opts.colorVar,
    isRound: opts.isRound,
  };
}

const CORE_SPECS: Record<string, AvatarVisualSpec> = {
  claude: makeSpec("claude", "clover", "#D97757", "#F2AE93", "#9F4B2F", "#2D211C", {
    colorVar: "--agent-claude",
    eyeLayout: { e1x: 40, e2x: 60, ey: 47, ew: 8.5, eh: 12.5 },
    blinkDelayMs: 600,
    wanderDelayMs: 0,
    shimmerDurationMs: 7400,
    breatheDurationMs: 5200,
  }),
  codex: makeSpec("codex", "squircle", "#60636C", "#8C909B", "#3E4047", "#222328", {
    colorVar: "--agent-codex",
    eyeColor: "#F4F5F7",
    eyeLayout: { e1x: 38, e2x: 62, ey: 46, ew: 8.5, eh: 12 },
    blinkDelayMs: 1700,
    wanderDelayMs: 1400,
    shimmerDurationMs: 8000,
    breatheDurationMs: 5600,
  }),
  gemini: makeSpec("gemini", "star", "#3186FF", "#8CB9FF", "#1B55B5", "#182436", {
    colorVar: "--agent-gemini",
    eyeLayout: { e1x: 40.5, e2x: 59.5, ey: 48, ew: 8, eh: 12 },
    blinkDelayMs: 2500,
    wanderDelayMs: 2600,
    shimmerDurationMs: 7000,
    breatheDurationMs: 4900,
  }),
  antigravity: makeSpec("antigravity", "star", "#4F7DF0", "#98B5FA", "#2B4EA8", "#1B2235", {
    colorVar: "--agent-antigravity",
    eyeLayout: { e1x: 40.5, e2x: 59.5, ey: 48, ew: 8, eh: 12 },
    blinkDelayMs: 2300,
    wanderDelayMs: 2400,
    shimmerDurationMs: 7200,
    breatheDurationMs: 5000,
  }),
  mistral: makeSpec("mistral", "squircle", "#FA500F", "#FF9D73", "#B03204", "#2F1D16", {
    colorVar: "--agent-mistral",
    eyeLayout: { e1x: 39, e2x: 61, ey: 47, ew: 8.5, eh: 12 },
    blinkDelayMs: 1900,
    wanderDelayMs: 1600,
    shimmerDurationMs: 7600,
    breatheDurationMs: 5200,
  }),
  amp: makeSpec("amp", "pebble", "#567B42", "#92B37E", "#345026", "#1E261B", {
    colorVar: "--agent-amp",
    eyeLayout: { e1x: 39.5, e2x: 60.5, ey: 48, ew: 8.5, eh: 12 },
    blinkDelayMs: 2200,
    wanderDelayMs: 1900,
    shimmerDurationMs: 7800,
    breatheDurationMs: 5300,
  }),
  grok: makeSpec("grok", "shield", "#5B5E68", "#888B96", "#3A3C43", "#202126", {
    colorVar: "--agent-grok",
    eyeColor: "#F4F5F7",
    eyeLayout: { e1x: 39, e2x: 61, ey: 45, ew: 8.5, eh: 12 },
    blinkDelayMs: 3400,
    wanderDelayMs: 3100,
    shimmerDurationMs: 8200,
    breatheDurationMs: 5400,
  }),
  cursor: makeSpec("cursor", "squircle", "#646158", "#918E83", "#413F39", "#24231F", {
    colorVar: "--agent-cursor",
    eyeColor: "#F4F5F7",
    eyeLayout: { e1x: 39, e2x: 61, ey: 47, ew: 8.5, eh: 12 },
    blinkDelayMs: 2700,
    wanderDelayMs: 2200,
    shimmerDurationMs: 8100,
    breatheDurationMs: 5400,
  }),
  aider: makeSpec("aider", "sprout", "#666972", "#9396A1", "#43454C", "#232429", {
    colorVar: "--agent-codex",
    eyeColor: "#F4F5F7",
    eyeLayout: { e1x: 39.5, e2x: 60.5, ey: 50, ew: 8.5, eh: 12 },
    blinkDelayMs: 1200,
    wanderDelayMs: 900,
    shimmerDurationMs: 7800,
    breatheDurationMs: 5300,
  }),
  opencode: makeSpec("opencode", "bloom", "#666972", "#9396A1", "#43454C", "#232429", {
    colorVar: "--agent-codex",
    eyeColor: "#F4F5F7",
    eyeLayout: { e1x: 40, e2x: 60, ey: 48, ew: 8.5, eh: 12 },
    blinkDelayMs: 2100,
    wanderDelayMs: 2000,
    shimmerDurationMs: 7500,
    breatheDurationMs: 5100,
  }),
  shell: makeSpec("shell", "pill", "#949AA6", "#CDD2DA", "#5D636E", "#212328", {
    colorVar: "--fg-muted",
    eyeLayout: { e1x: 37, e2x: 63, ey: 48, ew: 8, eh: 11.5 },
    blinkDelayMs: 2900,
    wanderDelayMs: 1700,
    shimmerDurationMs: 8800,
    breatheDurationMs: 6000,
  }),
  adam: makeSpec("adam", "pebble", "#B8C0CE", "#E4E8EF", "#768092", "#22252C", {
    colorVar: "--accent",
    eyeLayout: { e1x: 40, e2x: 60, ey: 47, ew: 8.5, eh: 12 },
    blinkDelayMs: 1500,
    wanderDelayMs: 600,
    shimmerDurationMs: 8400,
    breatheDurationMs: 5800,
    isRound: true,
  }),

  // Calm bot palette
  "bot-blob-orange": makeSpec("bot-blob-orange", "drop", "#E3794A", "#F5B596", "#A64920", "#FAF0E7", {
    eyeLayout: { e1x: 39.5, e2x: 60.5, ey: 52, ew: 8.5, eh: 12.5 },
    blinkDelayMs: 700,
    wanderDelayMs: 500,
  }),
  "bot-blob-blue": makeSpec("bot-blob-blue", "cloud", "#5A8BB3", "#9DC2E0", "#355C7C", "#EDF0F5", {
    eyeLayout: { e1x: 39, e2x: 61, ey: 49, ew: 8.5, eh: 12.5 },
    blinkDelayMs: 1800,
    wanderDelayMs: 1800,
  }),
  "bot-blob-green": makeSpec("bot-blob-green", "sprout", "#699B74", "#A8CCB0", "#3E6B48", "#EEF3ED", {
    eyeLayout: { e1x: 39.5, e2x: 60.5, ey: 50, ew: 8.5, eh: 12.5 },
    blinkDelayMs: 2600,
    wanderDelayMs: 2400,
  }),
  "bot-blob-pink": makeSpec("bot-blob-pink", "bloom", "#DC768C", "#F2B6C3", "#9C4256", "#F9EDF1", {
    eyeLayout: { e1x: 40, e2x: 60, ey: 48, ew: 8.5, eh: 12 },
    blinkDelayMs: 500,
    wanderDelayMs: 1000,
  }),
  "bot-blob-violet": makeSpec("bot-blob-violet", "pebble", "#8878A5", "#C2B7D6", "#564772", "#EFECF5", {
    eyeLayout: { e1x: 40, e2x: 60, ey: 47, ew: 8.5, eh: 12.5 },
    blinkDelayMs: 3600,
    wanderDelayMs: 3000,
  }),
  "bot-blob-teal": makeSpec("bot-blob-teal", "squircle", "#4E9C96", "#95CEC9", "#2C6B66", "#EAF4F2", {
    eyeLayout: { e1x: 39, e2x: 61, ey: 46, ew: 8.5, eh: 12 },
    blinkDelayMs: 0,
    wanderDelayMs: 1500,
  }),
  "bot-blob-yellow": makeSpec("bot-blob-yellow", "star", "#D9A93F", "#F1D48A", "#9E741B", "#FAF4E4", {
    eyeLayout: { e1x: 40.5, e2x: 59.5, ey: 48, ew: 8, eh: 12 },
    blinkDelayMs: 2300,
    wanderDelayMs: 2200,
  }),
  "bot-blob-grey": makeSpec("bot-blob-grey", "pill", "#8C8F96", "#C4C7CD", "#585B62", "#F0F1F2", {
    eyeLayout: { e1x: 38, e2x: 62, ey: 48, ew: 8.5, eh: 12 },
    blinkDelayMs: 1100,
    wanderDelayMs: 800,
  }),
};

const ALIAS_MAP: Record<string, string> = {
  lider: "claude",
  lead: "claude",
  anthropic: "claude",
  "claude-code": "claude",
  worker: "codex",
  openai: "codex",
  chatgpt: "codex",
  dot: "codex",
  agy: "antigravity",
  "mistral-vibe": "mistral",
  vibe: "mistral",
  "cursor-agent": "cursor",
  opencode2: "opencode",
  krytyk: "grok",
  critic: "grok",
  xai: "grok",
  cline: "opencode",
  copilot: "opencode",
  devin: "opencode",
  droid: "opencode",
  goose: "opencode",
  kimi: "opencode",
  "kimi-code": "opencode",
  kiro: "opencode",
  "kiro-cli": "opencode",
  "qwen-code": "opencode",
  qwen: "opencode",
  crush: "opencode",
  continue: "opencode",
  cn: "opencode",
  aug: "opencode",
  auggie: "opencode",
  codebuff: "opencode",
  freebuff: "opencode",
  pi: "opencode",
  omp: "opencode",
  hermes: "opencode",
  trae: "opencode",
  traecli: "opencode",
  qoder: "opencode",
  qodercli: "opencode",
  "qoder-cn": "opencode",
  qoderclicn: "opencode",
  qodercn: "opencode",
  kilo: "opencode",
  codebuddy: "opencode",
  cbc: "opencode",
  openclaude: "opencode",
  autohand: "opencode",
  ante: "opencode",
  "mimo-code": "opencode",
  mimo: "opencode",
  "minimax-code": "opencode",
  mcode: "opencode",
  "command-code": "opencode",
  rovo: "opencode",
  acli: "opencode",
  openclaw: "opencode",
  muse: "opencode",
  zcode: "opencode",
  "prime-agent": "opencode",
  dsh: "opencode",
  "dsh-tui": "opencode",
  dst: "opencode",
  reasonix: "opencode",
  jcode: "opencode",
  "bot-crm": "bot-blob-orange",
  "bot-pr": "bot-blob-blue",
  "bot-fix": "bot-blob-green",
  "bot-morning": "bot-blob-pink",
  "bot-sec": "bot-blob-violet",
  "bot-pet-beaver": "bot-blob-orange",
  "bot-pet-bison": "bot-blob-green",
  "bot-pet-squirrel": "bot-blob-yellow",
  "bot-pet-owl": "bot-blob-violet",
  "bot-pet-stork": "bot-blob-teal",
  "bot-pet-cat": "bot-blob-orange",
  "bot-pet-dog": "bot-blob-yellow",
  "bot-pet-fox": "bot-blob-orange",
  "bot-pet-panda": "bot-blob-grey",
  "bot-pet-frog": "bot-blob-green",
  "bot-pet-bear": "bot-blob-blue",
  "bot-pet-bunny": "bot-blob-pink",
  "bot-pet-penguin": "bot-blob-teal",
};

const BOT_FALLBACK_KEYS = [
  "bot-blob-orange",
  "bot-blob-blue",
  "bot-blob-green",
  "bot-blob-pink",
  "bot-blob-violet",
  "bot-blob-teal",
  "bot-blob-yellow",
  "bot-blob-grey",
] as const;

function parseHexRgb(hex: string): [number, number, number] | null {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const raw = m[1].length === 3 ? m[1].split("").map((c) => c + c).join("") : m[1];
  return [
    parseInt(raw.slice(0, 2), 16),
    parseInt(raw.slice(2, 4), 16),
    parseInt(raw.slice(4, 6), 16),
  ];
}

function toHex(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
  return `#${clamp(r)}${clamp(g)}${clamp(b)}`;
}

function mixHex(rgb: [number, number, number], target: [number, number, number], amount: number): string {
  return toHex(
    rgb[0] + (target[0] - rgb[0]) * amount,
    rgb[1] + (target[1] - rgb[1]) * amount,
    rgb[2] + (target[2] - rgb[2]) * amount,
  );
}

function hashId(value: string): number {
  let h = 0;
  for (let i = 0; i < value.length; i++) {
    h = (h * 31 + value.charCodeAt(i)) | 0;
  }
  return Math.abs(h);
}

/**
 * Resolves any Desk agent id, bot id, `av--*` class token, hex colour, or
 * unknown string into a deterministic visual avatar specification.
 */
export function resolveAvatarSpec(rawId: string | null | undefined): AvatarVisualSpec {
  const trimmed = (rawId ?? "").trim();
  const normalized = trimmed.toLowerCase().replace(/^av--/, "");

  if (!normalized) return CORE_SPECS.claude;

  if (Object.prototype.hasOwnProperty.call(CORE_SPECS, normalized)) return CORE_SPECS[normalized];

  if (Object.prototype.hasOwnProperty.call(ALIAS_MAP, normalized)) {
    const target = ALIAS_MAP[normalized];
    const base = CORE_SPECS[target];
    return { ...base, id: normalized };
  }

  const rgb = parseHexRgb(normalized);
  if (rgb) {
    const lum = (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255;
    return makeSpec(
      normalized,
      AVATAR_SHAPES[hashId(normalized) % AVATAR_SHAPES.length],
      toHex(rgb[0], rgb[1], rgb[2]),
      mixHex(rgb, [255, 255, 255], 0.42),
      mixHex(rgb, [20, 18, 16], 0.34),
      mixHex(rgb, [245, 245, 244], 0.86),
      { eyeColor: lum < 0.28 ? "#F4F5F7" : DARK_EYE },
    );
  }

  if (normalized.startsWith("bot-")) {
    const picked = BOT_FALLBACK_KEYS[hashId(normalized) % BOT_FALLBACK_KEYS.length];
    return { ...CORE_SPECS[picked], id: normalized };
  }

  // Soft substring checks for names like "claude-opus", "codex-cli", etc.
  if (normalized.includes("claude")) return { ...CORE_SPECS.claude, id: normalized };
  if (normalized.includes("codex") || normalized.includes("chatgpt")) return { ...CORE_SPECS.codex, id: normalized };
  if (normalized.includes("antigravity")) return { ...CORE_SPECS.antigravity, id: normalized };
  if (normalized.includes("gemini")) return { ...CORE_SPECS.gemini, id: normalized };
  if (normalized.includes("mistral")) return { ...CORE_SPECS.mistral, id: normalized };
  if (normalized.includes("cursor")) return { ...CORE_SPECS.cursor, id: normalized };
  if (normalized.includes("grok")) return { ...CORE_SPECS.grok, id: normalized };
  if (normalized.includes("aider")) return { ...CORE_SPECS.aider, id: normalized };
  if (normalized.includes("opencode")) return { ...CORE_SPECS.opencode, id: normalized };
  if (normalized.includes("shell") || normalized.includes("term") || normalized === "run") {
    return { ...CORE_SPECS.shell, id: normalized };
  }

  const fallback = BOT_FALLBACK_KEYS[hashId(normalized) % BOT_FALLBACK_KEYS.length];
  return { ...CORE_SPECS[fallback], id: normalized };
}
