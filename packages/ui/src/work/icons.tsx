const GLOBE = "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M3 12h18M12 3c2.500 2.700 3.800 5.700 3.800 9s-1.300 6.300-3.800 9c-2.500-2.700-3.800-5.700-3.800-9S9.500 5.700 12 3";

/** Icons of the parts of an answer (the paths are those of the mockup, Czat.dc.html). */
export const D = {
  chevron: "m9 6 6 6-6 6",
  think: "M9 18h6M10 21h4M12 3a6 6 0 0 0-3.500 10.900c.6.5 1 1.200 1 2V16h5v-.1c0-.8.4-1.500 1-2A6 6 0 0 0 12 3",
  read: "M12 6C8 3 5 4 2 4v14c3 0 6-1 10 2 4-3 7-2 10-2V4c-3 0-6-1-10 2v14",
  search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14m5 12 5 5",
  list: "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
  git: "M6 3v12M18 9a9 9 0 0 1-9 9M6 15a3 3 0 1 0 0 6 3 3 0 0 0 0-6M18 3a3 3 0 1 0 0 6 3 3 0 0 0 0-6",
  edit: "m15 5 4 4M4 20l5-1L21 7a2 2 0 0 0 0-3l-1-1a2 2 0 0 0-3 0L5 15z",
  skill: "M10 3c0 6 3 9 8 9-5 0-8 3-8 9 0-6-3-9-8-9 5 0 8-3 8-9zM19 2v6M16 5h6",
  mcp: "m12 6 6 6M15 9l4-4M9 10l5 5-4 4a3.54 3.54 0 0 1-5-5zM5 19l-3 3M7 12l-2-2M12 17l2 2M11 5l1-1a5.66 5.66 0 0 1 8 8l-1 1",
  web: GLOBE,
  browser: GLOBE,
  shell: "m4 5 7 7-7 7M12 19h8",
  task: "M12 5v14M5 12h14",
  session: "M12 5v14M5 12h14",
  denied: "M12 3 5 6v5c0 4.5 3 8.3 7 10 4-1.7 7-5.5 7-10V6z",
  other: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6",
  done: "m5 12 4 4L19 6",
  passed: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0m-12.500 0 2.500 2.500 5-5",
  failed: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0m-6.500-2.500-5 5m0-5 5 5",
  publish: "M12 16V4m-5 5 5-5 5 5M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3",
  delete: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5",
  send: "M21 3 10 14M21 3l-7 18-4-7-7-4z",
  pay: "M4 6h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1M3 10h18M7 15h3",
  changes: "M12 3v14M5 10h14M5 21h14",
  condense: "M12 22v-6M12 8V2M4 12H2M10 12H8M16 12h-2M22 12h-2M15 19l-3-3-3 3M15 5l-3 3-3-3",
  peer: "M4 4h16v12H9l-5 4z",
  picture: "M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2M3 16l5-5 5 5 3-3 5 5M15.500 8.500h.01",
  close: "m6 6 12 12M6 18 18 6",
  copy: "M11 9h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1",
};

export function Icon({ d, size = 15, width = 1.75, className }: { d: string; size?: number; width?: number; className?: string }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

export const Chevron = ({ size = 14 }: { size?: number }) => <Icon d={D.chevron} size={size} className="cx-chev" />;
