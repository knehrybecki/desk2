import { useId, useInsertionEffect, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { installAvatarForms, type AvatarForm } from "./avatarForms";
import { restOutOfView } from "./restOutOfView";
import {
  clampAudioLevel,
  mapAvatarState,
  resolveAvatarSpec,
  type AvatarShape,
  type AvatarState,
} from "./avatarSpec";

export type AgentAvatarSize = "xs" | "sm" | "md" | "lg" | "xl" | number;

export interface AgentAvatarProps {
  id: string;
  size?: AgentAvatarSize;
  state?: AvatarState | string | null;
  status?: string | null;
  busy?: boolean | null;
  working?: boolean | null;
  live?: boolean | null;
  error?: boolean | string | null;
  waitingForApproval?: boolean | null;
  speaking?: boolean | null;
  /** Optional normalised TTS output amplitude in 0..1. */
  audioLevel?: number | null;
  round?: boolean;
  label?: string;
  className?: string;
  style?: CSSProperties;
}

const installed = new WeakSet<HTMLElement>();
function ensureForms() {
  const root = document.documentElement;
  if (installed.has(root)) return;
  installAvatarForms(root);
  installed.add(root);
}

const line = (width: number, children: ReactNode) => (
  <g stroke="currentColor" strokeWidth={width} strokeLinecap="round" strokeLinejoin="round">{children}</g>
);
const monogram = (letters: string) => (
  <text
    x="12"
    y="12.5"
    textAnchor="middle"
    dominantBaseline="central"
    fill="currentColor"
    fontSize="13.5"
    fontWeight="700"
    fontFamily="var(--font-sans)"
    letterSpacing="-0.03em"
  >
    {letters}
  </text>
);
const TURNS = [0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330];

interface BrandLook {
  form: AvatarForm;
  color: string;
  /** Row/tab/card light in OKLCH: [hue, strength] matching docs/mockups/wlasny-ui/twarze-firm/logos.mjs. */
  light?: readonly [hue: number, strength: number];
  mark: ReactNode;
}

/** A maker's agent (Variant A "Stworek w kolorze marki"): our body and mark in the maker's own colour. */
const BRANDS = {
  auto: { form: "star", color: "#A78BFA", mark: (
    <path fill="currentColor" d="M12 2.5C12.5 7.4 16.6 11.5 21.5 12 16.6 12.5 12.5 16.6 12 21.5 11.5 16.6 7.4 12.5 2.5 12 7.4 11.5 11.5 7.4 12 2.5Z" />
  ) },
  claude: { form: "sun", color: "#D97757", light: [39, 0.8], mark: line(2.2, TURNS.map((turn) => (
    <path key={turn} d={`M12 12V${turn % 60 ? 4.4 : 2.4}`} transform={`rotate(${turn} 12 12)`} />
  ))) },
  codex: { form: "bloom", color: "#60636C", light: [260, 0.05], mark: line(1.55, [0, 60, 120, 180, 240, 300].map((turn) => (
    <rect key={turn} x="8.6" y="2.6" width="6.8" height="12.4" rx="3.4" transform={`rotate(${turn} 12 12)`} />
  ))) },
  gemini: { form: "clover", color: "#3186FF", light: [258, 1], mark: (
    <path fill="currentColor" d="M12 1.5C12.6 7 17 11.4 22.5 12 17 12.6 12.6 17 12 22.5 11.4 17 7 12.6 1.5 12 7 11.4 11.4 7 12 1.5Z" />
  ) },
  antigravity: { form: "tri", color: "#4F7DF0", light: [258, 0.75], mark: (
    <path fill="currentColor" d="M5.5 19.5C8 14.5 10 5 12 5C14 5 16 14.5 18.5 19.5C16.2 16.8 14.2 15.2 12 15.2C9.8 15.2 7.8 16.8 5.5 19.5Z" />
  ) },
  grok: { form: "round", color: "#5B5E68", light: [260, 0.05], mark: line(2.1, <path d="M17.5 6.2A8 8 0 1 0 19.6 15M5 19 19.5 4.5" />) },
  opencode: { form: "square", color: "#666972", light: [260, 0.05], mark: (
    <>{line(2, <rect x="4" y="4" width="16" height="16" rx="2.5" />)}<rect x="9" y="9" width="6" height="6" rx="0.8" fill="currentColor" /></>
  ) },
  cursor: { form: "hex", color: "#646158", light: [90, 0.05], mark: line(1.7, <path d="M12 2.5 20.5 7.4v9.2L12 21.5 3.5 16.6V7.4ZM12 12.2v9.3M12 12.2l8.5-4.8M12 12.2 3.5 7.4" />) },
  aider: { form: "drop", color: "#666972", light: [260, 0.05], mark: line(2.2, <path d="M5 18 12 5l7 13M8 13h8" />) },
  mistral: { form: "square", color: "#FA500F", light: [38, 1], mark: (
    <path fill="currentColor" d="M2 3h4v4H2zM18 3h4v4h-4zM2 7h8v3.5H2zM14 7h8v3.5h-8zM2 10.5h20V14H2zM2 14h4v3.5H2zM10 14h4v3.5h-4zM18 14h4v3.5h-4zM2 17.5h4V21H2zM18 17.5h4V21h-4z" />
  ) },
  amp: { form: "pebble", color: "#567B42", light: [130, 0.4], mark: monogram("Am") },
  shell: { form: "pill", color: "#9AA0AB", light: [260, 0.05], mark: line(2.2, <path d="m5 7 5 5-5 5M13 17h6" />) },
} satisfies Record<string, BrandLook>;

/** Neutral catalog agents (from agent_catalog.rs) that wear a two-letter monogram on a neutral Stworek, never bot eyes. */
const CATALOG_MONOGRAMS: Record<string, string> = {
  devin: "De",
  cline: "Cl",
  copilot: "Co",
  droid: "Dr",
  goose: "Go",
  kimi: "Ki",
  kiro: "Kr",
  qwen: "Qw",
  crush: "Cr",
  continue: "Cn",
  aug: "Au",
  codebuff: "Cb",
  freebuff: "Fb",
  pi: "Pi",
  omp: "Om",
  hermes: "He",
  trae: "Tr",
  qoder: "Qo",
  kilo: "Kl",
  codebuddy: "Cd",
  openclaude: "Oc",
  autohand: "Ah",
  ante: "An",
  mimo: "Mi",
  minimax: "Mm",
  "command-code": "Cc",
  rovo: "Ro",
  openclaw: "Ow",
  muse: "Mu",
  zcode: "Zc",
  "prime-agent": "Pr",
  dsh: "Ds",
  reasonix: "Rx",
  jcode: "Jc",
};

const CATALOG_BRANDS: Record<string, BrandLook> = Object.fromEntries(
  Object.entries(CATALOG_MONOGRAMS).map(([id, letters]) => [
    id,
    { form: "square" as AvatarForm, color: "#666972", light: [260, 0.05] as const, mark: monogram(letters) },
  ]),
);

const ALL_BRANDS: Record<string, BrandLook> = { ...CATALOG_BRANDS, ...BRANDS };

type BrandAgent = keyof typeof BRANDS | keyof typeof CATALOG_MONOGRAMS;

const BRAND_AGENT_MAP: Record<string, BrandAgent> = {
  auto: "auto",
  claude: "claude",
  lider: "claude",
  lead: "claude",
  anthropic: "claude",
  "claude-code": "claude",
  codex: "codex",
  worker: "codex",
  openai: "codex",
  chatgpt: "codex",
  dot: "codex",
  gemini: "gemini",
  antigravity: "antigravity",
  agy: "antigravity",
  grok: "grok",
  krytyk: "grok",
  critic: "grok",
  xai: "grok",
  opencode: "opencode",
  opencode2: "opencode",
  cursor: "cursor",
  "cursor-agent": "cursor",
  aider: "aider",
  mistral: "mistral",
  "mistral-vibe": "mistral",
  vibe: "mistral",
  amp: "amp",
  shell: "shell",
  terminal: "shell",
  devin: "devin",
  cline: "cline",
  copilot: "copilot",
  droid: "droid",
  goose: "goose",
  kimi: "kimi",
  "kimi-code": "kimi",
  kiro: "kiro",
  "kiro-cli": "kiro",
  qwen: "qwen",
  "qwen-code": "qwen",
  crush: "crush",
  continue: "continue",
  cn: "continue",
  aug: "aug",
  auggie: "aug",
  codebuff: "codebuff",
  freebuff: "freebuff",
  pi: "pi",
  omp: "omp",
  hermes: "hermes",
  trae: "trae",
  traecli: "trae",
  qoder: "qoder",
  qodercli: "qoder",
  "qoder-cn": "qoder",
  qoderclicn: "qoder",
  qodercn: "qoder",
  kilo: "kilo",
  codebuddy: "codebuddy",
  cbc: "codebuddy",
  openclaude: "openclaude",
  autohand: "autohand",
  ante: "ante",
  mimo: "mimo",
  "mimo-code": "mimo",
  minimax: "minimax",
  "minimax-code": "minimax",
  mcode: "minimax",
  "command-code": "command-code",
  rovo: "rovo",
  acli: "rovo",
  openclaw: "openclaw",
  muse: "muse",
  zcode: "zcode",
  "prime-agent": "prime-agent",
  dsh: "dsh",
  "dsh-tui": "dsh",
  dst: "dsh",
  reasonix: "reasonix",
  jcode: "jcode",
};

function resolveBrandAgent(id: string): BrandAgent | null {
  const clean = id.trim().toLowerCase().replace(/^av--/, "");
  return Object.prototype.hasOwnProperty.call(BRAND_AGENT_MAP, clean)
    ? BRAND_AGENT_MAP[clean]
    : null;
}

const FORM_OF: Record<AvatarShape, AvatarForm> = {
  clover: "clover", drop: "drop", cloud: "cloud", pebble: "pebble", star: "star",
  bloom: "bloom", squircle: "square", pill: "pill", shield: "round", sprout: "sprout",
};
/** Where the middle of the face is, when not in the middle of the field. */
const EYES_AT: Partial<Record<AvatarForm, number>> = { drop: 56, sprout: 56, bloom: 49, pebble: 48, square: 47, pill: 49 };

/** Red to yellow. Between them and their neighbours lies a muddy green, so their lights go only towards red. */
function isWarm(hex: string): boolean {
  const n = Number.parseInt(hex.slice(1).replace(/^(.)(.)(.)$/, "$1$1$2$2$3$3"), 16);
  const [r, g, b] = [n >> 16, (n >> 8) & 255, n & 255];
  return r > b && g > b && r >= g;
}

/** OKLCH hue in degrees [0, 360) for a #rgb / #rrggbb colour. */
function oklchHue(hex: string): number {
  const n = Number.parseInt(hex.slice(1).replace(/^(.)(.)(.)$/, "$1$1$2$2$3$3"), 16);
  const lin = (c: number) => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const r = lin(n >> 16);
  const g = lin((n >> 8) & 255);
  const b = lin(n & 255);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const okb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return ((Math.atan2(okb, a) * 180) / Math.PI + 360) % 360;
}

const toneCache = new Map<string, CSSProperties>();

/**
 * Agent/bot base colour and secondary light shift (`--av-base`, `--av-k2`) for session rows,
 * top tabs, conversations and bots. Company agents use their brand hue and chroma strength
 * (so Claude stays coral and ChatGPT/Grok/Cursor/OpenCode stay silver); warm hues (20..110)
 * turn towards pink (-50) so they never read as amber.
 */
export function avatarToneStyle(id: string): CSSProperties {
  const key = id || "";
  const hit = toneCache.get(key);
  if (hit) return hit;
  const brand = resolveBrandAgent(key);
  const look = brand ? ALL_BRANDS[brand] : null;
  let base: string;
  let hue: number;
  if (look?.light) {
    const [h, strength] = look.light;
    // sessions.css / rozmowa.css / bots.css multiply chroma by 1.8 up to 0.17, so scale inversely to hit 0.17 * strength.
    const chroma = ((0.17 * strength) / 1.8).toFixed(4);
    base = `oklch(0.66 ${chroma} ${h})`;
    hue = h;
  } else {
    base = look ? look.color : resolveAvatarSpec(key).baseColor;
    hue = oklchHue(base);
  }
  const shift = hue > 20 && hue < 110 ? -50 : 55;
  const style = Object.freeze({ "--av-base": base, "--av-k2": shift } as CSSProperties);
  toneCache.set(key, style);
  return style;
}

const SIGNS: Partial<Record<AvatarState, string>> = {
  "waiting-for-approval": "M12 5v8M12 19v.01",
  done: "m5 12.5 4.5 4.5L19 7.5",
  error: "M7 7l10 10M17 7 7 17",
  background: "M5 12v.01M12 12v.01M19 12v.01",
  asleep: "M8 7h8l-8 10h8",
};
/** States in which the agent does something: the lights under the surface move. */
const LIVE = new Set<AvatarState>(["thinking", "working", "speaking", "listening"]);
const SIZES = { xs: 20, sm: 24, md: 40, lg: 56, xl: 88 };

const hiddenListeners = new Set<() => void>();
let visibilityAttached = false;

function handleVisibilityChange(): void {
  for (const notify of hiddenListeners) notify();
}

function subscribePageHidden(listener: () => void): () => void {
  if (typeof document === "undefined") return () => {};
  hiddenListeners.add(listener);
  if (!visibilityAttached) {
    visibilityAttached = true;
    document.addEventListener("visibilitychange", handleVisibilityChange);
  }
  return () => {
    hiddenListeners.delete(listener);
    if (hiddenListeners.size === 0 && visibilityAttached) {
      visibilityAttached = false;
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    }
  };
}

function getPageHiddenSnapshot(): boolean {
  return typeof document !== "undefined" ? document.hidden : false;
}

function getPageHiddenServerSnapshot(): boolean {
  return false;
}

/** How far into its round a face begins, 0 to 1.4 s: faces side by side do not move in step. */
function lagOf(uid: string): number {
  let sum = 0;
  for (let i = 0; i < uid.length; i++) sum = (sum * 31 + uid.charCodeAt(i)) % 997;
  return (sum % 8) / 5;
}

/**
 * The face of an agent or of a bot, everywhere in Desk (docs/UI.md, "Awatary"):
 * - an agent of a maker (`claude`, `codex`, `gemini`, …) has the mark of the maker on its body and no eyes,
 * - a bot has eyes.
 * The outline and the sign in the corner say the state, so whoever shows a face of somebody who may work gives its state.
 */
export function AgentAvatar({
  id,
  size = "sm",
  state,
  status,
  busy,
  working,
  live,
  error,
  waitingForApproval,
  speaking,
  audioLevel,
  round,
  label,
  className,
  style,
}: AgentAvatarProps) {
  useInsertionEffect(ensureForms, []);
  const pageHidden = useSyncExternalStore(
    subscribePageHidden,
    getPageHiddenSnapshot,
    getPageHiddenServerSnapshot,
  );
  const uid = useId();
  const spec = resolveAvatarSpec(id);
  const brand = resolveBrandAgent(id);
  const now = mapAvatarState({
    state,
    error,
    speaking,
    waitingForApproval,
    status,
    busy,
    working,
    live,
  });
  // A face that has just stopped blinks or smiles once; one that a list shows for the first time does not.
  const [first, setFirst] = useState({ id, state: now, changed: false });
  if (first.id !== id) setFirst({ id, state: now, changed: false });
  else if (!first.changed && first.state !== now) setFirst({ ...first, changed: true });
  const hasLevel = !pageHidden && typeof audioLevel === "number" && Number.isFinite(audioLevel);
  const px = typeof size === "string" ? SIZES[size] : Number.isFinite(size) && size > 0 ? size : undefined;
  const small = px !== undefined && px <= 28;
  const moves = LIVE.has(now);
  const voice = now === "speaking" || now === "listening";
  const look = brand ? ALL_BRANDS[brand] : null;
  const color = look ? look.color : spec.baseColor;
  const form = round ? "round" : look ? look.form : FORM_OF[spec.shape];
  // Smaller than a letter there is no room for a sign; the outline says the same.
  const sign = px !== undefined && px < 14 ? undefined : SIGNS[now];

  const vars = {
    "--av-base": color,
    ...(isWarm(color) ? { "--av-turn": -44, "--av-back": -22 } : {}),
    "--av-form": `var(--form-${form})`,
    ...(!brand && EYES_AT[form] ? { "--av-eyes": `${EYES_AT[form]}px` } : {}),
    "--av-level": (hasLevel ? clampAudioLevel(audioLevel) : 0).toFixed(3),
    "--av-lag": `-${lagOf(uid)}s`,
    ...(typeof size === "number" && px ? { "--av": `${px}px` } : {}),
    ...style,
  } as CSSProperties;

  return (
    <span
      ref={restOutOfView}
      className={["av desk-av", brand ? "desk-av--brand" : "desk-av--bot", typeof size === "string" && `desk-av--${size}`, className].filter(Boolean).join(" ")}
      style={vars}
      data-av-id={spec.id}
      data-av-brand={brand ?? undefined}
      data-has-eyes={brand ? undefined : "true"}
      data-small={small || undefined}
      data-state={now}
      data-changed={first.changed || undefined}
      data-has-level={hasLevel ? "true" : "false"}
      data-paused={pageHidden ? "true" : "false"}
      data-live={moves ? "true" : "false"}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      {px !== undefined && px > 64 && <span className="desk-av__fall" />}
      <span className="desk-av__box">
        <span className="desk-av__body">
          <span className="desk-av__turn">
            {(!small || voice) && <span className="desk-av__rim" />}
            <span className="desk-av__skin">
              {!small && <><span className="desk-av__light" /><span className="desk-av__light" /><span className="desk-av__light" /><span className="desk-av__grain" /></>}
            </span>
          </span>
          <span className="desk-av__face">
            {look ? (
              <svg className="desk-av__brand" viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">{look.mark}</svg>
            ) : (
              <span className="desk-av__eyes">
                <span className="desk-av__eye" />
                <span className="desk-av__eye" />
                <svg className="desk-av__lids" viewBox="0 0 40 16" fill="none" stroke="currentColor" strokeWidth="6" strokeLinecap="round" aria-hidden="true" focusable="false"><path d="M3 12Q8 1 13 12M27 12Q32 1 37 12" /></svg>
              </span>
            )}
          </span>
        </span>
      </span>
      {sign && (
        <span className="desk-av__badge">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false"><path d={sign} /></svg>
        </span>
      )}
    </span>
  );
}
