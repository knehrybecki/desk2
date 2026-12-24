import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { invoke } from "@tauri-apps/api/core";
import { Check, Terminal, Workflow as WorkflowIcon, SlidersHorizontal, Sparkles } from "lucide-react";
import type { Account, AgentInfo } from "@desk2/protocol";
import { AskFirst } from "@/components/AskFirst";
import { Dialog } from "@/components/ui/dialog";
import { AgentAvatar } from "@/components/AgentAvatar";
import { ModelPicker } from "./ModelPicker";
import { api, isTauriRuntime } from "@/lib/api";
import { chooseAuto, routedModel, agentLabel, type SelectedModel } from "@/lib/chatChoices";
import { hasAcpModes, isGenericAcp, supportsTileChat } from "@/lib/tileChat";
import { agentBadge, autoCandidates, launchableAgents, viewFor } from "@/lib/agentCatalog";
import "./rich-chat.css";

export interface LaunchChoice {
  agent: string;
  account: string;
  model?: SelectedModel;
  view: "chat" | "term";
  auto: boolean;
}

const LAST_CHOICE_KEY = "desk-last-choice";

interface LastChoice {
  agent: string;
  account: string;
  model?: SelectedModel;
  view: "chat" | "term";
}

function readLastChoice(): LastChoice | null {
  try {
    const raw = localStorage.getItem(LAST_CHOICE_KEY);
    const v = raw ? (JSON.parse(raw) as LastChoice) : null;
    return v && typeof v.agent === "string" ? v : null;
  } catch {
    return null;
  }
}

export function orderedAgents(agents: AgentInfo[], last: string) {
  return launchableAgents(agents).sort((a, b) => Number(b.id === last) - Number(a.id === last));
}

const AVATAR_AGENTS = new Set(["claude", "codex", "gemini", "opencode", "grok", "mistral-vibe"]);

function AgentIcon({ a }: { a: AgentInfo }) {
  if (AVATAR_AGENTS.has(a.id)) {
    return <AgentAvatar id={a.id} size="xs" />;
  }
  const b = agentBadge(a.id, a.name);
  return (
    <span
      aria-hidden="true"
      className="launcher-badge"
      style={{ background: `hsl(${b.hue} 45% 42%)` }}
    >
      {b.letter}
    </span>
  );
}

