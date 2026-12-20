import type { ChatPermission } from "@desk2/protocol";
import { DCLogic } from "@/dc/logic";
import type { Vals } from "@/dc/render";
import { CHAT_EFFORTS, CHAT_MODELS, CHAT_PERMS } from "@/lib/chatCatalog";
import {
  approvalSummary,
  contextPercent,
  describeTool,
  summarizeTools,
  turnDiffs,
  workedLabel,
  type AgentTurn,
  type Block,
  type ToolKind,
} from "@/lib/chatModel";
import type { PickedAttachment, Thread, ThreadMeta } from "@/lib/chatStore";

export interface ChatPaneProps {
  thread: Thread;
  /** Project files for the @ menu and installed skills for the / menu. */
  files: string[];
  skills: string[];
  mcp: { id: string; name: string }[];
  projects: { path: string; name: string }[];
  /** Folder of clean conversations (shown as a choice in the folder menu). */
  cleanDir: string;
  branch: string | null;
  /** In a Sesje tile the approval bar is the frame's, not the turn's. */
  tile: boolean;
  actions: {
    send: (text: string, attachments: PickedAttachment[]) => void;
    interrupt: () => void;
    answer: (id: string, allow: boolean, always: boolean) => void;
    configure: (patch: Partial<Pick<ThreadMeta, "modelIdx" | "effort" | "perm">>) => boolean;
    setFolder: (path: string | null) => void;
    pickFiles: () => Promise<PickedAttachment[]>;
    openFolder: () => void;
    workflow: () => void;
  };
  tr: (text: string, vars?: Record<string, string | number>) => string;
  toast: (text: string) => void;
}

const D = {
  chevUp: "m18 15-6-6-6 6",
  chevDown: "m6 9 6 6 6-6",
  chevRight: "m9 6 6 6-6 6",
  read: "M12 6C8 3 5 4 2 4v14c3 0 6-1 10 2 4-3 7-2 10-2V4c-3 0-6-1-10 2v14",
  edit: "m15 5 4 4M4 20l5-1L21 7a2 2 0 0 0 0-3l-1-1a2 2 0 0 0-3 0L5 15z",
  skill: "M10 3c0 6 3 9 8 9-5 0-8 3-8 9 0-6-3-9-8-9 5 0 8-3 8-9zM19 2v6M16 5h6",
  mcp: "m12 6 6 6M15 9l4-4M9 10l5 5-4 4a3.54 3.54 0 0 1-5-5zM5 19l-3 3M7 12l-2-2M12 17l2 2M11 5l1-1a5.66 5.66 0 0 1 8 8l-1 1",
  shell: "m4 5 7 7-7 7M12 19h8",
  task: "M12 5v14M5 12h14",
  shield: "M12 3 5 6v5c0 4.5 3 8.3 7 10 4-1.7 7-5.5 7-10V6z",
  other: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6",
};

const ICON: Record<ToolKind, string> = { read: D.read, edit: D.edit, skill: D.skill, mcp: D.mcp, shell: D.shell, task: D.task, other: D.other };

const hhmm = (ms: number) => {
  const d = new Date(ms);
  return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
};
const base = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;
const plural = (n: number, one: string, few: string, many: string) => (n === 1 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? few : many);
const MENTION = /(^|\s)([@/])([^\s]*)$/;

function polishPrompt(text: string): string {
  let clean = text.trim().replace(/\s+/g, " ").replace(/^(hej|proszę|weź)[, ]+/i, "").replace(/\s+([.,!?])/g, "$1");
  if (!clean) return "Sprawdź ostatnie zmiany, opisz możliwe ryzyko i zaproponuj testy weryfikujące poprawkę.";
  clean = clean.replace(/^zrób testy/i, "Przygotuj testy").replace(/^ogarnij/i, "Przeanalizuj");
  clean = clean.charAt(0).toUpperCase() + clean.slice(1);
  if (!/[.!?]$/.test(clean)) clean += ".";
  return clean + " " + (/test/i.test(clean) ? "Uwzględnij przypadki brzegowe i podaj polecenie uruchomienia testów." : "Opisz krótko proponowane kroki i sposób weryfikacji wyniku.");
}

const hasWorkBlock = (blocks: Block[]): boolean => blocks.some((b) => b.kind === "tool" || b.kind === "subagent" || b.kind === "permission");
const textOf = (blocks: Block[]) => blocks.filter((b) => b.kind === "text").map((b) => (b as { text: string }).text).join("\n\n");
const subText = (b: Extract<Block, { kind: "subagent" }>): string => textOf(b.children);

