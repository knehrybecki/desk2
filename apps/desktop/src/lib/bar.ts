// The bar over the whole system. Its page only shows a BarView and sends back BarOrders; the session, the
// microphone and the screen belong to Desk's window (state/bar.tsx). Pure rules, no DOM, no Tauri.
import type { DictationAct, DictationLook, DrawingLook } from "@desk2/ui";
import type { Lang } from "@/i18n";
import type { BarTalkState } from "./barTalk";
import { dictationLook, isDictationAct, type HoldState } from "./dictation";
import { type LiveOutcome, type LiveRisk, type LiveState, type LiveWaiting, VAGUE_CANVAS } from "./liveSession";
import type { QuickState } from "./quickBar";
import type { LiveAction } from "./screenLive";
import type { ClickSpeechMode } from "./voiceDefaults";

export type BarMode =
  | "idle" | "listening" | "working" | "consent" | "paused" | "done" | "answer" | "off" | "permissions" | "error"
  /** The numbers of a short command are on the screen: one line, with Stop, and nothing runs. */
  | "numbers"
  /** A short command is being said with right ⌘ held. */
  | "quick"
  /** What became of a command, when there is something to read or to choose. */
  | "notice"
  /** A held Fn or the dictation into any application: its own overlay. */
  | "dictate";

export type BarPermissionId = "screen" | "accessibility";
export interface BarPermission { id: BarPermissionId; name: string; why: string; ok: boolean }

export interface BarOptions {
  /** Pytaj przed kliknięciem i pisaniem. */
  ask: boolean;
  takeover: boolean;
  draw: boolean;
  /** The keys that open the bar, as shown to the person. */
  shortcut: string;
  /** When Desk speaks aloud during screen control ("needed" | "always" | "muted"). */
  speech: ClickSpeechMode;
}

export interface BarView {
  mode: BarMode;
  /** For the few fixed texts of the page: all others come from here ready to show. */
  lang: Lang;
  /** The application Desk works in. */
  app: string;
  listening: boolean;
  /** The one large line: what Desk hears, does, asks, answers, or what went wrong. */
  text: string;
  /** The smaller line below it. */
  detail: string;
  /** The task ended well. */
  ok: boolean;
  /** The two answers to the question, and the picture that it is about. After an error `yes` tries it once more. */
  yes: string;
  no: string;
  frame: string;
  permissions: BarPermission[];
  options: BarOptions;
  /** The question is about this step only: there is no "Nie pytaj więcej". */
  once?: boolean;
  /** Beside the name of the application, in the other corner. */
  corner?: string;
  /** One line of what was heard and waits for its turn, which the person may take back; "" when nothing waits. */
  queued?: string;
  /** Only with the mode "dictate". */
  dictate?: DictationLook;
  /** Desk draws in another program, or asks to: shown instead of the usual question, line or pause. */
  draw?: DrawingLook;
}

/** What comes of it, under a question about something risky. */
const RISK_REASON: Record<LiveRisk["kind"], string> = {
  send: "Wiadomość od razu pójdzie do odbiorcy.",
  publish: "Wpis zobaczą inni.",
  buy: "To zakup za prawdziwe pieniądze.",
  delete: "Tego nie da się cofnąć.",
  other: "Tego może nie dać się cofnąć.",
  unnamed: "Program nie podaje, do czego służy.",
};

/** What comes of the press: what the window says about it, then why Desk asks. */
const riskLines = (risk: LiveRisk, tr: Tr) => [risk.about && tr("Program pisze: „{x}”", { x: risk.about }), tr(RISK_REASON[risk.kind])];

/**
 * The question about a press that Desk asks about in every mode. The button is
 * named as the program names it: an agent's own words would let it call "OK"
 * under "delete everything" whatever it likes, so they only stand marked as its own.
 */
export function riskQuestion(
  risk: LiveRisk,
  window: string,
  tr: Tr,
  click: { double?: boolean; right?: boolean; why?: string } = {},
): Pick<BarView, "text" | "detail" | "yes" | "no" | "once"> {
  const x = risk.label;
  const text = !x
    ? tr("Kliknąć przycisk bez nazwy?")
    : click.double
      ? tr("Kliknąć dwa razy „{x}”?", { x })
      : click.right
        ? tr("Kliknąć prawym przyciskiem „{x}”?", { x })
        : tr("Kliknąć „{x}”?", { x });
  const claimed = !x && click.why ? tr("Claude opisuje to jako „{x}”", { x: click.why }) : "";
  return {
    text,
    detail: [window && tr("Okno „{x}”", { x: window }), claimed, ...riskLines(risk, tr)].filter(Boolean).join("\n"),
    yes: tr("Kliknij"),
    no: tr("Nie klikaj"),
    once: true,
  };
}

