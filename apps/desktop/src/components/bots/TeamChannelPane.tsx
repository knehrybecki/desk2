import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { ArrowRight, ArrowUp, Loader2, Sparkles, Trash2, Users } from "lucide-react";
import { AgentAvatar } from "@/components/AgentAvatar";
import { RichMarkdown } from "@/components/chat/RichMarkdown";
import { UserMessageText } from "@/components/chat/UserMessageText";
import { useChatsCore } from "@/state/chats";
import { useTr } from "@/dc/useTr";
import type { BotWorld } from "@/lib/botThread";
import { listMotion } from "@/lib/listMotion";
import { teamTargets } from "@/lib/teamChannel";

export interface TeamChannelPaneProps {
  world: BotWorld;
  onSelectBot: (botId: string) => void;
  onHandoffToBot: (fromBotName: string, content: string, targetBotId: string) => void;
  /** First in the header: the button that brings back the list of bots. */
  lead?: ReactNode;
}

function fmtClock(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function TeamChannelPane({
  world,
  onSelectBot,
  onHandoffToBot,
  lead,
}: TeamChannelPaneProps) {
  const tr = useTr();
  const { bots } = world;
  const { team } = useChatsCore();
  const messages = useSyncExternalStore(team.subscribe, team.list);
  const busy = useSyncExternalStore(team.subscribe, team.busy);
  const [draft, setDraft] = useState("");
  const [selectedBotIds, setSelectedBotIds] = useState<string[]>([]);
  const [turns] = useState(() => listMotion(".turn", { settle: false }));
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages.length, busy]);

  // Active target bots based on `@mention` in draft, manual pill toggles, or all bots.
  const activeTargets = useMemo(() => teamTargets(draft, bots, selectedBotIds), [bots, draft, selectedBotIds]);

  const mentionMatch = /(?:^|\s)@([\p{L}\p{N}_-]*)$/u.exec(draft);
  const mentionSuggestions = useMemo(() => {
    if (!mentionMatch) return [];
    const q = mentionMatch[1].toLowerCase();
    const list: { id: string; label: string; avatar?: string }[] = [
      { id: "__all__", label: "wszyscy" },
      ...bots.map((b) => ({ id: b.id, label: b.name, avatar: b.avatar })),
    ];
    return list.filter((item) => item.label.toLowerCase().includes(q)).slice(0, 6);
  }, [bots, mentionMatch]);

  const insertMention = (label: string) => {
    const clean = label.includes(" ") ? label.replace(/\s+/g, "-") : label;
    setDraft((prev) =>
      mentionMatch ? `${prev.slice(0, prev.length - mentionMatch[1].length)}${clean} ` : `${prev ? `${prev} ` : ""}@${clean} `,
    );
    inputRef.current?.focus();
  };

  const toggleSelectedBot = (botId: string) => {
    setSelectedBotIds((prev) =>
      prev.includes(botId) ? prev.filter((id) => id !== botId) : [...prev, botId],
    );
  };

  const sendToTeam = () => {
    if (!draft.trim() || !activeTargets.length || busy) return;
    setDraft("");
    void team.send(draft, activeTargets, world);
  };

  return (
    <div className="bots-team-pane grow">
      <header className="pane-bar row between bots-main-head">
        <div className="row" style={{ gap: 10, minWidth: 0 }}>
          {lead}
          <span className="bots-team-icon">
            <Users size={15} aria-hidden="true" />
          </span>
          <div className="stack" style={{ gap: 1, minWidth: 0 }}>
            <div className="row" style={{ gap: 6 }}>
              <span className="ui-strong">{tr("Kanał zespołu")}</span>
              <span className="bots-model-pill">
                {tr("{n} botów").replace("{n}", String(bots.length))}
              </span>
            </div>
            <span className="muted clip" style={{ fontSize: 11 }}>
              {tr("Wspólny wątek botów — oznacz @NazwaBota lub @wszyscy, aby współpracowały i recenzowały swoje wyniki.")}
            </span>
          </div>
        </div>
        <div className="row" style={{ gap: 6 }}>
          {messages.length > 0 && (
            <button
              type="button"
              className="btn-ghost btn-sm"
              disabled={busy}
              onClick={() => team.clear()}
            >
              <Trash2 size={12} /> {tr("Wyczyść")}
            </button>
          )}
        </div>
      </header>

      <div className="bots-team-roster">
        <span className="muted" style={{ fontSize: 11, marginRight: 2 }}>{tr("Odbiorcy:")}</span>
        {bots.map((bot) => {
          const picked = selectedBotIds.includes(bot.id);
          return (
            <button
              key={bot.id}
              type="button"
              className="bots-team-chip"
              aria-pressed={picked}
              onClick={() => toggleSelectedBot(bot.id)}
              title={tr("Kliknij, aby przypiąć bota do odpowiedzi w kanale")}
            >
              <AgentAvatar id={bot.avatar || "bot-blob-yellow"} size="xs" busy={messages.some((m) => m.botId === bot.id && m.status === "running")} />
              <span>@{bot.name}</span>
            </button>
          );
        })}
      </div>

      <div className="bots-dot-scroll grow">
        <div className="content bots-dot-turns" ref={turns}>
          {messages.length === 0 ? (
            <div className="bots-dot-empty">
              <div className="bots-team-hero-badge">
                <Users size={20} aria-hidden="true" />
              </div>
              <div className="hero-title" style={{ fontSize: 18 }}>{tr("Zespół botów w jednym miejscu")}</div>
              <p className="muted">
                {tr("Napisz jedno polecenie do kilku botów naraz. Każdy bot użyje swojej roli, pamięci MEMORY.md oraz modelu, a potem kolejny bot może ocenić jego odpowiedź.")}
              </p>
              <div className="bots-routine-chips" style={{ justifyContent: "center", marginTop: 4 }}>
                <button
                  type="button"
                  className="bots-routine-chip"
                  onClick={() => setDraft("@wszyscy przedstawcie krótko w czym możecie mi dziś pomóc.")}
                >
                  @wszyscy status
                </button>
                {bots[0] && (
                  <button
                    type="button"
                    className="bots-routine-chip"
                    onClick={() => insertMention(bots[0].name)}
                  >
                    @{bots[0].name}
                  </button>
                )}
              </div>
            </div>
          ) : (
            messages.map((m) =>
              m.role === "user" ? (
                <div key={m.id} className="turn user user-turn" data-row={m.id}>
                  <div className="bubble say">
                    <div className="say-text"><UserMessageText text={m.text} /></div>
                  </div>
                  <div className="turn-meta row" style={{ justifyContent: "flex-end", gap: 6 }}>
                    <span className="muted mono" style={{ fontSize: 11}}>{fmtClock(m.createdAt)}</span>
                  </div>
                </div>
              ) : (
                <div key={m.id} className="turn agent agent-turn bots-team-msg" data-row={m.id}>
                  <div className="bots-team-msg-head between">
                    <button
                      type="button"
                      className="bots-team-author"
                      onClick={() => m.botId && onSelectBot(m.botId)}
                    >
                      <AgentAvatar id={m.botAvatar || "bot-blob-yellow"} size="xs" busy={m.status === "running"} />
                      <strong>{m.botName || "Bot"}</strong>
                      {m.modelBadge && <span className="bots-model-pill">{m.modelBadge}</span>}
                    </button>
                    <div className="row" style={{ gap: 6 }}>
                      {m.status === "done" && m.text && bots.length > 1 && (
                        <div className="bots-handoff-row">
                          {bots
                            .filter((peer) => peer.id !== m.botId)
                            .slice(0, 2)
                            .map((peer) => (
                              <button
                                key={peer.id}
                                type="button"
                                className="bots-inline-link"
                                title={tr("Przekaż tę odpowiedź do bota {name}").replace("{name}", peer.name)}
                                onClick={() => onHandoffToBot(m.botName || "Bot", m.text, peer.id)}
                              >
                                <ArrowRight size={10} /> @{peer.name}
                              </button>
                            ))}
                        </div>
                      )}
                      <span className="muted mono" style={{ fontSize: 11}}>{fmtClock(m.createdAt)}</span>
                    </div>
                  </div>
                  <div className="md">
                    {m.status === "running" && !m.text ? (
                      <div className="row muted" style={{ gap: 6, fontSize: 12 }}>
                        <Loader2 size={13} className="is-loading-icon" />
                        <span>{tr("{name} przygotowuje odpowiedź…").replace("{name}", m.botName || "Bot")}</span>
                      </div>
                    ) : (
                      <RichMarkdown text={m.text} streaming={m.status === "running"} />
                    )}
                  </div>
                </div>
              ),
            )
          )}
          <div ref={endRef} />
        </div>
      </div>

      <div className="content composer-wrap" style={{ position: "relative" }}>
        {mentionSuggestions.length > 0 && (
          <div className="bots-mention-pop glass">
            {mentionSuggestions.map((item) => (
              <button
                key={item.id}
                type="button"
                className="bots-mention-opt"
                onClick={() => insertMention(item.label)}
              >
                {item.avatar ? <AgentAvatar id={item.avatar} size="xs" /> : <Users size={13} />}
                <span>@{item.label}</span>
              </button>
            ))}
          </div>
        )}

        <div className="composer">
          <textarea
            ref={inputRef}
            rows={2}
            value={draft}
            disabled={busy || !bots.length}
            placeholder={
              bots.length
                ? tr("Napisz do zespołu… użyj @NazwaBota albo @wszyscy")
                : tr("Dodaj najpierw pierwszego bota po lewej stronie.")
            }
            aria-label={tr("Wiadomość na kanale zespołu")}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                sendToTeam();
              }
            }}
          />
          <div className="between ctools">
            <span className="bots-dot-sync-note">
              <Sparkles size={12} aria-hidden="true" />
              <span>
                {activeTargets.length
                  ? `${tr("Odpowiedzą")}: ${activeTargets.map((b) => `@${b.name}`).join(", ")}`
                  : tr("Brak aktywnych botów")}
              </span>
            </span>
            <button
              type="button"
              className="icon-btn send"
              disabled={busy || !draft.trim() || !activeTargets.length}
              title={tr("Wyślij do zespołu")}
              aria-label={tr("Wyślij do zespołu")}
              onClick={sendToTeam}
            >
              {busy ? <Loader2 size={14} className="is-loading-icon" /> : <ArrowUp size={15} />}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
