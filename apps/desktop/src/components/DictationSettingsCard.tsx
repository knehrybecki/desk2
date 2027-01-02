import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { VoiceModelStatus } from "@desk2/protocol";
import { AgentAvatar } from "@/components/AgentAvatar";
import { Switch } from "@/components/ui/switch";
import { useTr } from "@/dc/useTr";
import { isMac } from "@/lib/platform";
import { localSttStatusLine } from "@/routes/glosModel";
import { useDesk } from "@/state/deskContext";
import {
  DICTATION_PROVIDER_OPTIONS,
  useVoiceDefaults,
  type DictationProvider,
} from "@/lib/voiceDefaults";
import { DictationWordsCard } from "@/components/DictationWordsCard";

function ProviderIcon({ agentId }: { agentId: string }) {
  if (agentId === "local") {
    return (
      <svg
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="var(--accent)"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <rect x="4" y="4" width="16" height="16" rx="3" />
        <rect x="9" y="9" width="6" height="6" rx="1" />
        <path d="M9 1v3M15 1v3M9 20v3M15 20v3M20 9h3M20 14h3M1 9h3M1 14h3" />
      </svg>
    );
  }
  return <AgentAvatar id={agentId} size={16} />;
}

/** What comes after the words. */
const AFTER = [
  {
    key: "enter",
    title: "Enter po wpisaniu",
    text: "Od razu wysyła wiadomość w komunikatorze, a w terminalu uruchamia polecenie. Przy dłuższym dyktowaniu Enter jest jeden, na końcu.",
  },
  {
    key: "copy",
    title: "Zostaw kopię w schowku",
    text: "Podyktowany tekst możesz wkleić drugi raz. Zastępuje to, co było w schowku. Hasła nigdy tam nie trafiają.",
  },
] as const;