/** What Desk draws over the other applications while the bar is open. */
export interface BarMarks {
  /** The part of the desktop from the agent's picture, in points. The rest is counted from its corner. */
  area: { x: number; y: number; width: number; height: number };
  /**
   * `kind`: not a caption but a mark of a short command. "number" and "chosen" stand at the corner of a control,
   * "pointer" on it, "part" in the middle of one of the six parts of the area, "frame" is that part without its number.
   */
  labels: { x: number; y: number; text: string; kind?: "number" | "chosen" | "pointer" | "part" | "frame" }[];
  /** The place that gets the click Desk asks about. `ring`: the canvas, when the question is about a drawing. */
  target: { x: number; y: number; ring?: { x: number; y: number; width: number; height: number } } | null;
}

export type BarOrder =
  /** The bar has opened; `voice`: the person called it out loud, so it listens whatever they have chosen for the keys. */
  | { type: "opened"; voice: boolean }
  /** The person is done with the bar: Esc, or its shortcut again. */
  | { type: "leave" }
  | { type: "say"; text: string }
  /** Off: the person has said it all, and the sentence counts. */
  | { type: "listen"; on: boolean }
  /** The person writes instead: whatever the microphone has heard does not count. */
  | { type: "typing" }
  | { type: "stop" }
  /** Takes back what was heard and waits. */
  | { type: "forget" }
  | { type: "pause" }
  | { type: "resume" }
  | { type: "retry" }
  | { type: "answer"; allow: boolean; always: boolean; frame: string }
  /** A button under a command that was not understood. */
  | { type: "quick"; pick: "suggest" | "claude" }
  /** A button of the overlay of the dictation. */
  | { type: "dictate"; act: DictationAct }
  | ({ type: "options" } & Partial<Omit<BarOptions, "shortcut" | "speech">>)
  /** When Desk speaks aloud during screen control. */
  | { type: "speech"; mode: ClickSpeechMode }
  | { type: "permission"; id: BarPermissionId }
  /** Desk's Options: the switch for control of the computer, or the keys that open the bar. */
  | { type: "settings"; tab: "browser" | "shortcuts" };

export interface BarState {
  live: LiveState;
  /** The application in front. */
  app: string;
  listening: boolean;
  /** What the microphone has heard so far. */
  heard: string;
  /** The person stopped the last task. */
  stopped: boolean;
  error: string;
  /** The bar has something to try again after that error. */
  again: boolean;
  /** Control of the computer is switched off in Options. */
  off: boolean;
  /** Set while Desk lacks a permission it needs now. */
  missing: Record<BarPermissionId, boolean> | null;
  shortcut: string;
  lang: Lang;
  /** When Desk speaks aloud during screen control; defaults to "needed". */
  speech?: ClickSpeechMode;
  /** Claude leads the conversation itself. */
  talk?: BarTalkState | null;
  /** A short command: it is shown instead of everything else. */
  quick?: QuickState | null;
  /** Its words have just gone to Claude. */
  handed?: boolean;
  /** What Desk itself has answered ("Done for today"). It needs no control of the computer. */
  told?: string;
  /** Held Fn or global dictation session (state/live.tsx). Needs no control of the computer. */
  hold?: HoldState | null;
  /** Whose keys and settings the overlay of the dictation names. */
  mac?: boolean;
}

type Tr = (text: string, vars?: Record<string, string | number>) => string;

/** What fits in the small form of the bar. */
const ONE_LINE = 44;
/** Of a sentence that waits, in its one line. */
const WAITING_CHARS = 40;

/** One line: what was heard and has not been taken up yet, the first of it and how much more. */
export function waitingLine(waiting: readonly LiveWaiting[], tr: Tr): string {
  const [first] = waiting;
  if (!first) return "";
  const x = first.text.length > WAITING_CHARS ? `${first.text.slice(0, WAITING_CHARS - 1)}…` : first.text;
  const n = waiting.length - 1;
  if (first.kind === "fix") return n ? tr("Poprawka: „{x}” i jeszcze {n}", { x, n }) : tr("Poprawka: „{x}”", { x });
  return n ? tr("Czeka: „{x}” i jeszcze {n}", { x, n }) : tr("Czeka: „{x}”", { x });
}

