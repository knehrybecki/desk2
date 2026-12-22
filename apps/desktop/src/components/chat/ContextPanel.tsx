import { useEffect, useRef } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { ContextReport } from "@desk2/protocol";
import { useTr } from "@/dc/useTr";
import type { ChatState } from "@/lib/chatModel";
import { contextView, costText, reportOf, tokenCount } from "@/lib/contextReport";
import { usePrefs } from "@/state/prefs";
import "./parts.css";

/** What fills the context of a conversation. Agents that do not tell the parts have only the total. */
export function ContextPanel({ id, chat, load, isolated, whyNot, room, onCondense }: {
  id: string;
  chat: Pick<ChatState, "usage" | "busy" | "sessionId">;
  /** Asks the agent for the parts; without it the numbers of the last answer are all there is. */
  load?: () => Promise<ContextReport>;
  /** The agent works here without any MCP server. */
  isolated: boolean;
  /** Why the conversation cannot be condensed here; "" when it can. */
  whyNot: string;
  /** Free height over the button that opened it. */
  room: number;
  onCondense: () => void;
}) {
  const tr = useTr();
  const { lang } = usePrefs();
  const { usage, busy, sessionId } = chat;
  const { data: split, isFetching, isError, refetch } = useQuery({
    queryKey: ["chat-context", id, sessionId ?? ""],
    queryFn: () => load!(),
    enabled: !!load,
    retry: false,
    placeholderData: keepPreviousData,
  });
  const wasBusy = useRef(busy);
  useEffect(() => {
    // Every answer changes the numbers.
    if (wasBusy.current && !busy && load) void refetch({ cancelRefetch: false });
    wasBusy.current = busy;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy]);

  const report = (load && split) || (usage && reportOf(usage));
  const view = report && contextView(report, tr, lang);
  const note = !load
    ? usage ? "Ten agent podaje tylko, ile kontekstu zajął, bez podziału." : "Agent poda zużycie po pierwszej odpowiedzi."
    : split ? (split.live || isolated ? "" : "Serwery MCP doliczą się z następną wiadomością.")
    : isFetching ? "Liczę, co zajmuje kontekst…"
    : isError ? (usage ? "Nie udało się odczytać podziału. To liczby z ostatniej odpowiedzi." : "Nie udało się odczytać, co zajmuje kontekst.")
    : "";
  return (
    <div className="cx-ctx" role="dialog" aria-label={tr("Kontekst")} style={{ maxHeight: room }}>
      <div className="cx-ctx-head"><b>{tr("Kontekst")}</b>{view && <span>{view.head}</span>}</div>
      {view && (
        <>
          <div className="cx-ctx-bar" aria-hidden="true">{view.rows.map((r) => <i key={r.name} style={{ width: r.width, background: r.color }} />)}</div>
          <dl className="cx-ctx-rows">
            {view.rows.map((r) => (
              <div key={r.name}><span className="cx-sw" style={{ background: r.color }} aria-hidden="true" /><dt>{r.name}</dt><dd>{r.tokens}</dd><dd>{r.pct}</dd></div>
            ))}
          </dl>
        </>
      )}
      {note && <small role="status">{tr(note)}</small>}
      {!!view?.later.length && (
        <>
          <hr />
          <small>{tr("Ładowane na żądanie, poza licznikiem")}</small>
          <dl className="cx-ctx-rows">{view.later.map((r) => <div key={r.name}><dt>{r.name}</dt><dd>{r.tokens}</dd></div>)}</dl>
        </>
      )}
      {usage && (
        <>
          <hr />
          <dl className="cx-ctx-rows">
            <div><dt>{tr("Wejście i wyjście")}</dt><dd>{tokenCount(usage.inputTokens, lang)} / {tokenCount(usage.outputTokens, lang)}</dd></div>
            {usage.costUsd && <div><dt>{tr("Koszt sesji")}</dt><dd>{costText(usage.costUsd, lang)}</dd></div>}
          </dl>
        </>
      )}
      {whyNot
        ? <small>{tr(whyNot)}</small>
        : <button type="button" className="sbtn" disabled={!sessionId} onClick={onCondense}>{tr("Skondensuj rozmowę")}</button>}
    </div>
  );
}
