import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
  cardCopyText,
  cardDisplayText,
  formatCardDecimal1,
  parseChatCard,
  summarizePrace,
  type ChatCard,
  type ChatCardState,
} from "@desk2/protocol";
import { useTr } from "@/dc/useTr";
import { copyText } from "@/lib/clipboard";
import { usePrefs } from "@/state/prefs";
import { CARD_ICON_PATHS, CardIcon } from "./cardIcons";
import { useChatCardEnv } from "./ChatCardContext";
import { cardContentKey, getCardDraft, subscribeCardDraft, updateCardDraft, type CardDraftState } from "./cardState";
import {
  OsView,
  PorownanieView,
  PraceView,
  RysunekView,
  SchematView,
  SprawyView,
  WykresView,
} from "./CardViews";
import "./cards.css";

const SKELETON_DELAY_MS = 300;

function ChartTableText({ card, locale }: { card: Extract<ChatCard, { karta: "wykres" }>; locale: "pl" | "en" }) {
  const unitSuffix = card.jednostka ? `, ${card.jednostka}` : "";
  return (
    <div className="gk-text">
      {card.tekst ? <p>{card.tekst}</p> : null}
      <table>
        <thead>
          <tr>
            <th>{locale === "pl" ? "Dzień" : "Label"}</th>
            {card.serie.map((s) => (
              <th key={s.nazwa}>{s.nazwa}{unitSuffix}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {card.os.map((label, i) => (
            <tr key={`${label}-${i}`}>
              <td>{label}</td>
              {card.serie.map((s) => (
                <td key={s.nazwa}>{formatCardDecimal1(s.v[i] ?? 0, locale)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function emptyFallback(card: ChatCard, tr: (s: string) => string): string {
  if (card.brak) return card.brak;
  switch (card.karta) {
    case "sprawy": return tr("Nic na Ciebie nie czeka.");
    case "prace": return tr("Żadna praca nie jest teraz w toku.");
    case "wykres": return tr("Nie ma jeszcze pomiarów.");
    case "os": return tr("Ta praca jeszcze się nie zaczęła.");
    case "porownanie": return tr("Nie ma obrazu do porównania.");
    case "schemat": return tr("Nie znaleziono żadnych połączeń.");
    case "rysunek": return tr("Nie ma jeszcze kresek do pokazania.");
  }
}

export function ChatCard({
  raw,
  stateOverride,
  cardKeyOverride,
  streaming,
}: {
  raw: string;
  /** Optional explicit state override for previews/tests. */
  stateOverride?: ChatCardState;
  cardKeyOverride?: string;
  /** True only when this specific fenced block is still flowing open while streaming. */
  streaming?: boolean;
}) {
  const tr = useTr();
  const { lang } = usePrefs();
  const locale = lang === "en" ? "en" : "pl";
  const env = useChatCardEnv();

  const parsed = useMemo(() => parseChatCard(raw), [raw]);
  const key = cardKeyOverride ?? cardContentKey(env.threadId, env.turnId, raw);

  const subscribe = useCallback((fn: () => void) => subscribeCardDraft(key, fn), [key]);
  const snapshot = useCallback(() => getCardDraft(key), [key]);
  const draft = useSyncExternalStore(subscribe, snapshot, snapshot);
  const updateDraft = useCallback((updater: (prev: CardDraftState) => CardDraftState) => updateCardDraft(key, updater), [key]);

  const [copied, setCopied] = useState(false);
  const [skeletonVisible, setSkeletonVisible] = useState(stateOverride === "rysuje");

  const isStreamingCard = stateOverride === "rysuje" || Boolean(streaming);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);

  useEffect(() => {
    if (stateOverride === "rysuje") {
      setSkeletonVisible(true);
      return;
    }
    if (!isStreamingCard) {
      setSkeletonVisible(false);
      return;
    }
    const timer = window.setTimeout(() => setSkeletonVisible(true), SKELETON_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [isStreamingCard, stateOverride]);

  if (stateOverride === "rysuje" || (isStreamingCard && skeletonVisible)) {
    const title = parsed.status === "ok" ? parsed.card.tytul : parsed.title || tr("Przygotowuję kartę");
    return (
      <section className="gk" aria-label={title}>
        <header>
          <h3>{title}</h3>
        </header>
        <div className="gsk" role="status">
          <span className="gmut">{tr("Agent jeszcze rysuje")}</span>
          <i style={{ width: "92%" }} />
          <i style={{ width: "74%" }} />
          <i style={{ width: "83%" }} />
        </div>
      </section>
    );
  }

  if (isStreamingCard && !skeletonVisible) {
    // Wait ~300 ms before showing the skeleton to avoid flicker on fast completions.
    return null;
  }

  if (stateOverride === "bledne" || parsed.status === "invalid") {
    const fallback = parsed.status === "ok"
      ? cardDisplayText(parsed.card, locale)
      : parsed.fallbackText || parsed.summaryLines.join("\n") || raw;
    return (
      <div className="gk-invalid">
        <div className="gk-text">{fallback}</div>
        <p className="gn">{tr("Karta miała błędne dane, więc widzisz tekst.")}</p>
      </div>
    );
  }

  const card = parsed.card;
  const effectiveState: ChatCardState = stateOverride ?? (parsed.empty ? "brak" : env.stale ? "stare" : "gotowe");
  const isStale = effectiveState === "stare";
  const isEmpty = effectiveState === "brak";
  const showText = draft.showText;

  const subtitle = (() => {
    if (isEmpty) return "";
    if (card.karta === "prace") return summarizePrace(card, locale).text;
    if (card.karta === "wykres") return card.opis || (card.jednostka ? `${card.jednostka}` : "");
    if (card.karta === "os") return card.data || "";
    if (card.karta === "schemat" && card.wersja) return `v${card.wersja}`;
    return "";
  })();

  const handleCopy = () => {
    void copyText(cardCopyText(card, locale)).then(
      () => setCopied(true),
      () => updateDraft((p) => ({ ...p, showText: true })),
    );
  };

  return (
    <section className="gk" aria-label={card.tytul} data-k={card.karta} data-state={effectiveState}>
      <header>
        <h3>{card.tytul}</h3>
        {subtitle && <span className="gmut">{subtitle}</span>}
        <span className="gr" />
        {!isEmpty && (
          <>
            <button
              type="button"
              className="gp ik"
              aria-label={showText ? tr("Pokaż kartę") : tr("Pokaż jako tekst")}
              title={showText ? tr("Pokaż kartę") : tr("Pokaż jako tekst")}
              onClick={() => updateDraft((p) => ({ ...p, showText: !p.showText }))}
            >
              <CardIcon path={showText ? CARD_ICON_PATHS.karta : CARD_ICON_PATHS.tekst} size={14} />
            </button>
            <button
              type="button"
              className="gp ik"
              aria-label={copied ? tr("Skopiowano") : tr("Kopiuj jako tekst")}
              title={copied ? tr("Skopiowano") : tr("Kopiuj jako tekst")}
              onClick={handleCopy}
            >
              <CardIcon path={copied ? CARD_ICON_PATHS.ok : CARD_ICON_PATHS.kopiuj} size={14} />
            </button>
          </>
        )}
      </header>
      {isEmpty ? (
        <p className="gbr">{emptyFallback(card, tr)}</p>
      ) : showText ? (
        card.karta === "wykres" ? (
          <ChartTableText card={card} locale={locale} />
        ) : (
          <div className="gk-text">{cardDisplayText(card, locale)}</div>
        )
      ) : card.karta === "sprawy" ? (
        <SprawyView card={card} draft={draft} updateDraft={updateDraft} stale={isStale} env={env} />
      ) : card.karta === "prace" ? (
        <PraceView card={card} />
      ) : card.karta === "wykres" ? (
        <WykresView card={card} />
      ) : card.karta === "os" ? (
        <OsView card={card} />
      ) : card.karta === "porownanie" ? (
        <PorownanieView card={card} draft={draft} updateDraft={updateDraft} env={env} />
      ) : card.karta === "schemat" ? (
        <SchematView card={card} draft={draft} updateDraft={updateDraft} stale={isStale} env={env} />
      ) : (
        <RysunekView card={card} draft={draft} updateDraft={updateDraft} stale={isStale} env={env} />
      )}
    </section>
  );
}