const KEYS: Record<string, string> = {
  cmd: "⌘", command: "⌘", meta: "⌘", shift: "⇧", alt: "⌥", option: "⌥", ctrl: "⌃", control: "⌃",
  return: "Enter", enter: "Enter", tab: "Tab", backspace: "Backspace", delete: "Delete", escape: "Esc", esc: "Esc",
  left: "←", right: "→", up: "↑", down: "↓", home: "Home", end: "End", pageup: "Page Up", pagedown: "Page Down",
};
/** "cmd+shift+t" as it stands on the keyboard: ⌘⇧T. */
const keysText = (combo: string, tr: Tr): string =>
  combo.split("+").map((k) => (k === "space" ? tr("Spacja") : (KEYS[k] ?? k.toUpperCase()))).join("");

const SCROLLS = { down: "Przewijam w dół", up: "Przewijam w górę", right: "Przewijam w prawo", left: "Przewijam w lewo" } as const;

/** What Desk does at the moment. */
function activity(live: LiveState, tr: Tr): string {
  const last = live.lines.at(-1);
  const said = last?.cls === "ln-a" ? last.text : "";
  const a = live.doing;
  if (!a) {
    if (live.status === "connecting") return tr("Łączę z Claude");
    if (said) return tr("Sprawdzam, co się zmieniło");
    return live.status === "thinking" ? tr("Myślę") : tr("Patrzę na ekran");
  }
  switch (a.type) {
    case "click":
      if (!a.why) return tr("Klikam");
      if (a.double) return tr("Klikam dwa razy „{x}”", { x: a.why });
      return a.button === "right" ? tr("Klikam prawym przyciskiem „{x}”", { x: a.why }) : tr("Klikam „{x}”", { x: a.why });
    case "type":
      return said && said.length <= ONE_LINE ? said : tr("Piszę");
    case "key":
      return tr("Naciskam {x}", { x: keysText(a.key, tr) });
    case "open":
      return tr("Otwieram {x}", { x: a.app });
    case "scroll":
      return tr(SCROLLS[a.way]);
    case "draw":
      return tr("Rysuję");
    case "move":
    case "label":
      return tr("Pokazuję na ekranie");
  }
}

/** The person approves exactly this: the text is never shortened. */
function question(a: LiveAction, window: string, tr: Tr): Pick<BarView, "text" | "detail" | "yes" | "no"> {
  const where = window ? tr("Okno „{x}”", { x: window }) : "";
  switch (a.type) {
    case "type": {
      const answers = { yes: tr("Wpisz"), no: tr("Nie wpisuj") };
      return a.text.length <= ONE_LINE
        ? { text: tr("Wpisać „{x}”?", { x: a.text }), detail: where, ...answers }
        // The window first: the end of a long text lies below the edge, until the person scrolls.
        : { text: tr("Wpisać ten tekst?"), detail: `${where && `${where}\n`}„${a.text}”`, ...answers };
    }
    case "key":
      return { text: tr("Nacisnąć {x}?", { x: keysText(a.key, tr) }), detail: where, yes: tr("Naciśnij"), no: tr("Nie naciskaj") };
    case "open":
      return { text: tr("Otworzyć aplikację {x}?", { x: a.app }), detail: "", yes: tr("Otwórz"), no: tr("Nie otwieraj") };
    case "draw":
      return { text: tr("Narysować w aplikacji?"), detail: a.why, yes: tr("Zezwól"), no: tr("Odrzuć") };
    default: {
      const click = a.type === "click" ? a : null;
      const text = !click?.why
        ? tr("Kliknąć w tym miejscu?")
        : click.double
          ? tr("Kliknąć dwa razy „{x}”?", { x: click.why })
          : click.button === "right"
            ? tr("Kliknąć prawym przyciskiem „{x}”?", { x: click.why })
            : tr("Kliknąć „{x}”?", { x: click.why });
      return { text, detail: where, yes: tr("Kliknij"), no: tr("Nie klikaj") };
    }
  }
}