interface PaneState {
  drafts: Record<string, string>;
  attachments: Record<string, PickedAttachment[]>;
  menu: string;
  work: Record<string, boolean>;
  sub: Record<string, boolean>;
  toolOpen: Record<string, boolean>;
  askOpen: Record<string, boolean>;
  mcpOff: Record<string, boolean>;
  listening: boolean;
  tick: number;
}

/** Rozmowa.dc.html conversation (history + composer) on a real chat thread. */
export class Component extends DCLogic<ChatPaneProps, PaneState> {
  private timer: number | undefined;
  private mic: number | undefined;

  constructor(props: ChatPaneProps) {
    super(props);
    this.state = { drafts: {}, attachments: {}, menu: "", work: {}, sub: {}, toolOpen: {}, askOpen: {}, mcpOff: {}, listening: false, tick: 0 };
  }

  private outside = (e: MouseEvent) => {
    if (this.state.menu && !(e.target as HTMLElement).closest?.("[data-popup]")) this.setState({ menu: "" });
  };

  componentDidMount() {
    document.addEventListener("mousedown", this.outside);
    this.timer = window.setInterval(() => {
      if (this.props.thread.chat.busy) this.setState({ tick: Date.now() });
    }, 1000);
  }
  componentWillUnmount() {
    document.removeEventListener("mousedown", this.outside);
    window.clearInterval(this.timer);
    window.clearTimeout(this.mic);
  }

  private get id() {
    return this.props.thread.meta.id;
  }
  private get draft() {
    return this.state.drafts[this.id] ?? "";
  }
  private setDraft(v: string, extra: Partial<PaneState> = {}) {
    this.setState((s) => ({ drafts: { ...s.drafts, [this.id]: v }, ...extra }));
  }
  private atts() {
    return this.state.attachments[this.id] ?? [];
  }

  private focusInput(e?: { currentTarget?: unknown }) {
    const el = e?.currentTarget as HTMLElement | undefined;
    el?.closest?.(".dc-talk")?.querySelector<HTMLTextAreaElement>(".composer textarea")?.focus();
  }

  private submit(e?: { currentTarget?: unknown }) {
    const { chat } = this.props.thread;
    if (chat.busy) {
      this.props.actions.interrupt();
      return;
    }
    const text = this.draft.trim();
    const atts = this.atts();
    if ((!text && !atts.length) || this.state.listening) return;
    const hist = (e?.currentTarget as HTMLElement | undefined)?.closest?.(".dc-talk")?.querySelector<HTMLElement>(".history");
    if (hist) hist.scrollTop = 0;
    this.props.actions.send(text, atts);
    this.setState((s) => ({ drafts: { ...s.drafts, [this.id]: "" }, attachments: { ...s.attachments, [this.id]: [] }, menu: "" }));
    this.focusInput(e);
  }

  private insert(token: string, e?: { currentTarget?: unknown }) {
    const base0 = this.draft.replace(MENTION, "$1").trimEnd();
    this.setDraft((base0 ? base0 + " " : "") + token, { menu: "" });
    this.focusInput(e);
  }

  /** Rows of the "Pracował…" list: tool calls and sub-agent cards, children indented under their sub-agent. */
  private rows(blocks: Block[], depth: number, out: Vals[]) {
    const s = this.state;
    blocks.forEach((b, i) => {
      const pad = depth * 18 + "px";
      if (b.kind === "tool") {
        const info = describeTool(b.name, b.input);
        const next = blocks[i + 1];
        if (info.kind === "task" && next && next.kind === "subagent" && next.id === b.id) return; // shown as the sub-agent card
        const verb = { read: this.tr("Przeczytał"), edit: this.tr("Zmienił"), skill: "Skill:", mcp: "MCP:", shell: this.tr("Uruchomił"), task: this.tr("Zadanie"), other: b.name }[info.kind];
        const open = !!s.toolOpen[b.id];
        const input = b.input.length > 600 ? b.input.slice(0, 600) + "…" : b.input;
        out.push({
          isTool: true, isSub: false, pad, icon: ICON[info.kind], verb, target: info.target || (info.kind === "other" ? "" : b.name),
          running: b.status === "running", failed: b.status === "error", open,
          detail: open ? input + (b.output ? "\n\n" + (b.output.length > 1200 ? b.output.slice(0, 1200) + "…" : b.output) : "") : "",
          toggle: () => this.setState((p) => ({ toolOpen: { ...p.toolOpen, [b.id]: !p.toolOpen[b.id] } })),
        });
      } else if (b.kind === "permission" && b.state !== "pending") {
        out.push({
          isTool: true, isSub: false, pad, icon: D.shield, verb: b.state === "allowed" ? this.tr("Zezwolono") : b.state === "cancelled" ? this.tr("Anulowano") : this.tr("Odrzucono"), target: b.tool,
          running: false, failed: b.state === "denied", open: false, detail: "", toggle: () => {},
        });
      } else if (b.kind === "subagent") {
        const open = s.sub[b.id] ?? true;
        const detail = open ? subText(b) : "";
        out.push({
          isSub: true, isTool: false, pad, av: /gemini/i.test(b.agent) ? "gemini" : /codex/i.test(b.agent) ? "codex" : "claude",
          text: b.status === "running" ? this.tr("Sub-agent pracuje") : this.tr("Sub-agent zakończył"), agent: b.agent,
          running: b.status === "running", state: b.status === "running" ? this.tr("w toku") : this.tr("gotowe"), open, chev: open ? D.chevUp : D.chevDown,
          detail, hasDetail: !!detail,
          toggle: () => this.setState((p) => ({ sub: { ...p.sub, [b.id]: !(p.sub[b.id] ?? true) } })),
        });
        if (open) this.rows(b.children, depth + 1, out);
      }
    });
  }

