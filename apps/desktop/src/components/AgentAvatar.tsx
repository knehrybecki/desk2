import { useId, useSyncExternalStore, type CSSProperties } from "react";
import {
  clampAudioLevel,
  mapAvatarState,
  resolveAvatarSpec,
  type AvatarShape,
  type AvatarState,
} from "@desk2/protocol";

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

type BrandAgent =
  | "auto"
  | "claude"
  | "codex"
  | "gemini"
  | "antigravity"
  | "grok"
  | "opencode"
  | "cursor"
  | "aider"
  | "shell";

const BRAND_AGENT_MAP: Record<string, BrandAgent> = {
  auto: "auto",
  claude: "claude",
  lider: "claude",
  anthropic: "claude",
  codex: "codex",
  worker: "codex",
  openai: "codex",
  gemini: "gemini",
  antigravity: "antigravity",
  agy: "antigravity",
  grok: "grok",
  krytyk: "grok",
  xai: "grok",
  opencode: "opencode",
  cursor: "cursor",
  aider: "aider",
  shell: "shell",
  terminal: "shell",
};

function resolveBrandAgent(id: string): BrandAgent | null {
  const clean = id.trim().toLowerCase().replace(/^av--/, "");
  return Object.prototype.hasOwnProperty.call(BRAND_AGENT_MAP, clean)
    ? BRAND_AGENT_MAP[clean]
    : null;
}

function BrandMark({ brand, uid }: { brand: BrandAgent; uid: string }) {
  switch (brand) {
    case "auto":
      return (
        <svg className="desk-av__brand" viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">
          <defs>
            <linearGradient id={`dav-auto-${uid}`} x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#60A5FA" />
              <stop offset="55%" stopColor="#A78BFA" />
              <stop offset="100%" stopColor="#F472B6" />
            </linearGradient>
          </defs>
          <path
            d="M12 2.5C12.5 7.4 16.6 11.5 21.5 12 16.6 12.5 12.5 16.6 12 21.5 11.5 16.6 7.4 12.5 2.5 12 7.4 11.5 11.5 7.4 12 2.5Z"
            fill={`url(#dav-auto-${uid})`}
          />
          <circle cx="19" cy="5" r="1.4" fill="#A78BFA" />
        </svg>
      );
    case "claude":
      return (
        <svg className="desk-av__brand" viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">
          <g stroke="#D97757" strokeWidth="2.2" strokeLinecap="round">
            <line x1="12" y1="12" x2="12" y2="2.4" transform="rotate(0 12 12)" />
            <line x1="12" y1="12" x2="12" y2="4.4" transform="rotate(30 12 12)" />
            <line x1="12" y1="12" x2="12" y2="2.4" transform="rotate(60 12 12)" />
            <line x1="12" y1="12" x2="12" y2="4.4" transform="rotate(90 12 12)" />
            <line x1="12" y1="12" x2="12" y2="2.4" transform="rotate(120 12 12)" />
            <line x1="12" y1="12" x2="12" y2="4.4" transform="rotate(150 12 12)" />
            <line x1="12" y1="12" x2="12" y2="2.4" transform="rotate(180 12 12)" />
            <line x1="12" y1="12" x2="12" y2="4.4" transform="rotate(210 12 12)" />
            <line x1="12" y1="12" x2="12" y2="2.4" transform="rotate(240 12 12)" />
            <line x1="12" y1="12" x2="12" y2="4.4" transform="rotate(270 12 12)" />
            <line x1="12" y1="12" x2="12" y2="2.4" transform="rotate(300 12 12)" />
            <line x1="12" y1="12" x2="12" y2="4.4" transform="rotate(330 12 12)" />
          </g>
        </svg>
      );
    case "codex":
      return (
        <svg className="desk-av__brand" viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">
          <g stroke="currentColor" strokeWidth="1.55">
            <rect x="8.6" y="2.6" width="6.8" height="12.4" rx="3.4" transform="rotate(0 12 12)" />
            <rect x="8.6" y="2.6" width="6.8" height="12.4" rx="3.4" transform="rotate(60 12 12)" />
            <rect x="8.6" y="2.6" width="6.8" height="12.4" rx="3.4" transform="rotate(120 12 12)" />
            <rect x="8.6" y="2.6" width="6.8" height="12.4" rx="3.4" transform="rotate(180 12 12)" />
            <rect x="8.6" y="2.6" width="6.8" height="12.4" rx="3.4" transform="rotate(240 12 12)" />
            <rect x="8.6" y="2.6" width="6.8" height="12.4" rx="3.4" transform="rotate(300 12 12)" />
          </g>
        </svg>
      );
    case "gemini":
      return (
        <svg className="desk-av__brand" viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">
          <defs>
            <linearGradient id={`dav-gem-${uid}`} x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#4F8CF7" />
              <stop offset="60%" stopColor="#9B72F2" />
              <stop offset="100%" stopColor="#D96570" />
            </linearGradient>
          </defs>
          <path
            fill={`url(#dav-gem-${uid})`}
            d="M12 1.5C12.6 7 17 11.4 22.5 12 17 12.6 12.6 17 12 22.5 11.4 17 7 12.6 1.5 12 7 11.4 11.4 7 12 1.5Z"
          />
        </svg>
      );
    case "antigravity":
      return (
        <svg className="desk-av__brand" viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">
          <defs>
            <linearGradient id={`dav-agy-${uid}`} x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#38BDF8" />
              <stop offset="55%" stopColor="#818CF8" />
              <stop offset="100%" stopColor="#34D399" />
            </linearGradient>
          </defs>
          <path
            d="M5.5 19.5C8 14.5 10 5 12 5C14 5 16 14.5 18.5 19.5C16.2 16.8 14.2 15.2 12 15.2C9.8 15.2 7.8 16.8 5.5 19.5Z"
            fill={`url(#dav-agy-${uid})`}
          />
        </svg>
      );
    case "grok":
      return (
        <svg className="desk-av__brand" viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">
          <g stroke="currentColor" strokeWidth="2.1" strokeLinecap="round">
            <path d="M17.5 6.2A8 8 0 1 0 19.6 15" />
            <path d="M5 19 19.5 4.5" />
          </g>
        </svg>
      );
    case "opencode":
      return (
        <svg className="desk-av__brand" viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">
          <rect x="4" y="4" width="16" height="16" rx="2.5" stroke="currentColor" strokeWidth="2" />
          <rect x="9" y="9" width="6" height="6" rx="0.8" fill="currentColor" />
        </svg>
      );
    case "cursor":
      return (
        <svg className="desk-av__brand" viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">
          <path d="M12 2.5 20.5 7.4v9.2L12 21.5 3.5 16.6V7.4L12 2.5Z" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" />
          <path d="M12 2.5 20.5 7.4 12 12.2 3.5 7.4 12 2.5Z" fill="currentColor" fillOpacity="0.22" />
          <path d="M12 12.2v9.3M12 12.2l8.5-4.8" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
        </svg>
      );
    case "aider":
      return (
        <svg className="desk-av__brand" viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">
          <g stroke="#34D399" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M5 18 12 5l7 13" />
            <path d="M8 13h8" />
          </g>
        </svg>
      );
    case "shell":
      return (
        <svg className="desk-av__brand" viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">
          <g stroke="var(--fg-muted)" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <path d="m5 7 5 5-5 5" />
            <path d="M13 17h6" />
          </g>
        </svg>
      );
  }
}