export function DictationSettingsCard({ voiceModels }: { voiceModels?: VoiceModelStatus } = {}) {
  const tr = useTr();
  const mac = isMac();
  const { agents, updateLayout } = useDesk();
  const {
    globalDictation,
    setGlobalDictation,
    afterDictation,
    setAfterDictation,
    dictationProvider,
    setDictationProvider,
  } = useVoiceDefaults();

  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  /** The card is the last on its page: with no room under the button the list opens over it. */
  const [above, setAbove] = useState(false);

  useLayoutEffect(() => {
    const button = menuRef.current?.getBoundingClientRect();
    const list = listRef.current?.offsetHeight ?? 0;
    if (!menuOpen || !button) return;
    const page = menuRef.current?.closest(".scr")?.getBoundingClientRect();
    const bottom = Math.min(window.innerHeight, page?.bottom ?? Infinity);
    setAbove(button.bottom + 14 + list > bottom && button.top - 14 - list > (page?.top ?? 0));
  }, [menuOpen]);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  const installedIds = useMemo(
    () => new Set(agents.filter((a) => a.installed).map((a) => a.id)),
    [agents],
  );

  const availableProviders = useMemo(
    () =>
      DICTATION_PROVIDER_OPTIONS.filter(
        (p) =>
          !p.requiresAnyAgent ||
          installedIds.size === 0 ||
          p.requiresAnyAgent.some((req) => installedIds.has(req)),
      ),
    [installedIds],
  );

  const activeProvider =
    availableProviders.find((p) => p.id === dictationProvider) ?? availableProviders[0];

  const pickProvider = (next: DictationProvider) => {
    setDictationProvider(next);
    void updateLayout({ dictationProvider: next });
    setMenuOpen(false);
  };

  const rowStyle: React.CSSProperties = {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 16,
    padding: "12px 20px",
  };

  return (
    <div className="stack" style={{ gap: 8 }}>
      <h2 className="section">{tr("Dyktowanie")}</h2>
      <div
        className="surface"
        style={{
          borderRadius: 12,
          border: "1px solid var(--hairline)",
          padding: 0,
        }}
      >
        <div style={rowStyle}>
          <div>
            <div style={{ fontWeight: 500, fontSize: 13}}>
              {tr("Globalne dyktowanie wszędzie (Fn · ⌥⇧D)")}
            </div>
            <div className="opt-hint">
              {tr("Dyktuj w dowolnej aplikacji na Macu (Slack, Chrome, Mail, VS Code, Terminal, Desk) — wpisuje prosto w kursor.")}
            </div>
          </div>
          <Switch
            checked={globalDictation}
            onChange={setGlobalDictation}
            label={tr("Globalne dyktowanie wszędzie")}
          />
        </div>

        {AFTER.map(({ key, title, text }) => (
          <div key={key} style={{ ...rowStyle, borderTop: "1px solid var(--hairline)" }}>
            <div>
              <div style={{ fontWeight: 500, fontSize: 13 }}>{tr(title)}</div>
              <div className="opt-hint">{tr(text)}</div>
            </div>
            <Switch checked={afterDictation[key]} onChange={(on) => setAfterDictation({ [key]: on })} label={tr(title)} />
          </div>
        ))}

        <div style={{ ...rowStyle, borderTop: "1px solid var(--hairline)" }}>
          <div>
            <div style={{ fontWeight: 500, fontSize: 13}}>{tr("Silnik dyktowania (używany wszędzie)")}</div>
            <div className="opt-hint">{tr(activeProvider.hint)}</div>
            <div className="opt-hint" data-dictation-active="">
              {activeProvider.id === "local"
                ? (voiceModels ? localSttStatusLine(voiceModels, tr) : tr("Lokalny (TinyASR)"))
                : tr("Używany dostawca w chmurze: {name}").replace("{name}", tr(activeProvider.label))}
            </div>
          </div>

          <div ref={menuRef} style={{ position: "relative", flexShrink: 0 }}>
            <button
              type="button"
              className="btn-ghost"
              aria-haspopup="listbox"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((o) => !o)}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 8,
                padding: "6px 12px",
                minWidth: 230,
                justifyContent: "space-between",
                borderRadius: 8,
                border: "1px solid var(--hairline)",
                background: "var(--canvas)",
                fontSize: 13,
              }}
            >
              <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                <ProviderIcon agentId={activeProvider.agentId} />
                <span>{tr(activeProvider.label)}</span>
              </span>
              <svg
                width="13"
                height="13"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                style={{ opacity: 0.65 }}
              >
                <path d="m6 9 6 6 6-6" />
              </svg>
            </button>

            {menuOpen && (
              <div
                ref={listRef}
                role="listbox"
                aria-label={tr("Silnik dyktowania")}
                className="surface"
                style={{
                  position: "absolute",
                  right: 0,
                  [above ? "bottom" : "top"]: "calc(100% + 6px)",
                  minWidth: 290,
                  padding: 4,
                  borderRadius: 8,
                  border: "1px solid var(--hairline)",
                  boxShadow: "0 12px 32px rgba(0,0,0,0.35)",
                  zIndex: 40,
                  display: "flex",
                  flexDirection: "column",
                  gap: 2,
                }}
              >
                {availableProviders.map((prov) => {
                  const selected = prov.id === activeProvider.id;
                  return (
                    <button
                      key={prov.id}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      onClick={() => pickProvider(prov.id)}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 8,
                        width: "100%",
                        textAlign: "left",
                        padding: "8px 10px",
                        borderRadius: 8,
                        border: "none",
                        cursor: "pointer",
                        background: selected
                          ? "color-mix(in oklab, var(--accent) 14%, transparent)"
                          : "transparent",
                        color: "var(--fg)",
                      }}
                    >
                      <ProviderIcon agentId={prov.agentId} />
                      <div style={{ display: "flex", flexDirection: "column", gap: 1, minWidth: 0 }}>
                        <span style={{ fontSize: 13, fontWeight: selected ? 600 : 500 }}>
                          {tr(prov.label)}
                        </span>
                        <span
                          className="opt-hint"
                          style={{ fontSize: 11, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}
                        >
                          {prov.id === "local"
                            ? tr(mac ? "Offline na tym Macu · zero chmury" : "Offline na tym komputerze · zero chmury")
                            : prov.id === "codex"
                              ? tr("Natywna subskrypcja ChatGPT / Codex · bez API")
                              : tr("Natywna subskrypcja CLI · bez API")}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>

      <DictationWordsCard />
    </div>
  );
}