  private turnVals(t: AgentTurn, last: boolean): Vals {
    const s = this.state;
    const { thread, actions } = this.props;
    const rows: Vals[] = [];
    this.rows(t.blocks, 0, rows);
    const sum = summarizeTools(t.blocks);
    const chips: Vals[] = [];
    if (sum.read) chips.push({ tone: "", icon: D.read, text: this.tr("Przeczytał {n} {w}", { n: sum.read, w: plural(sum.read, this.tr("plik"), this.tr("pliki"), this.tr("plików")) }) });
    for (const k of sum.skills) chips.push({ tone: "t-accent", icon: D.skill, text: "Skill: " + k });
    for (const k of sum.mcp) chips.push({ tone: "t-accent", icon: D.mcp, text: "MCP: " + k });
    if (sum.shell) chips.push({ tone: "", icon: D.shell, text: this.tr("Polecenia: {n}", { n: sum.shell }) });
    if (sum.edited.length) chips.push({ tone: "t-emerald", icon: D.edit, text: this.tr("Zmienił") + " " + sum.edited.slice(0, 2).join(", ") + (sum.edited.length > 2 ? ` +${sum.edited.length - 2}` : "") });
    const text = textOf(t.blocks);
    const running = t.running;
    const workOpen = s.work[t.id] ?? (running && !/[?&]work=0/.test(window.location.hash)); // work=0: parity screenshots
    const elapsed = (running ? Date.now() : t.endedAt ?? t.at) - t.at;
    const pend = thread.chat.pending;
    const pid = pend?.id;
    const ask = !this.props.tile && last && running && !!pend;
    // Long or multi-line requests open in full, so the one-line summary can never hide a part
    // of what is approved; short ones stay as in the mockup with a toggle.
    const askDefaultOpen = !!pend?.summary && (pend.summary.length > 160 || pend.summary.includes("\n"));
    const askOpen = pid ? (s.askOpen[pid] ?? askDefaultOpen) : false;
    return {
      agentTurn: true, user: false, running, time: hhmm(t.at),
      thinking: running && !text && !rows.length,
      hasWork: hasWorkBlock(t.blocks), rows, workOpen, workIcon: workOpen ? D.chevDown : D.chevRight,
      workLabel: running ? this.tr("Pracuje · {t}", { t: workedLabel(elapsed) }) : this.tr("Pracował {t}", { t: workedLabel(elapsed) }),
      toggleWork: () => this.setState((p) => ({ work: { ...p.work, [t.id]: !(p.work[t.id] ?? workOpen) } })),
      chips, hasChips: chips.length > 0, hasText: !!text, text,
      diffs: turnDiffs(t.blocks),
      ask, askTitle: pend ? this.tr("Zezwolić: {tool}?", { tool: pend.tool }) : "",
      askHasCwd: !!pend?.cwd,
      askCwd: pend?.cwd ? this.tr("Katalog: {cwd}", { cwd: pend.cwd }) : "",
      askSummary: pend ? approvalSummary(pend.tool, pend.summary) : "",
      askHasRaw: !!pend?.summary,
      askRaw: pend ? pend.summary : "",
      askOpen,
      askToggleLabel: askOpen ? this.tr("Ukryj pełne żądanie") : this.tr("Pokaż pełne żądanie"),
      askToggle: () => {
        if (!pid) return;
        this.setState((p) => ({ askOpen: { ...p.askOpen, [pid]: !(p.askOpen[pid] ?? askDefaultOpen) } }));
      },
      askHasAlways: !!pend?.alwaysRule,
      askAlwaysHint: pend?.alwaysRule ? this.tr("„Zawsze” zezwoli w tej sesji: {rule}", { rule: pend.alwaysRule }) : "",
      askAllow: () => pend && actions.answer(pend.id, true, false),
      askAlways: () => pend?.alwaysRule && actions.answer(pend.id, true, true),
      askDeny: () => pend && actions.answer(pend.id, false, false),
      interrupted: t.interrupted, error: !!t.error, errorText: t.error ?? "",
    };
  }

