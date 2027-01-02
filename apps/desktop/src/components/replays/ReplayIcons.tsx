// Icons for "Pokaż raz, Desk powtórzy" matching docs/mockups/pokaz-raz/parts.mjs.
import type { ReactElement } from "react";

interface IconProps {
  size?: number;
  strokeWidth?: number;
}

function Svg({ size = 15, strokeWidth = 1.75, children }: IconProps & { children: ReactElement }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

export const IconPlay = (p: IconProps) => (
  <Svg size={14} strokeWidth={2} {...p}>
    <path d="M6 4a1 1 0 0 1 1.5-.9l13 8a1 1 0 0 1 0 1.8l-13 8A1 1 0 0 1 6 20z" />
  </Svg>
);

export const IconRec = (p: IconProps) => (
  <Svg size={14} strokeWidth={2} {...p}>
    <>
      <circle cx="12" cy="12" r="8.5" />
      <circle cx="12" cy="12" r="3.5" fill="currentColor" />
    </>
  </Svg>
);

export const IconEdit = (p: IconProps) => (
  <Svg {...p}>
    <path d="m15 5 4 4M4 20l5-1L21 7a2 2 0 0 0 0-3l-1-1a2 2 0 0 0-3 0L5 15z" />
  </Svg>
);

export const IconTrash = (p: IconProps) => (
  <Svg {...p}>
    <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5" />
  </Svg>
);

export const IconShield = (p: IconProps) => (
  <Svg size={14} {...p}>
    <path d="M12 3 5 6v5c0 4.5 3 8.3 7 10 4-1.7 7-5.5 7-10V6z" />
  </Svg>
);

export const IconSend = (p: IconProps) => (
  <Svg size={16} {...p}>
    <path d="M21 3 10 14M21 3l-7 18-4-7-7-4z" />
  </Svg>
);

export const IconBack = (p: IconProps) => (
  <Svg size={14} strokeWidth={2} {...p}>
    <path d="M19 12H5m6 6-6-6 6-6" />
  </Svg>
);

export const IconDone = (p: IconProps) => (
  <Svg size={14} strokeWidth={2} {...p}>
    <path d="m4.5 12.8 4.7 4.7L19.5 7" />
  </Svg>
);

export const IconStop = (p: IconProps) => (
  <Svg size={14} strokeWidth={2} {...p}>
    <rect x="6" y="6" width="12" height="12" rx="2" />
  </Svg>
);

export const IconLost = (p: IconProps) => (
  <Svg size={14} strokeWidth={2} {...p}>
    <>
      <path d="M12 8v5M12 16.5v.1" />
      <circle cx="12" cy="12" r="9" />
    </>
  </Svg>
);

export const IconPoint = (p: IconProps) => (
  <Svg size={14} strokeWidth={2} {...p}>
    <path d="M5 4l7 16 2.3-6.7L21 11z" />
  </Svg>
);

export const IconAsk = (p: IconProps) => (
  <Svg size={12} strokeWidth={2} {...p}>
    <path d="M7.5 8.5a4.5 4.5 0 1 1 6.8 3.9c-1.5.9-2.3 1.6-2.3 3.6M12 20.5v.1" />
  </Svg>
);

export const IconLock = (p: IconProps) => (
  <Svg size={14} {...p}>
    <>
      <rect x="4" y="11" width="16" height="10" rx="2" />
      <path d="M8 11V7a4 4 0 0 1 8 0v4" />
    </>
  </Svg>
);

export const IconUp = (p: IconProps) => (
  <Svg size={14} {...p}>
    <path d="m18 15-6-6-6 6" />
  </Svg>
);

export const IconDown = (p: IconProps) => (
  <Svg size={14} {...p}>
    <path d="m6 9 6 6 6-6" />
  </Svg>
);

export const IconRepeat = (p: IconProps) => (
  <Svg size={14} strokeWidth={2} {...p}>
    <>
      <polyline points="17 1 21 5 17 9" />
      <path d="M3 11V9a4 4 0 0 1 4-4h14" />
      <polyline points="7 23 3 19 7 15" />
      <path d="M21 13v2a4 4 0 0 1-4 4H3" />
    </>
  </Svg>
);

export const IconGlobe = (p: IconProps) => (
  <Svg size={14} {...p}>
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18" />
      <path d="M12 3a14 14 0 0 1 3.5 9A14 14 0 0 1 12 21a14 14 0 0 1-3.5-9A14 14 0 0 1 12 3z" />
    </>
  </Svg>
);