/** The question about a whole drawing: what it is, and how much the mouse will do. */
function drawingAsked(a: Extract<LiveAction, { type: "draw" }>, app: string, who: string, vague: boolean, tr: Tr): DrawingLook {
  const picks = a.strokes.filter((s) => s.pick).length;
  const n = a.strokes.length;
  return {
    state: "ask", who,
    title: app ? tr("Narysować w aplikacji {x}?", { x: app }) : tr("Narysować w aplikacji?"),
    line: [
      a.why, tr("Kresek: {n}", { n }), picks ? tr("wybór koloru lub pędzla: {n} ×", { n: picks }) : "", tr("tylko na płótnie"),
    ].filter(Boolean).join(" · ") + (vague ? `. ${tr(VAGUE_CANVAS)}` : ""),
    acts: [{ id: "yes", label: tr("Zezwól") }, { id: "no", label: tr("Odrzuć") }],
  };
}

function drawingLook({ what, done, total, app, halt }: NonNullable<LiveState["drawing"]>, tr: Tr): DrawingLook {
  const end = { id: "stop" as const, label: tr("Zakończ") };
  const there = tr("Narysowane {n} z {all}.", { n: done, all: total });
  if (halt === "moved") {
    return {
      state: "lost", title: app ? tr("Okno {x} się przesunęło", { x: app }) : tr("Okno się przesunęło"),
      line: `${there} ${tr("Nie rysuję poza płótnem.")}`, acts: [{ id: "go", label: tr("Rysuj dalej") }, end],
    };
  }
  if (halt) {
    return {
      state: "hold", title: tr("Pauza, mysz jest Twoja"), line: `${there} ${tr("Resztę dokończę, gdy pozwolisz.")}`,
      acts: [{ id: "go", label: tr("Dokończ") }, end],
    };
  }
  return {
    state: "draw", who: tr("Rysuję"), title: what, at: tr("{n} z {all}", { n: Math.min(done + 1, total), all: total }), part: done / total,
    acts: [{ id: "hold", label: tr("Pauza") }, { id: "stop", label: tr("Zatrzymaj"), keys: ["Esc", "Esc"] }],
  };
}

/** A task that is simply over folds into one line; what the person should read or answer stays open. */
function ending(o: LiveOutcome, labels: number, tr: Tr): Pick<BarView, "mode" | "text" | "ok"> {
  const simple = o.say.length <= ONE_LINE && !o.say.endsWith("?");
  if (o.stopped) return { mode: "done", ok: false, text: tr("Zatrzymane") };
  if (simple && o.denied) return { mode: "done", ok: false, text: o.say || tr("Dobrze, nie robię tego") };
  if (simple && o.done && o.acted > 0) return { mode: "done", ok: true, text: o.say || tr("Gotowe") };
  const nothing = labels > 0 ? tr("Pokazuję na ekranie") : tr("Nie wiem, jak to zrobić. Powiedz to inaczej.");
  return { mode: "answer", ok: false, text: o.say || nothing };
}

/** The frame of a question about a short command, which has no picture of the screen. */
export const quickFrame = (id: number) => `quick:${id}`;

/** A short command on the bar, as the mode and what is shown in it. */
function quickView(q: QuickState, tr: Tr): [BarMode, Partial<BarView>] {
  switch (q.step) {
    case "listening":
      return ["quick", {
        listening: true, corner: tr("Szybkie polecenie"), text: q.heard || (q.sent ? tr("Rozpoznaję mowę") : tr("Słucham")),
        detail: q.sent ? "" : q.heard ? tr("Puść klawisz, żeby wykonać") : tr("Na przykład: głośność 30, pokaż numery, przewiń w dół"),
      }];
    case "working":
      return ["working", { listening: false, corner: "Desk", text: q.text }];
    case "numbers":
      return ["numbers", {
        listening: false,
        corner: "Desk",
        app: q.found.app,
        text: q.part !== undefined
          ? tr("Część {n}. Powiedz numer", { n: q.part })
          : q.found.parts
            ? tr("Dużo przycisków. Powiedz numer części")
            : tr("Przytrzymaj prawy ⌘ i powiedz numer"),
      }];
    case "done":
      return ["done", { listening: false, corner: "Desk", text: q.text, ok: q.ok }];
    case "notice":
      return ["notice", { corner: "Desk", text: q.text, detail: q.detail, yes: q.suggest?.label ?? "", no: q.claude ? tr("Zapytaj Claude") : "" }];
    case "ask": {
      const { plan } = q;
      const asked = riskQuestion({ kind: plan.risk!, label: plan.label, about: "" }, plan.window, tr);
      // A second question says why it is there.
      const why = plan.again === "late"
        ? tr("Minęło ponad pół minuty, więc pytam jeszcze raz.")
        : plan.again ? tr("Coś się zmieniło, więc pytam jeszcze raz.") : "";
      const detail = [why, asked.detail].filter(Boolean).join("\n");
      return ["consent", { ...asked, corner: "Desk", detail, app: plan.app, frame: quickFrame(plan.id) }];
    }
  }
}

