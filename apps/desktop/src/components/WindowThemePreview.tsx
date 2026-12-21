import { IconCheck } from "@/components/icons";
import type { WindowTheme } from "@/lib/windowThemes";

/** Shared miniature Desk window preview used in Settings and Onboarding theme pickers. */
export function WindowThemePreview({ theme, selected }: { theme: WindowTheme; selected: boolean }) {
  return (
    <>
      <span className="opt-scene" data-theme={theme.id} aria-hidden="true">
        <span className="opt-window">
          <span className="opt-chrome"><i /><i /><i /><b /></span>
          <span className="opt-tree"><i /><i /><i /><i /><i /></span>
          <span className="opt-metrics">
            <span>
              <svg viewBox="0 0 72 22" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M2 19 11 15 16 17 26 9 34 12 42 5 51 9 59 7 70 2" />
                <path d="M2 19 11 15 16 17 26 9 34 12 42 5 51 9 59 7 70 2V22H2Z" fill="currentColor" opacity=".12" stroke="none" />
              </svg>
            </span>
            <span><i className="opt-gauge" /><i className="opt-bars" /></span>
            <span style={{ gridColumn: "1 / -1" }}><i className="dot dot--emerald" /><i className="opt-bars" style={{ maxWidth: "60%" }} /></span>
          </span>
        </span>
      </span>
      <span className="between opt-theme-name">
        {theme.name}
        <span className="opt-mark" aria-hidden="true">{selected && <IconCheck width={12} height={12} strokeWidth={2.5} />}</span>
      </span>
    </>
  );
}
