import { useState } from "react";
import { BookOpen, CircleOff, CodeXml, Info, List, PanelRight, Pin, ShieldCheck } from "lucide-react";
import { AgentAvatar, Button, Seg } from "@desk2/ui";
import { useTr } from "@/dc/useTr";
import { categoryWord, type MemoryHandle } from "@/lib/projectMemory";
import { MemoryState } from "./memoryParts";
import "./memory.css";

/** The four agents and the way the text goes into each of them (`send_for_turn` in chat.rs). */
const AGENTS = [
  { id: "claude", word: "Claude", name: "Claude Code", way: "stream-json · message.content" },
  { id: "codex", word: "Codex", name: "Codex", way: "app-server · turn/start" },
  { id: "agy", word: "Antigravity", name: "Antigravity", way: "ACP · session/prompt" },
  { id: "mistral-vibe", word: "Vibe", name: "Mistral Vibe", way: "ACP · session/prompt" },
] as const;

/** "Co dostają agenci": the block exactly as the core makes it. */
export function MemoryPreview({ handle, onPanel }: { handle: MemoryHandle; onPanel: () => void }) {
  const tr = useTr();
  const [agent, setAgent] = useState<(typeof AGENTS)[number]["id"]>("claude");
  const [raw, setRaw] = useState(false);
  const { memory } = handle;
  const { name, way } = AGENTS.find((a) => a.id === agent)!;
  const facts = memory?.enabled ? memory.facts : [];
  return (
    <section className="mem-preview" aria-label={tr("Co dostają agenci")}>
      <div className="mem-preview-in">
        <div className="mem-row">
          <h1>{tr("Co dostają agenci")}</h1>
          <Button className="mem-open" onClick={onPanel}><PanelRight size={14} aria-hidden="true" />{tr("Pamięć")}</Button>
        </div>
        <p>{tr(memory && !memory.enabled ? "Przekazywanie pamięci jest wyłączone dla wszystkich agentów." : "Desk dołącza te same fakty do pierwszej wiadomości i do kolejnej po zmianie pamięci.")}</p>
        <Seg
          className="mem-agents"
          label={tr("Podgląd dla agenta")}
          value={agent}
          onChange={setAgent}
          options={AGENTS.map((a) => ({ id: a.id, label: <><AgentAvatar id={a.id} size="xs" />{a.word}</> }))}
        />
        <article className="mem-sheet">
          <header className="mem-row">
            <div className="mem-sheet-name"><h3>{name}</h3><small>{way}</small></div>
            <Button disabled={!facts.length} onClick={() => setRaw(!raw)}>
              {raw ? <List size={14} aria-hidden="true" /> : <CodeXml size={14} aria-hidden="true" />}{tr(raw ? "Lista" : "Dokładny tekst")}
            </Button>
          </header>
          {!memory ? (
            <MemoryState icon={<Info size={24} />} title={tr("Brak podglądu")} text={tr("Desk czeka na odczyt pamięci.")} />
          ) : !memory.enabled ? (
            <MemoryState icon={<CircleOff size={24} />} title={tr("Przekazywanie wyłączone")} text={tr("Wcześniejsze wiadomości zostają w historii.")} />
          ) : !facts.length ? (
            <MemoryState icon={<BookOpen size={24} />} title={tr("Bez dodatkowego kontekstu")} text={tr("Tu zobaczysz pierwszy zapisany fakt.")} />
          ) : raw ? (
            <pre>{memory.text}</pre>
          ) : (
            <ol>
              {facts.map((f) => (
                <li key={f.id}>
                  <span className="mem-kind" data-pinned={f.pinned || undefined}>{f.pinned && <Pin size={14} aria-label={tr("Przypięte")} />}{tr(categoryWord(f.category))}</span>
                  <span>{f.text}</span>
                </li>
              ))}
            </ol>
          )}
          <footer className="mem-row"><span>{tr("Fakty")}: {facts.length}</span><span>{memory?.enabled ? memory.bytes : 0} B</span></footer>
        </article>
        <p className="mem-note"><ShieldCheck size={14} aria-hidden="true" />{tr("Propozycje czekają na Twoją zgodę. Źródła i prywatne notatki sesji zostają w Desku.")}</p>
      </div>
    </section>
  );
}