export function barView(s: BarState, tr: Tr): BarView {
  const { live } = s;
  const { ask, free, takeover, draw } = live.options;
  const show = (mode: BarMode, more: Partial<BarView> = {}): BarView => ({
    mode, lang: s.lang, app: live.shot?.targetApp || s.app, listening: s.listening, text: "", detail: "", ok: false,
    yes: "", no: "", frame: "", permissions: [],
    options: { ask: ask && !free && !live.trusted, takeover, draw, shortcut: s.shortcut, speech: s.speech ?? "needed" },
    queued: waitingLine(live.waiting ?? [], tr),
    ...more,
  });
  if (s.hold) return show("dictate", { listening: false, app: s.app, dictate: dictationLook(s.hold, s.app, s.mac !== false, tr) });
  if (s.told && !live.consent) return show(s.told.length <= ONE_LINE ? "done" : "answer", { corner: "Desk", text: s.told, ok: true, app: s.app });
  if (s.off) {
    return show("off", { text: tr("Sterowanie komputerem jest wyłączone"), detail: tr("Desk nie patrzy teraz na ekran i niczego nie klika.") });
  }
  if (s.missing) {
    const { screen, accessibility } = s.missing;
    return show("permissions", {
      text: accessibility
        ? tr("Desk nie widzi jeszcze ekranu")
        : screen
          ? tr("Desk nie może jeszcze klikać ani pisać")
          : tr("Desk nie widzi jeszcze ekranu i nie może klikać"),
      detail: screen ? "" : tr("Po włączeniu macOS poprosi o ponowne otwarcie Desk."),
      permissions: [
        { id: "screen", name: tr("Nagrywanie ekranu"), why: tr("widzi to, co Ty"), ok: screen },
        { id: "accessibility", name: tr("Dostępność"), why: tr("klika i pisze"), ok: accessibility },
      ],
    });
  }
  if (s.quick) return show(...quickView(s.quick, tr));
  if (live.consent) {
    const { action, target, frame, risk } = live.consent;
    const window = target?.window ?? "";
    if (action.type === "draw") {
      const draw = drawingAsked(action, target?.app ?? "", live.source ?? "", live.consent.vague === true, tr);
      return show("consent", { text: `${draw.title} ${action.why}`, yes: draw.acts[0].label, no: draw.acts[1].label, once: true, frame, app: target?.app ?? "", draw });
    }
    let asked: Partial<BarView> = question(action, window, tr);
    if (risk && action.type === "click") {
      asked = riskQuestion(risk, window, tr, { double: action.double, right: action.button === "right", why: action.why });
    }
    // A key or a text keeps its question, with what comes of it below.
    else if (risk) asked = { ...asked, detail: [asked.detail, ...riskLines(risk, tr)].filter(Boolean).join("\n"), once: true };
    return show("consent", { ...asked, ...(live.source && { corner: live.source }), frame, app: target?.app ?? "" });
  }
  if (live.drawing) {
    const draw = drawingLook(live.drawing, tr);
    return show(live.phase === "paused" ? "paused" : "working", { text: draw.title, app: live.drawing.app, draw });
  }
  if (live.phase === "paused") return show("paused", { text: live.yielded ? tr("Pauza, mysz jest Twoja") : "" });
  if (live.phase === "running" && live.status !== "listening") {
    // Words of a short command that have just gone to Claude: said so until Claude does something.
    return show("working", { ...(live.source && { corner: live.source }), text: s.handed ? tr("Przekazuję Claude") : activity(live, tr) });
  }
  if (s.talk) {
    const { mode, you, claude, stage } = s.talk;
    const app = s.app;
    if (mode === "thinking") return show("working", { app, text: stage || (you || claude ? tr("Claude pracuje") : tr("Łączę z Claude")) });
    if (claude) return show("answer", { app, text: claude });
    return show("listening", { app, text: you });
  }
  if (s.error) {
    return show("error", { text: tr("Nie udało się tego zrobić"), detail: s.error, yes: s.again ? tr("Spróbuj ponownie") : "" });
  }
  if (s.stopped) return show("done", { text: tr("Zatrzymane") });
  const words = s.listening ? s.heard : "";
  if (live.outcome && !words) return show("done", { ...(live.source && { corner: live.source }), ...ending(live.outcome, live.labels.length, tr) });
  return show(s.listening ? "listening" : "idle", { text: words, app: s.app });
}