  renderVals(): Vals {
    const { thread, files, skills, mcp, projects, cleanDir, branch, actions } = this.props;
    const { meta, chat } = thread;
    const s = this.state;
    const model = CHAT_MODELS[meta.modelIdx] ?? CHAT_MODELS[0];
    const perm = CHAT_PERMS.find((p) => p.id === meta.perm) ?? CHAT_PERMS[2];
    const lastAgent = [...chat.turns].reverse().find((t) => t.role === "agent");
    const turns = chat.turns.map((t) =>
      t.role === "user"
        ? { user: true, agentTurn: false, text: t.text, hasText: !!t.text, files: t.attachments.map(base), time: hhmm(t.at) }
        : this.turnVals(t, t === lastAgent),
    );
    const draft = this.draft;
    const mention = MENTION.exec(draft);
    const q = mention ? mention[3].toLowerCase() : "";
    const fileList = (mention && mention[2] === "@" ? files.filter((f) => f.toLowerCase().includes(q)) : files).slice(0, 8);
    const skillList = (mention && mention[2] === "/" ? skills.filter((f) => f.toLowerCase().includes(q)) : skills).slice(0, 6);
    const atts = this.atts();
    const pct = contextPercent(chat.usage);
    const limit = chat.usage?.contextLimit ?? 200_000;
    const stampTime = chat.turns[0] ? hhmm(chat.turns[0].at) : "";
    const menu = (name: string) => () => this.setState({ menu: s.menu === name ? "" : name });
    const set = (patch: Partial<Pick<ThreadMeta, "modelIdx" | "effort" | "perm">>, msg?: string) => {
      this.setState({ menu: "" });
      // Switching restarts the agent process: not while it answers.
      if (!actions.configure(patch)) return this.props.toast(this.tr("Poczekaj, aż agent skończy odpowiedź"));
      if (msg) this.props.toast(msg);
    };
    const folderFixed = chat.turns.length > 0;
    return {
      hasTurns: turns.length > 0, stamp: this.tr("Dziś, {t}", { t: stampTime }),
      empty: !turns.length, agent: model.agent, name: model.author, model: model.name, thinkLabel: this.tr("{who} myśli…", { who: model.short }),
      suggestPlan: (e: unknown) => this.insert(this.tr("Ułóż plan pracy na dziś.") + " ", e as { currentTarget?: unknown }),
      suggestTest: (e: unknown) => this.insert(this.tr("Zaproponuj testy dla") + " ", e as { currentTarget?: unknown }),
      turns,
      chatError: !!chat.error && !(lastAgent && lastAgent.error), chatErrorText: chat.error ?? "",
      // composer
      draft, promptHint: this.tr("Zapytaj o cokolwiek, @ plik albo / skill"),
      typeDraft: (e: { target: { value: string } }) => {
        const v = e.target.value;
        this.setDraft(v, { menu: MENTION.test(v) ? "plus" : s.menu === "plus" ? "" : s.menu });
      },
      composerKey: (e: KeyboardEvent & { nativeEvent?: { isComposing?: boolean } }) => {
        if (e.key === "Enter" && !e.shiftKey && !e.isComposing && !e.nativeEvent?.isComposing) {
          e.preventDefault();
          if (!chat.busy) this.submit(e as unknown as { currentTarget?: unknown });
        } else if (e.ctrlKey && e.key.toLowerCase() === "g") {
          e.preventDefault();
          this.setDraft(polishPrompt(draft));
        } else if (e.key === "Escape") this.setState({ menu: "" });
      },
      attachments: atts.map((p, i) => ({ path: p.path, name: p.external ? this.tr("Poza projektem") + " · " + p.path : base(p.path), remove: () => this.setState((st) => ({ attachments: { ...st.attachments, [meta.id]: atts.filter((_, j) => j !== i) } })) })),
      hasAttachments: atts.length > 0,
      attach: async () => {
        this.setState({ menu: "" });
        const picked = await actions.pickFiles();
        if (picked.length) this.setState((st) => ({ attachments: { ...st.attachments, [meta.id]: [...(st.attachments[meta.id] ?? []), ...picked] } }));
      },
      showPlus: s.menu === "plus", plusMenu: menu("plus"),
      files: fileList.map((path) => ({ path, add: (e: unknown) => this.insert("@" + path + " ", e as { currentTarget?: unknown }) })), noFiles: !fileList.length,
      skills: skillList.map((name) => ({ name, add: (e: unknown) => this.insert("/" + name + " ", e as { currentTarget?: unknown }) })), noSkills: !skillList.length,
      connectors: mcp.map((m) => ({ name: m.name, on: !s.mcpOff[m.id], toggle: () => this.setState((p) => ({ mcpOff: { ...p.mcpOff, [m.id]: !p.mcpOff[m.id] } })) })), noConnectors: !mcp.length,
      rewrite: () => { this.setDraft(polishPrompt(draft), { menu: "" }); this.props.toast(this.tr("Prompt poprawiony")); },
      workflow: actions.workflow,
      canConfigure: !meta.mirror, mirrored: !!meta.mirror, mirrorNote: this.tr("Ta sama rozmowa co w terminalu"),
      perm: meta.perm === "yolo" ? "full" : meta.perm, permName: this.tr(perm.name), showPerm: s.menu === "perm", permMenu: menu("perm"),
      // codex exec has no approval channel: "Ask" is not offered for it (the backend would only make it read-only).
      perms: CHAT_PERMS.filter((p) => !(model.agent === "codex" && p.id === "ask")).map((p) => ({ name: this.tr(p.name), note: this.tr(p.note), on: p.id === meta.perm, pick: () => set({ perm: p.id as ChatPermission }, this.tr("Uprawnienia: {n}", { n: this.tr(p.name) })) })),
      effortName: this.tr(CHAT_EFFORTS[meta.effort]), showModels: s.menu === "model", modelMenu: menu("model"),
      models: CHAT_MODELS.map((m, i) => ({ ...m, on: i === meta.modelIdx, use: () => set({ modelIdx: i, ...(m.agent === "codex" && meta.perm === "ask" ? { perm: "read" as ChatPermission } : {}) }) })),
      efforts: CHAT_EFFORTS.map((name, i) => ({ name: this.tr(name), on: i === meta.effort, pick: () => set({ effort: i }) })),
      ctxTitle: this.tr("Kontekst: {p}% z {l} tys. tokenów", { p: pct, l: Math.round(limit / 1000) }),
      ctxDash: ((pct / 100) * 50.27).toFixed(1) + " 50.3", ctxColor: pct >= 70 ? "var(--amber)" : "var(--fg-muted)",
      listening: s.listening,
      dictate: () => {
        if (s.listening) { window.clearTimeout(this.mic); this.setState({ listening: false }); return; }
        this.props.toast(this.tr("Dyktowanie lokalne: pełna obsługa w sekcji Głos."));
      },
      working: chat.busy, idle: !chat.busy,
      disabled: !chat.busy && (s.listening || (!draft.trim() && !atts.length)),
      sendLabel: chat.busy ? this.tr("Zatrzymaj odpowiedź") : this.tr("Wyślij (Enter)"),
      send: (e: unknown) => this.submit(e as { currentTarget?: unknown }),
      // meta line
      host: this.tr("Ten Mac"), showHosts: s.menu === "hosts", hostMenu: menu("hosts"),
      hosts: [
        { name: this.tr("Ten Mac"), note: this.tr("lokalnie"), on: true, off: false, pick: () => this.setState({ menu: "" }) },
        { name: "vps-crm", note: this.tr("SSH, wkrótce"), on: false, off: true, pick: () => {} },
        { name: "Serwer GPU", note: this.tr("sieć lokalna, wkrótce"), on: false, off: true, pick: () => {} },
      ],
      folder: meta.projectName || this.tr("rozmowa"), folderTitle: folderFixed ? this.tr("Pokaż w plikach") : this.tr("Wybierz folder rozmowy"),
      showFolders: s.menu === "folders" && !folderFixed,
      folderMenu: folderFixed ? actions.openFolder : menu("folders"),
      folders: [
        { name: this.tr("Czysty folder"), note: cleanDir, on: meta.projectPath === null, pick: () => { actions.setFolder(null); this.setState({ menu: "" }); } },
        ...projects.map((p) => ({ name: p.name, note: p.path, on: meta.projectPath === p.path, pick: () => { actions.setFolder(p.path); this.setState({ menu: "" }); } })),
      ],
      inProject: !!meta.projectPath && !!branch, branch: branch ?? "",
    };
  }
}