export function ChatLauncher({
  path,
  initial,
  agents,
  accounts,
  onLaunch,
  onClose,
  onSettings,
  onTerminal,
  onWorkflow,
}: {
  path: string;
  initial: string;
  agents: AgentInfo[];
  accounts: Account[];
  onLaunch: (choice: LaunchChoice) => Promise<void>;
  onClose: () => void;
  onSettings: () => void;
  onTerminal: () => void;
  onWorkflow: () => void;
}) {
  const [last] = useState(() => {
    try {
      return localStorage.getItem("desk-last-agent") ?? initial;
    } catch {
      return initial;
    }
  });
  const availableAgents = launchableAgents(agents);
  // The last model and profile are remembered, so a new session starts with what the person picked before.
  const [remembered] = useState(() => {
    const v = readLastChoice();
    return v && (v.agent === "auto" || availableAgents.some((a) => a.id === v.agent)) ? v : null;
  });
  const [agent, setAgent] = useState(() => {
    if (remembered) return remembered.agent;
    if (initial === "auto") return "auto";
    if (availableAgents.some((a) => a.id === initial)) return initial;
    return availableAgents[0]?.id ?? initial;
  });
  const [search, setSearch] = useState("");
  const [account, setAccount] = useState(remembered?.account ?? "");
  const [view, setView] = useState<"chat" | "term">(remembered?.view ?? "chat");
  const [model, setModel] = useState<SelectedModel | undefined>(remembered?.model);
  const [picker, setPicker] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  /** The command waits for a yes. */
  const [install, setInstall] = useState<{ agent: string; command: string } | null>(null);

  const limits = useQuery({
    queryKey: ["usage"],
    queryFn: () => api.usage([...agents.filter((a) => supportsTileChat(a.id)).map((a) => a.id), "agy"]),
    staleTime: 30_000,
    refetchInterval: 60_000,
  });

  const current = agents.find((a) => a.id === agent);
  const exhausted = (id: string) =>
    limits.data?.some(
      (u) =>
        u.agent === (id === "gemini" && agents.find((a) => a.id === id)?.command === "agy" ? "agy" : id) &&
        u.windows.some((w) => w.usedPercent >= 99.5),
    );

  const filteredAgents = orderedAgents(agents, last).filter((a) =>
    (a.id + " " + agentLabel(a.id, a.installed ? a.command : undefined, a.name))
      .toLowerCase()
      .includes(search.toLowerCase()),
  );
  const showAuto = !search || "auto".includes(search.toLowerCase());
  const selectableIds = [...(showAuto ? ["auto"] : []), ...filteredAgents.map((a) => a.id)];

  const canLaunch = !busy && (agent === "auto" || Boolean(current?.installed)) && !exhausted(agent);

  const selectAgent = (id: string) => {
    setAgent(id);
    setInstall(null);
    setAccount("");
    setModel(undefined);
    if (id !== "auto" && (!supportsTileChat(id) || id === "opencode")) setView("term");
  };

  const launch = async () => {
    if (!canLaunch) return;
    setBusy(true);
    setError("");
    try {
      let choice: LaunchChoice = { agent, account, model, view, auto: agent === "auto" };
      if (agent === "auto") {
        const d = await chooseAuto(invoke, "", autoCandidates(agents));
        const id = d.agent === "agy" ? "gemini" : d.agent;
        const resolvedModel = routedModel(d);
        if (view === "term" && resolvedModel.program && agents.find((a) => a.id === id)?.command !== resolvedModel.program) {
          throw new Error("Wybrany runtime Auto nie odpowiada temu terminalowi. Otwórz Chat albo wybierz agenta ręcznie.");
        }
        choice = {
          agent: id,
          account: d.agent === "agy" ? "gemini-default" : d.accountId,
          view: viewFor({ id }, view),
          auto: false,
          model: resolvedModel,
        };
      }
      await onLaunch(choice);
      try {
        localStorage.setItem("desk-last-agent", choice.agent);
        // Auto resolves to a concrete agent per launch; remember "auto" itself, not its pick.
        const picked: LastChoice = agent === "auto"
          ? { agent: "auto", account: "", view }
          : { agent, account, model, view };
        localStorage.setItem(LAST_CHOICE_KEY, JSON.stringify(picked));
      } catch {}
      onClose();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const maintenance = async () => {
    setError("");
    try {
      if (!isTauriRuntime()) throw new Error("Instalacja CLI jest dostępna tylko w aplikacji.");
      const command = await invoke<string>("agent_cli_command", { agent });
      setInstall({ agent, command });
    } catch (e) {
      setError(String(e));
    }
  };

  const runInstaller = async (command: string) => {
    setInstall(null);
    try {
      const slug = await api.openSession(path, "shell", Math.floor(Date.now() / 1000), undefined, undefined, false, undefined, "term");
      await api.typeIntoSession(slug, command);
    } catch (e) {
      setError(String(e));
    }
  };

  const handleKey = (e: React.KeyboardEvent) => {
    if (picker) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (!selectableIds.length) return;
      e.preventDefault();
      const idx = selectableIds.indexOf(agent);
      const next = Math.max(0, Math.min(selectableIds.length - 1, (idx < 0 ? 0 : idx) + (e.key === "ArrowDown" ? 1 : -1)));
      selectAgent(selectableIds[next]);
      return;
    }
    if (e.key === "Enter" && !e.shiftKey && canLaunch) {
      const target = e.target as HTMLElement | null;
      if (target?.tagName !== "BUTTON" && target?.tagName !== "SELECT") {
        e.preventDefault();
        void launch();
      }
    }
  };

  return (
    <Dialog
      label="Nowa karta"
      onClose={() => {
        if (!busy) onClose();
      }}
      className="chat-launcher"
      style={{ width: 500, maxWidth: "calc(100vw - 32px)" }}
    >
      <div className="stack" style={{ gap: 12 }} onKeyDown={handleKey}>
        <header className="between">
          <h2 className="subheading">Nowa karta</h2>
          <button type="button" className="icon-btn" aria-label="Zamknij" disabled={busy} onClick={onClose}>
            ×
          </button>
        </header>

        <input
          autoFocus
          type="search"
          className="field"
          aria-label="Szukaj agenta"
          placeholder="Szukaj agenta…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />

        <div className="launcher-quick">
          <button type="button" className="btn-ghost btn-sm" onClick={onTerminal}>
            <Terminal size={13} aria-hidden="true" /> Terminal
          </button>
          <button type="button" className="btn-ghost btn-sm" onClick={onWorkflow}>
            <WorkflowIcon size={13} aria-hidden="true" /> Workflow
          </button>
          <button type="button" className="btn-ghost btn-sm" onClick={onSettings}>
            <SlidersHorizontal size={13} aria-hidden="true" /> Ustawienia agentów
          </button>
        </div>

        <div role="listbox" aria-label="Agenci" className="launcher-agents">
          {showAuto && (
            <button
              type="button"
              className={`choice launcher-row${agent === "auto" ? " is-selected" : ""}`}
              role="option"
              aria-selected={agent === "auto"}
              onClick={() => selectAgent("auto")}
            >
              <span className="launcher-auto-icon" aria-hidden="true">
                <Sparkles size={13} />
              </span>
              <span className="choice-main">
                <span className="choice-title">Auto</span>
                <small className="choice-sub">Reguły i dostępne limity</small>
              </span>
              {agent === "auto" && <Check size={14} className="choice-check" aria-hidden="true" />}
            </button>
          )}

          {filteredAgents.map((a) => {
            const isExhausted = exhausted(a.id);
            const isSelected = agent === a.id;
            return (
              <button
                type="button"
                className={`choice launcher-row${isSelected ? " is-selected" : ""}`}
                role="option"
                key={a.id}
                aria-selected={isSelected}
                disabled={isExhausted}
                onClick={() => selectAgent(a.id)}
              >
                <AgentIcon a={a} />
                <span className="choice-main">
                  <span className="choice-title clip">
                    {agentLabel(a.id, a.installed ? a.command : undefined, a.name)}
                    {a.id === last ? <span className="muted"> · ostatnio używany</span> : null}
                  </span>
                  <small className={`choice-sub ${!isExhausted ? "t-emerald" : ""}`}>
                    {isExhausted
                      ? "Limit wykorzystany"
                      : a.acp
                        ? "CLI dostępne · ACP"
                        : "CLI dostępne"}
                  </small>
                </span>
                {isSelected && <Check size={14} className="choice-check" aria-hidden="true" />}
              </button>
            );
          })}
        </div>

        <div className="launcher-controls">
          <label className="lbl grow">
            Konto
            <select
              className="field"
              value={account}
              onChange={(e) => {
                setAccount(e.target.value);
                setModel(undefined);
              }}
              disabled={agent === "auto" || current?.command === "agy"}
            >
              <option value="">
                {current?.command === "agy" ? "Konto zalogowane w Antigravity" : "Domyślne konto"}
              </option>
              {accounts
                .filter((a) => a.agent === agent)
                .map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
            </select>
          </label>

          <div className="stack" style={{ gap: 6 }}>
            <span className="lbl">Tryb</span>
            <div className="seg" role="group" aria-label="Tryb karty">
              <button
                type="button"
                aria-pressed={view === "chat"}
                disabled={agent !== "auto" && (!supportsTileChat(agent) || agent === "opencode")}
                onClick={() => setView("chat")}
              >
                Chat
              </button>
              <button type="button" aria-pressed={view === "term"} onClick={() => setView("term")}>
                CLI
              </button>
            </div>
          </div>
        </div>

        {supportsTileChat(agent) && agent !== "opencode" && (!isGenericAcp(agent) || hasAcpModes(agent)) && (
          <button
            type="button"
            disabled={!current?.installed}
            className="btn-ghost launcher-model-btn"
            onClick={() => setPicker((v) => !v)}
          >
            <span>
              Model: <strong>{model?.name ?? "domyślny CLI"}</strong>
              {model?.effort ? ` · ${model.effort}` : ""}
            </span>
            <span className="muted">Zmień ▾</span>
          </button>
        )}

        {agent === "gemini" && (
          <p className="caption muted" style={{ margin: 0 }}>
            Antigravity udostępnia pełną pulę modeli swojego konta. Gemini CLI jest używane tylko wtedy, gdy Antigravity nie jest zainstalowane.
          </p>
        )}

        {current?.builtin && current.installed && (
          <div className="row" style={{ gap: 8 }}>
            <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={() => void maintenance()}>
              Zaktualizuj CLI
            </button>
          </div>
        )}

        {/* Another agent chosen meanwhile: the question was about this one. */}
        {install?.agent === agent && (
          <AskFirst
            label="Zaktualizuj CLI"
            question={<>Uruchomić oficjalny instalator CLI w nowym terminalu? <code className="mono">{install.command}</code></>}
            yes="Uruchom"
            onYes={() => void runInstaller(install.command)}
            onNo={() => setInstall(null)}
          />
        )}

        {picker && supportsTileChat(agent) && (!isGenericAcp(agent) || hasAcpModes(agent)) && (
          <ModelPicker
            cwd={path}
            account={account}
            agent={agent}
            selected={model}
            allowAuto={false}
            onPick={(m) => {
              if (m) setModel(m);
            }}
            onClose={() => setPicker(false)}
          />
        )}

        {error && (
          <p className="caption t-rose" role="alert" style={{ margin: 0 }}>
            {error}
          </p>
        )}

        <footer className="launcher-foot">
          <button type="button" className="btn-ghost" disabled={busy} onClick={onClose}>
            Anuluj
          </button>
          <button type="button" className="btn-primary" disabled={!canLaunch} onClick={() => void launch()}>
            {busy ? "Otwieranie…" : "Otwórz"}
          </button>
        </footer>
      </div>
    </Dialog>
  );
}
