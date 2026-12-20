import { isBrowserPreview } from "@/lib/runtime";
import { useDesk } from "@/state/deskContext";
import { Fragment, useEffect, useState, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { SCREEN_ROUTE, type Screen } from "@/lib/nav";
import type { MessageKey } from "@/i18n";
import { useT } from "@/state/prefs";
import { useToast } from "@/components/ui/toast";
import * as I from "@/components/icons";

// Static demo data copied from Start.dc.html. Real data arrives in later stages.
const SHOP_LINES = [
  "Testy koszyka · 12/24", "Testy koszyka · 19/24", "Koszyk · 24/24 poprawne",
  "Sprawdzam zmiany w koszyku", "Buduję podgląd sklepu", "Podgląd · localhost:5173",
];
const QUOTA = [
  { name: "Claude #1", agent: "claude", value: 74, tone: "amber", note: "1 h 42 min" },
  { name: "Claude #2", agent: "claude", value: 12, tone: "emerald", note: "3 h 18 min" },
  { name: "Codex", agent: "codex", value: 31, tone: "accent", note: "2 h 15 min" },
  { name: "Grok 4", agent: "grok", value: (4.2 / 50) * 100, tone: "agent-grok", note: "$4,20 / $50" },
];
const TASKS = [
  { source: "GitHub #212", badge: "", n: 1, branch: "feat/restore-cart" },
  { source: "Linear DESK-41", badge: "badge--grok", n: 2, branch: "feat/preview-shortcut" },
  { source: "CRM #1874", badge: "badge--emerald", n: 3, branch: "feat/invoice-history" },
  { source: "GitHub #216", badge: "", n: 4, branch: "feat/map-tiles" },
];
const THREADS = [
  { id: "claude", agent: "Claude", n: 1, project: "acme-crm", time: "21:38" },
  { id: "codex", agent: "Codex", n: 2, project: "shop-frontend", time: "20:52" },
  { id: "gemini", agent: "Gemini", n: 3, project: "planner", time: "18:14" },
];

type Decision = "waiting" | "approved" | "rejected";

/** Fills {name} slots in a translated sentence with React nodes. */
function rich(text: string, slots: Record<string, ReactNode>): ReactNode[] {
  return text.split(/(\{\w+\})/g).map((part, i) => {
    const m = /^\{(\w+)\}$/.exec(part);
    return <Fragment key={i}>{m && m[1] in slots ? slots[m[1]] : part}</Fragment>;
  });
}

const reducedMotion = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

function PreviewStartView() {
  const t = useT();
  const toast = useToast();
  const navigate = useNavigate();
  const [decision, setDecision] = useState<Decision>("waiting");
  const [line, setLine] = useState(0);

  useEffect(() => {
    if (reducedMotion()) {
      setLine(SHOP_LINES.length - 1);
      return;
    }
    const id = window.setInterval(() => setLine((l) => (l + 1) % SHOP_LINES.length), 4000);
    return () => window.clearInterval(id);
  }, []);

  const go = (s: Screen) => void navigate({ to: SCREEN_ROUTE[s] });
  const waiting = decision === "waiting";
  const approved = decision === "approved";
  const approvalColor = waiting ? "var(--amber)" : "var(--emerald)";

  const projects = [
    { name: "acme-crm", branch: "feat/session-auth", status: waiting ? "czeka" : approved ? "pracuje" : "bezczynny",
      fact: waiting ? t("start.fact.waiting") : approved ? t("start.fact.approved") : t("start.fact.rejected"),
      samples: [22, 20, 20, 15, 19, 10, 7, 13, 9, 17, 8, 7, 14, 13, 13, 13] },
    { name: "shop-frontend", branch: "fix/cart-sync", status: "pracuje", fact: SHOP_LINES[line],
      samples: [20, 16, 19, 21, 11, 14, 7, 10, 18, 14, 10, 11, 6, 9, 12, 5 + line] },
    { name: "planner", branch: "feat/render", status: "pracuje", fact: t("start.fact.render"),
      samples: [22, 19, 19, 12, 17, 20, 18, 14, 16, 7, 12, 14, 7, 11, 6, 4] },
    { name: "desk_2.0", branch: "main", status: "bezczynny", fact: t("start.fact.lastCommit"),
      samples: [20, 20, 16, 20, 20, 19, 19, 19, 16, 19, 19, 19, 19, 19, 19, 19] },
  ].map((p) => {
    const points = p.samples.map((y, i) => `${3 + 6 * i},${y}`).join(" ");
    const idle = p.status === "bezczynny";
    const label = p.status === "czeka" ? t("start.st.waiting") : idle ? t("start.st.idle") : t("start.st.working");
    return {
      ...p, points, label, end: p.samples[p.samples.length - 1], area: `3,27 ${points} 93,27`,
      detail: `${p.name} · ${p.branch} · ${p.fact}`, dot: idle ? "dot" : "dot live-dot",
      color: idle ? "var(--fg-muted)" : p.status === "czeka" ? "var(--amber)" : "var(--emerald)",
    };
  });

  const timeline = [
    { time: "08:30", n: 1, state: t("start.tl.done"), color: "var(--emerald)", badge: "badge--emerald", dot: "" },
    { time: "14:00", n: 2, state: t("start.tl.live"), color: "var(--accent)", badge: "badge--accent", dot: "live-dot" },
    { time: "02:00", n: 3, state: t("start.tl.queued"), color: "var(--fg-subtle)", badge: "", dot: "" },
  ];
  const agents = [
    { id: "claude", name: "Claude", live: true },
    { id: "codex", name: "Codex", live: true },
    { id: "grok", name: "Grok 4", live: approved },
    { id: "gemini", name: "Gemini", live: true },
  ];

  const summary = waiting ? t("start.summary") : approved ? t("start.summaryApproved") : t("start.summaryRejected");

  return (
    <div className="scr stage-bg desk-start">
      <div className="page">
        <header className="page-head">
          <div>
            <h1 className="display hero-title">{t("start.greeting")}</h1>
            <p className="body muted" aria-live="polite">{summary}</p>
          </div>
          <div className="row wrap">
            <button type="button" className="btn-ghost" style={{ background: "var(--elevated-2)" }} onClick={() => { toast(t("start.toastNewProject")); go("sesje"); }}>
              <I.IconPlus width={15} height={15} />{t("start.newProject")}
            </button>
            <button type="button" className="btn-ghost" onClick={() => go("rozmowa")}>
              <I.IconChat width={15} height={15} />{t("start.chat")}
            </button>
            <button type="button" className="btn-ghost" onClick={() => go("workflow")}>
              <I.IconWorkflowSmall width={15} height={15} />{t("start.runWorkflow")}
            </button>
          </div>
        </header>

        <div className="home-grid stagger">
          {(waiting || approved) && (
            <section className={`card approval live-border ${waiting ? "amber-glow is-amber" : "surface is-emerald"}`} data-approved={approved}>
              <div className="stack" style={{ gap: 15 }}>
                <div className="row wrap" style={{ gap: 14 }}>
                  <span className="overline row" style={{ color: approvalColor }}>
                    <span className="dot dot--lg live-dot" style={{ background: approvalColor }} />
                    {waiting ? t("start.waitingLabel") : t("start.progressLabel")}
                  </span>
                  {waiting && (
                    <span className="badge"><I.IconPhoneSmall width={12} height={12} />{t("start.sentToPhone")}</span>
                  )}
                </div>
                <div className="stack" style={{ gap: 6 }} aria-live="polite">
                  {waiting && (
                    <>
                      <h2 className="heading">{t("start.approvalTitle")}</h2>
                      <p className="body">
                        {rich(t("start.approvalText"), {
                          claude: <strong>Claude</strong>, codex: <strong>Codex</strong>, grok: <strong>Grok</strong>,
                          auth: <code>auth.ts</code>, session: <code>session.ts</code>,
                        })}
                      </p>
                    </>
                  )}
                  {approved && (
                    <>
                      <h2 className="heading t-emerald pop-in">{t("start.approvalApprovedTitle")}</h2>
                      <p className="body">{rich(t("start.approvalApprovedText"), { claude: <strong>Claude</strong> })}</p>
                    </>
                  )}
                </div>
                <div className="row wrap" style={{ paddingTop: 2 }}>
                  {waiting && (
                    <button type="button" className="btn-primary" onClick={() => { setDecision("approved"); toast(t("start.toastApproved")); }}>
                      <I.IconCheck width={16} height={16} />{t("start.approve")}
                    </button>
                  )}
                  <button type="button" className="btn-ghost" onClick={() => go("workflow")}>{t("start.showBus")}</button>
                  <button type="button" className="btn-ghost" onClick={() => go("przeglad")}>{t("start.review")}</button>
                  {waiting && (
                    <button type="button" className="btn-ghost btn-sm quiet" onClick={() => { setDecision("rejected"); toast(t("start.toastRejected")); }}>
                      {t("start.reject")}
                    </button>
                  )}
                </div>
              </div>
              <div className="handoff">
                <div className="person lead">
                  <span className="av av--lg av--claude" aria-hidden="true" />
                  <strong>Claude</strong>
                </div>
                <svg className="paths" viewBox="0 0 160 100" preserveAspectRatio="none" fill="none" stroke={approvalColor} strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path opacity=".2" d="M9 50H58C95 50 72 13 111 13H149M58 50C95 50 72 87 111 87H149" />
                  <path className="edge-flow" d="M9 50H58C95 50 72 13 111 13H149M58 50C95 50 72 87 111 87H149" />
                  <path d="m143 8 6 5-6 5m0 64 6 5-6 5" />
                </svg>
                <div className="stack targets">
                  <div className="person">
                    <span className="av av--md av--codex" data-live={approved} aria-hidden="true" />
                    <div><strong>Codex</strong><div className="muted caption">Testy</div></div>
                  </div>
                  <div className="person">
                    <span className="av av--md av--grok" data-live={approved} aria-hidden="true" />
                    <div><strong>Grok 4</strong><div className="muted caption">Audyt</div></div>
                  </div>
                </div>
              </div>
            </section>
          )}

          <section className="wide surface card stack panel">
            <div className="between">
              <h2 className="subheading">{t("start.live")}</h2>
              <button type="button" className="jump" onClick={() => go("sesje")}>{t("start.allSessions")} <span aria-hidden="true">→</span></button>
            </div>
            <div className="list stagger">
              {projects.map((pr) => (
                <button key={pr.name} type="button" className="project" onClick={() => go("sesje")} title={pr.detail}>
                  <span>
                    <span className="ui-strong">{pr.name}</span>
                    <span className="branch-line mono-caption muted"><I.IconBranch width={12} height={12} />{pr.branch}</span>
                  </span>
                  <span className="mono-caption muted fact truncate">{pr.fact}</span>
                  <svg className="spark" viewBox="0 0 96 28" fill="none" stroke={pr.color} strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <polygon points={pr.area} stroke="none" fill={pr.color} opacity=".075" />
                    <polyline points={pr.points} />
                    <circle cx="93" cy={pr.end} r="2" fill={pr.color} stroke="none" />
                  </svg>
                  <span className="state" style={{ color: pr.color }}>
                    <span className={pr.dot} style={{ background: pr.color }} />{pr.label}
                  </span>
                </button>
              ))}
            </div>
          </section>

          <button type="button" className="narrow surface card stack panel limits lift" onClick={() => go("konta")}>
            <span className="between">
              <span className="subheading">{t("start.limits")}</span>
              <span className="jump">{t("start.manageAccounts")} <span aria-hidden="true">→</span></span>
            </span>
            <span className="gauge-grid stagger">
              {QUOTA.map((q) => {
                const color = `var(--${q.tone})`;
                const hint = q.name + (q.agent === "grok" ? ` · ${t("start.q.monthly", { t: q.note })}` : ` · ${t("start.q.reset", { t: q.note })}`);
                return (
                  <span key={q.name} className="gauge" title={hint}>
                    <span className="ring">
                      <svg viewBox="0 0 60 60" aria-hidden="true">
                        <circle className="track" cx="30" cy="30" r="24" />
                        <circle className="value" cx="30" cy="30" r="24" style={{ stroke: color, strokeDashoffset: (150.8 * (1 - q.value / 100)).toFixed(2) }} />
                      </svg>
                      <span style={{ color }}>{Math.round(q.value)}%</span>
                    </span>
                    <span className="stack">
                      <span className="row ui-strong"><span className={`av av--xs av--${q.agent}`} aria-hidden="true" />{q.name}</span>
                      <span className="row muted mono-caption">
                        {q.agent !== "grok" && <I.IconRefresh width={12} height={12} />}
                        {q.note}
                      </span>
                    </span>
                  </span>
                );
              })}
            </span>
          </button>

          <section className="wide surface card panel stack">
            <div className="between"><h2 className="subheading">{t("start.tasks")}</h2><span className="caption muted">{t("start.tasksSources")}</span></div>
            <div className="list stagger">
              {TASKS.map((task) => (
                <div key={task.n} className="task">
                  <span className={`badge badge--square mono ${task.badge}`}>{task.source}</span>
                  <span>{t(`start.task.${task.n}` as MessageKey)}</span>
                  <button type="button" className="btn-ghost btn-sm" title={task.branch} onClick={() => { toast(t("start.toastWorktree", { b: task.branch })); go("sesje"); }}>
                    <I.IconWorktree width={13} height={13} />{t("start.openWorktree")}
                  </button>
                </div>
              ))}
            </div>
          </section>

          <section className="narrow surface card panel stack">
            <h2 className="subheading">{t("start.automations")}</h2>
            <div className="timeline stagger">
              {timeline.map((e) => (
                <div key={e.n}>
                  <span className={`tl-dot ${e.dot}`} aria-hidden="true" style={{ background: e.color }} />
                  <span className="mono-caption muted">{e.time}</span>
                  <span className="grow">{t(`start.tl.${e.n}` as MessageKey)}</span>
                  <span className={`badge ${e.badge}`}>{e.state}</span>
                </div>
              ))}
            </div>
            <button type="button" className="jump" style={{ alignSelf: "flex-start", marginTop: 10 }} onClick={() => go("automaty")}>
              {t("start.allAutomations")} <span aria-hidden="true">→</span>
            </button>
          </section>

          <section className="wide surface card panel stack">
            <h2 className="subheading">{t("start.fleet")}</h2>
            <div className="fleet stagger">
              {agents.map((a) => (
                <button key={a.id} type="button" className="member tile lift" onClick={() => go("konta")}>
                  <span className={`av av--md av--${a.id}`} data-live={a.live} aria-hidden="true" />
                  <span className="ui-strong">{a.name}</span>
                  <span className="caption muted">{t(`start.agent.${a.id}` as MessageKey)}</span>
                </button>
              ))}
              <button type="button" className="member tile lift" onClick={() => go("skille")}>
                <span className="skill-icon"><I.IconLayers width={24} height={24} /></span>
                <span className="ui-strong">{t("start.skills")}</span>
                <span className="caption muted">{t("start.skillsSub")}</span>
              </button>
            </div>
          </section>

          <section className="narrow surface card panel stack">
            <h2 className="subheading">{t("start.threads")}</h2>
            <div className="list stagger">
              {THREADS.map((c) => (
                <button key={c.n} type="button" className="row thread" onClick={() => go("rozmowa")}>
                  <span className={`av av--sm av--${c.id}`} aria-hidden="true" />
                  <span className="grow">
                    <span className="ui-strong truncate">{t(`start.thread.${c.n}` as MessageKey)}</span>
                    <span className="caption muted">{c.agent} · <span className="mono">{c.project}</span></span>
                  </span>
                  <span className="mono-caption muted">{c.time}</span>
                </button>
              ))}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}


/** The preview retains the mockup; native never constructs its sample view model. */
export function StartView() {
  return isBrowserPreview() ? <PreviewStartView /> : <NativeStartView />;
}

function NativeStartView() {
  const desk = useDesk();
  return <NativeStartContent onNewProject={() => desk.setNewProjectOpen(true)} />;
}

export function NativeStartContent({ onNewProject }: { onNewProject: () => void }) {
  const t = useT();
  const navigate = useNavigate();
  const go = (screen: Screen) => void navigate({ to: SCREEN_ROUTE[screen] });
  const cards: [MessageKey, MessageKey, Screen, string][] = [
    ["start.waitingLabel", "native.approval", "sesje", "approval"],
    ["start.live", "native.projects", "sesje", "wide"],
    ["start.limits", "native.quotas", "konta", "narrow"],
    ["start.tasks", "native.tasks", "sesje", "wide"],
    ["start.automations", "native.automations", "automaty", "narrow"],
    ["start.fleet", "native.fleet", "opcje", "wide"],
    ["start.threads", "native.threads", "rozmowa", "narrow"],
  ];
  return <div className="scr stage-bg desk-start"><div className="page">
    <header className="page-head">
      <div><h1 className="display hero-title">{t("nav.start")}</h1><p className="body muted">{t("native.summary")}</p></div>
      <div className="row wrap">
        <button type="button" className="btn-ghost" style={{ background: "var(--elevated-2)" }} onClick={onNewProject}><I.IconPlus width={15} height={15} />{t("start.newProject")}</button>
        <button type="button" className="btn-ghost" onClick={() => go("rozmowa")}><I.IconChat width={15} height={15} />{t("start.chat")}</button>
        <button type="button" className="btn-ghost" onClick={() => go("workflow")}><I.IconWorkflowSmall width={15} height={15} />{t("start.runWorkflow")}</button>
      </div>
    </header>
    <div className="home-grid stagger">{cards.map(([heading, empty, screen, size]) =>
      <section key={heading} className={`${size} surface card panel stack`}>
        <div className="between"><h2 className="subheading">{t(heading)}</h2><button type="button" className="jump" onClick={() => go(screen)}>{t("common.show")} →</button></div>
        <p className="body muted">{t(empty)}</p>
      </section>)}
    </div>
  </div></div>;
}
