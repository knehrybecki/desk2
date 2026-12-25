import { useId, useSyncExternalStore, type CSSProperties } from "react";
import {
  AVATAR_PATHS,
  clampAudioLevel,
  mapAvatarState,
  resolveAvatarSpec,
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
  | "mistral"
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
  "mistral-vibe": "mistral",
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
    case "mistral":
      return (
        <svg className="desk-av__brand" viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">
          <path fill="#FFD800" d="M2 3h4v4H2zM18 3h4v4h-4z" />
          <path fill="#FFAF00" d="M2 7h8v3.5H2zM14 7h8v3.5h-8z" />
          <path fill="#FF8205" d="M2 10.5h20V14H2z" />
          <path fill="#FA500F" d="M2 14h4v3.5H2zM10 14h4v3.5h-4zM18 14h4v3.5h-4z" />
          <path fill="#E10500" d="M2 17.5h4V21H2zM18 17.5h4V21h-4z" />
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
  const path = AVATAR_PATHS[spec.shape];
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
      data-has-eyes="true"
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
