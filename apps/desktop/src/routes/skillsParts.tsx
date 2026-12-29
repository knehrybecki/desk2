import type { ReactNode } from "react";
import { ChevronDown, Globe, KeyRound, SquareTerminal } from "lucide-react";
import { AgentAvatar } from "@/components/AgentAvatar";
import type { MessageKey } from "@/i18n";
import { agentName } from "@/lib/projectView";
import { Switch } from "@/components/ui/switch";
import type { Deed, SharedLink } from "@/lib/skillsShareApi";
import { useT } from "@/state/prefs";

const NAMES: Record<string, string> = { claude: "Claude", agy: "Antigravity", "mistral-vibe": "Vibe", opencode: "OpenCode", grok: "Grok", gemini: "Gemini" };
export const nameOf = (agent: string) => NAMES[agent] ?? agentName(agent);
/** A message of Desk begins with the name of the agent; under that name it is not said again. */
export function underName(agent: string, why: string): string {
  const start = `${nameOf(agent)}: `;
  return why.startsWith(start) ? why.charAt(start.length).toUpperCase() + why.slice(start.length + 1) : why;
}
export const namesOf = (agents: string[]) => agents.map(nameOf).join(", ");

/** A number with its word. English has the same word for `few` and `many`. */
export function useCount() {
  const t = useT();
  return (key: "skills" | "links" | "doneTrouble" | "sessions", n: number, more?: Record<string, string>) => {
    const few = n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14);
    return t(`sks.${key}.${n === 1 ? "one" : few ? "few" : "many"}` as MessageKey, { n, ...more });
  };
}
/** „4 skills and 3 connections”; empty when there is neither. */
export function useBoth() {
  const t = useT();
  const count = useCount();
  return (skills: number, links: number) => {
    const [a, b] = [skills ? count("skills", skills) : "", links ? count("links", links) : ""];
    return a && b ? t("sks.and", { a, b }) : a || b;
  };
}

/** „Others got: a, b. Changed: c. Removed: d.” */
export function useDeedText() {
  const t = useT();
  const list = (names: string[]) => names.slice(0, 3).join(", ") + (names.length > 3 ? ` ${t("sks.andMore", { n: names.length - 3 })}` : "");
  return ({ given, changed, gone }: Pick<Deed, "given" | "changed" | "gone">) =>
    [given.length && t("sks.deedGiven", { names: list(given) }), changed.length && t("sks.deedChanged", { names: list(changed) }), gone.length && t("sks.deedGone", { names: list(gone) })].filter(Boolean).join(" ");
}

/** The switch that needs one consent, and its easy choice about keys. */
export function KeepRow({ on, disabled, onChange }: { on: boolean; disabled?: boolean; onChange: (on: boolean) => void }) {
  const t = useT();
  return <div className="sk-keep"><span className="sk-two"><b>{t("sks.keep")}</b><span>{t("sks.keepHint")}</span></span><Switch label={t("sks.keep")} checked={on} disabled={disabled} onChange={onChange} /></div>;
}

export function Faces({ of }: { of: string[] }) {
  return of.length ? (
    <span className="sk-faces" role="img" title={namesOf(of)} aria-label={namesOf(of)}>{of.map((a) => <AgentAvatar key={a} id={a} size="xs" />)}</span>
  ) : null;
}

export function Place({ link }: { link: SharedLink }) {
  const t = useT();
  return (
    <span className="sk-place">
      {link.program ? <SquareTerminal size={14} aria-hidden /> : <Globe size={14} aria-hidden />}
      <span>{t(link.program ? "sks.program" : "sks.site")} <span className="mono">{link.place}</span></span>
    </span>
  );
}

export function KeyBadge() {
  const t = useT();
  return <span className="badge"><KeyRound size={11} aria-hidden />{t("sks.key")}</span>;
}

export function Fold({ title, sum, children }: { title: string; sum: string; children: ReactNode }) {
  return (
    <details className="sk-fold">
      <summary><ChevronDown size={14} aria-hidden /><b>{title}</b><span className="muted">{sum}</span></summary>
      <div className="sk-fold-in">{children}</div>
    </details>
  );
}
