import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, ArrowUp, Loader2, Sparkles, Trash2, Users } from "lucide-react";
import type { Bot } from "@desk2/protocol";
import { AgentAvatar } from "@/components/AgentAvatar";
import { RichMarkdown } from "@/components/chat/RichMarkdown";
import { useChats } from "@/state/chats";
import { useTr } from "@/dc/useTr";
import { api } from "@/lib/api";
import { buildBotSystemContext } from "@/lib/botMemory";
import {
  buildTeamTurnPrompt,
  loadTeamMessages,
  resolveMentionedBots,
  saveTeamMessages,
  type TeamMessage,
} from "@/lib/botTeam";
import type { Catalog } from "@/lib/chatChoices";
import {
  baseName,
  formatBotModelBadge,
  resolveBotThreadModel,
} from "@/routes/automationsModel";

interface PendingBotReply {
  messageId: string;
  botId: string;
  threadId: string;
  beforeCount: number;
}

export interface TeamChannelPaneProps {
  bots: readonly Bot[];
  cleanDir: string;
  home: string;
  catalog?: Catalog;
  geminiProgram?: string;
  onSelectBot: (botId: string) => void;
  onHandoffToBot: (fromBotName: string, content: string, targetBotId: string) => void;
}

function fmtClock(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function TeamChannelPane({
  bots,
  cleanDir,
  home,
  catalog,
  geminiProgram,
  onSelectBot,
  onHandoffToBot,
}: TeamChannelPaneProps) {
  const tr = useTr();
  const { store, threads } = useChats();
  const [messages, setMessages] = useState<TeamMessage[]>(() => loadTeamMessages());
  const [draft, setDraft] = useState("");
  const [selectedBotIds, setSelectedBotIds] = useState<string[]>([]);
  const [pending, setPending] = useState<PendingBotReply[]>([]);
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    saveTeamMessages(messages);
  }, [messages]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages.length, pending.length]);

  // Sync live streaming text & completion from each participating bot's `bot-team:<id>` ChatStore thread.
  useEffect(() => {
    if (!pending.length) return;
    let completedIds: string[] = [];

    setMessages((prev) => {
      let changed = false;
      const next = prev.map((msg) => {
        const job = pending.find((p) => p.messageId === msg.id);
        if (!job) return msg;
        const thread = threads.find((t) => t.meta.id === job.threadId);
        if (!thread) return msg;
        const newerTurns = thread.chat.turns.slice(job.beforeCount);
        const agentTurn = [...newerTurns].reverse().find((t) => t.role === "agent");
        const streamedText = agentTurn
          ? agentTurn.blocks
              .filter((b): b is Extract<typeof b, { kind: "text" }> => b.kind === "text")
              .map((b) => b.text)
              .join("")
          : "";
        const err = agentTurn?.error || thread.chat.error || null;
        const finished = !thread.chat.busy && (Boolean(agentTurn) || Boolean(err));
        if (finished) completedIds.push(job.messageId);

        const nextStatus: TeamMessage["status"] = finished ? (err && !streamedText ? "error" : "done") : "running";
        const nextText = streamedText || (err ? err : msg.text);
        if (nextText !== msg.text || nextStatus !== msg.status || (err ?? undefined) !== msg.error) {
          changed = true;
          return { ...msg, text: nextText, status: nextStatus, error: err ?? undefined };
        }
        return msg;
      });
      return changed ? next : prev;
    });

    if (completedIds.length) {
      setPending((prev) => prev.filter((p) => !completedIds.includes(p.messageId)));
    }
  }, [pending, threads]);

  // Active target bots based on `@mention` in draft, manual pill toggles, or all bots.
  const activeTargets = useMemo(() => {
    const mentioned = resolveMentionedBots(draft, bots);
    if (mentioned.targets.length > 0) return mentioned.targets;
    if (selectedBotIds.length > 0) {
      const picked = bots.filter((b) => selectedBotIds.includes(b.id));
      if (picked.length > 0) return picked;
    }
    return bots.slice(0, 3);
  }, [bots, draft, selectedBotIds]);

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

  const sendToTeam = useCallback(async () => {
    const text = draft.trim();
    if (!text || !activeTargets.length || pending.length > 0) return;

    const now = Date.now();
    const userMsg: TeamMessage = {
      id: `tm-u-${now}`,
      role: "user",
      text,
      createdAt: now,
      status: "done",
    };

    const newPlaceholders: TeamMessage[] = activeTargets.map((bot, i) => ({
      id: `tm-b-${now}-${i}-${bot.id}`,
      role: "bot",
      botId: bot.id,
      botName: bot.name,
      botAvatar: bot.avatar || "bot-blob-yellow",
      modelBadge: formatBotModelBadge(bot, catalog, geminiProgram),
      text: "",
      createdAt: now + i + 1,
      status: "running",
    }));

    const historySnapshot = [...messages];
    setDraft("");
    setMessages((prev) => [...prev, userMsg, ...newPlaceholders]);

    const launched: PendingBotReply[] = [];

    await Promise.all(
      activeTargets.map(async (bot, idx) => {
        const placeholder = newPlaceholders[idx];
        const threadId = `bot-team:${bot.id}`;
        try {
          const [memory, workspaceDir] = await Promise.all([
            api.automationsMemory(bot.id).catch(() => ""),
            api.automationsWorkspace(bot.id).catch(() => bot.projectPath || cleanDir || home),
          ]);
          const cwd = bot.projectPath || workspaceDir || cleanDir || home;
          const resolved = resolveBotThreadModel(bot, catalog, geminiProgram);
          const botContext = buildBotSystemContext({
            bot,
            memory,
            workspaceDir: cwd,
            teammates: bots,
          });
          const perm = bot.permissions.mode === "yolo" ? "yolo" : bot.permissions.mode === "read" ? "read" : "ask";

          if (!store.get(threadId)) {
            store.create({
              id: threadId,
              title: `${bot.name} (Zespół)`,
              cwd,
              projectPath: bot.projectPath || null,
              projectName: bot.projectPath ? baseName(bot.projectPath) : "",
              modelIdx: resolved.modelIdx,
              effort: resolved.effort,
              selectedModel: resolved.selectedModel,
              autoModel: resolved.autoModel,
              autoFailover: bot.autoFailover ?? true,
              account: bot.accountId || undefined,
              botContext,
              perm,
              mirror: false,
            });
          } else {
            await store.configure(threadId, {
              cwd,
              modelIdx: resolved.modelIdx,
              effort: resolved.effort,
              selectedModel: resolved.selectedModel,
              autoModel: resolved.autoModel,
              autoFailover: bot.autoFailover ?? true,
              account: bot.accountId || undefined,
              botContext,
              perm,
            });
          }

          const beforeCount = store.get(threadId)?.chat.turns.length ?? 0;
          const others = activeTargets.filter((b) => b.id !== bot.id).map((b) => b.name);
          const teamPrompt = buildTeamTurnPrompt({
            bot,
            history: historySnapshot,
            userText: text,
            otherTargetNames: others,
          });

          launched.push({
            messageId: placeholder.id,
            botId: bot.id,
            threadId,
            beforeCount,
          });
          void store.send(threadId, teamPrompt);
        } catch (err) {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === placeholder.id
                ? { ...m, status: "error", text: String(err), error: String(err) }
                : m,
            ),
          );
        }
      }),
    );

    if (launched.length) {
      setPending((prev) => [...prev, ...launched]);
    }
  }, [activeTargets, bots, catalog, cleanDir, draft, geminiProgram, home, messages, pending.length, store]);

  const busy = pending.length > 0;

  return (
    <div className="bots-team-pane grow">
      <header className="pane-bar row between bots-main-head">
        <div className="row" style={{ gap: 10, minWidth: 0 }}>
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
            <span className="muted clip" style={{ fontSize: 11.5 }}>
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
              onClick={() => setMessages([])}
            >
              <Trash2 size={12} /> {tr("Wyczyść")}
            </button>
          )}
        </div>
      </header>

      <div className="bots-team-roster">
        <span className="muted" style={{ fontSize: 11.5, marginRight: 2 }}>{tr("Odbiorcy:")}</span>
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
              <AgentAvatar id={bot.avatar || "bot-blob-yellow"} size="xs" />
              <span>@{bot.name}</span>
            </button>
          );
        })}
      </div>

      <div className="bots-dot-scroll grow">
        <div className="content bots-dot-turns">
          {messages.length === 0 ? (
            <div className="bots-dot-empty">
              <div className="bots-team-hero-badge">
                <Users size={20} aria-hidden="true" />
              </div>
              <div className="hero-title" style={{ fontSize: 19 }}>{tr("Zespół botów w jednym miejscu")}</div>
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
                <div key={m.id} className="turn user">
                  <div className="bubble say">
                    <div className="say-text">{m.text}</div>
                  </div>
                  <div className="turn-meta row" style={{ justifyContent: "flex-end", gap: 6 }}>
                    <span className="muted mono" style={{ fontSize: 10.5 }}>{fmtClock(m.createdAt)}</span>
                  </div>
                </div>
              ) : (
                <div key={m.id} className="turn agent bots-team-msg">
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
                      <span className="muted mono" style={{ fontSize: 10.5 }}>{fmtClock(m.createdAt)}</span>
                    </div>
                  </div>
                  <div className="md">
                    {m.status === "running" && !m.text ? (
                      <div className="row muted" style={{ gap: 7, fontSize: 12.5 }}>
                        <Loader2 size={13} className="bots-spin" />
                        <span>{tr("{name} przygotowuje odpowiedź…").replace("{name}", m.botName || "Bot")}</span>
                      </div>
                    ) : (
                      <RichMarkdown text={m.text} />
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
                void sendToTeam();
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
              onClick={() => void sendToTeam()}
            >
              {busy ? <Loader2 size={14} className="bots-spin" /> : <ArrowUp size={15} />}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