/**
 * What a short command draws: the numbers, the number that was said while its control is pressed, or the place that
 * waits for a yes, where the core draws the ring round the button.
 */
export function quickMarks(q: QuickState | null | undefined): BarMarks | null {
  if (q?.step === "numbers") {
    const { area, labels, parts } = q.found;
    const kind = parts && q.part === undefined ? "part" : "number";
    const drawn: BarMarks["labels"] = labels.map(({ n, x, y }) => ({ x, y, text: String(n), kind }));
    if (q.part !== undefined) {
      const column = (q.part - 1) % 3, row = Math.floor((q.part - 1) / 3);
      drawn.unshift({ x: (area.width * (column + 0.5)) / 3, y: (area.height * (row + 0.5)) / 2, text: "", kind: "frame" });
    }
    return { area, labels: drawn, target: null };
  }
  if (q?.step === "working" && q.chosen) {
    const { area, n, at, middle } = q.chosen;
    return { area, labels: [{ ...at, text: String(n), kind: "chosen" }, { ...middle, text: "", kind: "pointer" }], target: null };
  }
  const at = q?.step === "ask" ? q.plan : q?.step === "notice" ? q.target : undefined;
  if (!at) return null;
  const half = { width: 300, height: 200 };
  const { x, y } = at;
  return { area: { x: x - half.width, y: y - half.height, width: 2 * half.width, height: 2 * half.height }, labels: [], target: { x: half.width, y: half.height } };
}

/** Null when there is nothing to draw. */
export function barMarks({ shot, labels, consent, cursor }: LiveState): BarMarks | null {
  if (shot && consent?.action.type === "draw") {
    const { screenX = 0, screenY = 0, screenWidth: width, screenHeight: height } = shot;
    const { x, y, w, h } = consent.action.canvas;
    const [across, down] = [width / shot.width, height / shot.height];
    const ring = { x: x * across, y: y * down, width: w * across, height: h * down };
    return { area: { x: screenX, y: screenY, width, height }, labels: [], target: { x: ring.x + ring.width / 2, y: ring.y + ring.height / 2, ring } };
  }
  const target = consent && cursor;
  if (!shot || (labels.length === 0 && !target)) return null;
  const { screenX = 0, screenY = 0, screenWidth: width, screenHeight: height } = shot;
  const place = (p: { x: number; y: number }) => ({ x: (p.x / 100) * width, y: (p.y / 100) * height });
  return {
    area: { x: screenX, y: screenY, width, height },
    labels: labels.map(({ text, ...at }) => ({ ...place(at), text })),
    target: target && place(target),
  };
}

/** Null for anything that is not exactly an order: one of them means "yes, click". */
export function parseOrder(text: string): BarOrder | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  switch (o.type) {
    case "leave":
    case "typing":
    case "stop":
    case "forget":
    case "pause":
    case "resume":
    case "retry":
      return { type: o.type };
    case "opened":
      return typeof o.voice === "boolean" ? { type: "opened", voice: o.voice } : null;
    case "listen":
      return typeof o.on === "boolean" ? { type: "listen", on: o.on } : null;
    case "say":
      return typeof o.text === "string" && o.text.trim() ? { type: "say", text: o.text } : null;
    case "answer":
      return typeof o.allow === "boolean" && typeof o.always === "boolean" && typeof o.frame === "string"
        ? { type: "answer", allow: o.allow, always: o.always, frame: o.frame }
        : null;
    case "quick":
      return o.pick === "suggest" || o.pick === "claude" ? { type: "quick", pick: o.pick } : null;
    case "dictate":
      return isDictationAct(o.act) ? { type: "dictate", act: o.act } : null;
    case "permission":
      return o.id === "screen" || o.id === "accessibility" ? { type: "permission", id: o.id } : null;
    case "settings":
      return o.tab === "browser" || o.tab === "shortcuts" ? { type: "settings", tab: o.tab } : null;
    case "speech":
      return o.mode === "needed" || o.mode === "always" || o.mode === "muted" ? { type: "speech", mode: o.mode } : null;
    case "options": {
      const order: BarOrder = { type: "options" };
      for (const key of ["ask", "takeover", "draw"] as const) {
        const value = o[key];
        if (value === undefined) continue;
        if (typeof value !== "boolean") return null;
        order[key] = value;
      }
      return order;
    }
    default:
      return null;
  }
}