/**
 * Original matte silhouettes reserved exclusively for Desk bots (viewBox 0 0 100 100).
 * Coordinates leave safe breathing room so animated scaling and rings stay unclipped.
 */
const SHAPE_PATHS: Record<AvatarShape, string> = {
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

/**
 * Shared avatar component for desktop:
 * - Provider agents (`claude`, `codex`, `gemini`, `antigravity`, `grok`, `opencode`, `cursor`, `aider`, `shell`)
 *   render their crisp maker's brand mark with no character face/eyes.
 * - Bots render the animated Desk character avatar (matte silhouette, shimmer, breathing, blinking eyes).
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
  const pageHidden = useSyncExternalStore(
    subscribePageHidden,
    getPageHiddenSnapshot,
    getPageHiddenServerSnapshot,
  );
  const rawUid = useId();
  const uid = rawUid.replace(/[^a-zA-Z0-9_-]/g, "");
  const spec = resolveAvatarSpec(id);
  const brand = resolveBrandAgent(id);
  const resolvedState = mapAvatarState({
    state,
    error,
    speaking,
    waitingForApproval,
    status,
    busy,
    working,
    live,
  });
  const hasLevel = !pageHidden && typeof audioLevel === "number" && Number.isFinite(audioLevel);
  const clampedLevel = hasLevel ? clampAudioLevel(audioLevel) : 0;
  const isRound = round ?? (brand ? false : spec.isRound ?? false);

  const isBotAvatar = !brand && (spec.id.startsWith("bot-") || spec.id.startsWith("#"));
  const sizeClass = typeof size === "string" ? `desk-av--${size}` : "";
  const classes = [
    "av",
    "desk-av",
    brand ? "desk-av--brand" : "",
    isBotAvatar ? "desk-av--bot" : "",
    sizeClass,
    isRound ? "desk-av--round" : "",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");

  const mergedStyle = {
    "--av-base": spec.colorVar ? `var(${spec.colorVar}, ${spec.baseColor})` : spec.baseColor,
    "--av-hi": spec.colorVar ? "color-mix(in srgb, var(--av-base) 58%, var(--fg))" : spec.highlightColor,
    "--av-lo": spec.colorVar ? "color-mix(in srgb, var(--av-base) 66%, var(--canvas))" : spec.shadowColor,
    "--av-eye": spec.eyeColor,
    "--av-blink-delay": `${(spec.blinkDelayMs / 1000).toFixed(2)}s`,
    "--av-wander-delay": `${(spec.wanderDelayMs / 1000).toFixed(2)}s`,
    "--av-shimmer-dur": `${(spec.shimmerDurationMs / 1000).toFixed(2)}s`,
    "--av-breathe-dur": `${(spec.breatheDurationMs / 1000).toFixed(2)}s`,
    "--av-level": clampedLevel.toFixed(3),
    ...(typeof size === "number" && Number.isFinite(size) && size > 0 ? { "--av": `${size}px` } : {}),
    ...style,
  } as CSSProperties;

  if (brand) {
    return (
      <span
        className={classes}
        style={mergedStyle}
        data-av-id={spec.id}
        data-av-brand={brand}
        data-state={resolvedState}
        data-has-level={hasLevel ? "true" : "false"}
        data-paused={pageHidden ? "true" : "false"}
        data-live={resolvedState === "thinking" || resolvedState === "speaking" ? "true" : "false"}
        role={label ? "img" : undefined}
        aria-label={label}
        aria-hidden={label ? undefined : true}
      >
        <span className="desk-av__ring" aria-hidden="true" />
        <BrandMark brand={brand} uid={uid} />
      </span>
    );
  }

  const clipId = `dav-clip-${uid}`;
  const baseGradId = `dav-base-${uid}`;
  const sheenGradId = `dav-sheen-${uid}`;
  const sheenAltGradId = `dav-sheen-alt-${uid}`;
  const path = SHAPE_PATHS[spec.shape];
  const { e1x, e2x, ey, ew, eh } = spec.eyeLayout;

  const eyeBaseStyle = (cx: number): CSSProperties => ({
    left: `${cx}%`,
    top: `${ey}%`,
    width: `${ew}%`,
    height: `${eh}%`,
  });

  return (
    <span
      className={classes}
      style={mergedStyle}
      data-av-id={spec.id}
      data-av-shape={spec.shape}
      data-state={resolvedState}
      data-has-level={hasLevel ? "true" : "false"}
      data-paused={pageHidden ? "true" : "false"}
      data-live={resolvedState === "thinking" || resolvedState === "speaking" ? "true" : "false"}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      <span className="desk-av__ring" aria-hidden="true" />
      <span className="desk-av__stage">
        <span className="desk-av__body">
          <svg
            className="desk-av__svg"
            viewBox="0 0 100 100"
            fill="none"
            aria-hidden="true"
            focusable="false"
          >
            <defs>
              <clipPath id={clipId}>
                <path d={path} />
              </clipPath>
              <linearGradient id={baseGradId} x1="18%" y1="12%" x2="82%" y2="88%">
                <stop offset="0%" stopColor="var(--av-hi)" stopOpacity="0.92" />
                <stop offset="46%" stopColor="var(--av-base)" />
                <stop offset="100%" stopColor="var(--av-lo)" />
              </linearGradient>
              <radialGradient id={sheenGradId} cx="34%" cy="28%" r="54%">
                <stop offset="0%" stopColor="var(--av-hi)" stopOpacity="0.72" />
                <stop offset="55%" stopColor="var(--av-hi)" stopOpacity="0.16" />
                <stop offset="100%" stopColor="var(--av-hi)" stopOpacity="0" />
              </radialGradient>
              <radialGradient id={sheenAltGradId} cx="72%" cy="74%" r="52%">
                <stop offset="0%" stopColor="var(--av-lo)" stopOpacity="0.45" />
                <stop offset="100%" stopColor="var(--av-lo)" stopOpacity="0" />
              </radialGradient>
            </defs>

            <path d={path} fill={`url(#${baseGradId})`} />

            <g clipPath={`url(#${clipId})`}>
              <ellipse
                className="desk-av__sheen"
                cx="38"
                cy="34"
                rx="40"
                ry="34"
                fill={`url(#${sheenGradId})`}
              />
              <ellipse
                className="desk-av__sheen--alt"
                cx="66"
                cy="68"
                rx="42"
                ry="32"
                fill={`url(#${sheenAltGradId})`}
              />
              {/* Subtle matte grain speckles without expensive per-instance filters */}
              <g fill="#FFFFFF" fillOpacity="0.11">
                <circle cx="29" cy="30" r="1.4" />
                <circle cx="67" cy="28" r="1.1" />
                <circle cx="24" cy="58" r="1.0" />
                <circle cx="74" cy="54" r="1.3" />
                <circle cx="48" cy="74" r="1.1" />
                <circle cx="59" cy="37" r="0.9" />
              </g>
              <g fill="#15120F" fillOpacity="0.09">
                <circle cx="34" cy="68" r="1.2" />
                <circle cx="66" cy="72" r="1.3" />
                <circle cx="78" cy="40" r="0.9" />
                <circle cx="22" cy="42" r="0.9" />
                <circle cx="46" cy="24" r="0.9" />
              </g>
              {/* Soft inner crown highlight */}
              <path
                d={path}
                fill="none"
                stroke="#FFFFFF"
                strokeOpacity="0.22"
                strokeWidth="3"
              />
            </g>
          </svg>
          <span className="desk-av__eyes" aria-hidden="true">
            <span className="desk-av__eye" style={eyeBaseStyle(e1x)} />
            <span className="desk-av__eye" style={eyeBaseStyle(e2x)} />
          </span>
          <span className="desk-av__mouth" aria-hidden="true" />
        </span>
      </span>
    </span>
  );
}
