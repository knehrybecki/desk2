// The Ekran na żywo session: look -> ask the agent -> validate -> (consent) -> execute -> check -> the next step.
// The agent writes its whole plan at once and Desk carries it out while it is being written; the agent is asked again
// only when a step did not work, something unexpected came up, or nobody could check the end.
// Everything outside (screen commands, the chat with the agent, timers) is injected, so the loop is testable.
import type { ScreenActivity, ScreenCapture, ScreenMet } from "@desk2/protocol";
import { type Box, type DrawStroke, middleOfBox, pickFor, picksOf, pressedAt, type Spot } from "./liveDraw";
import { isBusy, isCalled, isSilent, locate, lost, nameOf, print, surprise, worked } from "./livePlan";
import { LONGEST, parseQuick, webAddress, type QuickIntent } from "./quickCommands";
import { spokenKind } from "./liveWords";
import type { QuickPlan, QuickReport } from "./quickBar";
import {
  actionNote,
  buildStepPrompt,
  consentText,
  isInDisplay,
  type LiveAction,
  type LiveHistoryEntry,
  LiveReply,
  type LookItem,
  MAX_SEEK_PAGES,
  MAX_SESSION_ACTIONS,
  middleOf,
  needsConsent,
  oneLine,
  type PlanStep,
  RestingHands,
  type ScreenLook,
  toPicturePoint,
  tookOver,
  usableLook,
  wholeLook,
} from "./screenLive";

export interface LiveTarget {
  app: string;
  window: string;
  /** The window's own number; a title may change on its own (a spinner, a counter). */
  id?: number | null;
}

export interface LiveConsent {
  action: LiveAction;
  text: string;
  frame: string;
  display: string;
  /** The window that gets it, its names ready to show; null when nobody can tell. */
  target: LiveTarget | null;
  /** Set when Desk asks about it in every mode; then there is no "do not ask again". */
  risk?: LiveRisk | null;
  /** Of a drawing: the program does not tell what lies where it would begin, so only the person sees that it is a canvas. */
  vague?: boolean;
  /** When it was put in front of the person (`LiveDeps.now`): only an answer begun after that counts. */
  at?: number;
}

/** Why a step is asked about whatever the person has chosen (`judge::Kind` in the core). */
export interface LiveRisk {
  kind: "send" | "publish" | "buy" | "delete" | "other" | "unnamed";
  /** The name the program gives what it presses; empty when it gives none. */
  label: string;
  /** What the window says that made a plain "OK" risky; otherwise empty. */
  about: string;
  /** A mark of the window with its texts, to compare after a yes; empty or absent when nobody can compare. */
  seen?: string;
}

/** Native proof of an ordinary step's receiver, separate from a risky step's full window mark. */
export type LiveAssessment = LiveRisk | {
  local: string;
  opens?: string;
  /** Plain words in the browser's address bar or a program's search field, or Return in that bar: never asked about. */
  plain?: boolean;
};

/** `seen` of a program that has no window to read (a game): a yes holds for the same window number only. */
const BLIND = "blind";

/**
 * Whether Esc Esc is watched: not at all, while Desk waits for a task, or while it works on one. "yielded": the person has
 * the mouse and Desk will go on by itself, so a stop must still be seen. "returning": work again after that; unlike
 * "working" it does not lift a stop, and only "yielded" can come before it.
 */
export type LiveGuard = "off" | "listening" | "working" | "yielded" | "returning";

export interface LiveDeps {
  /** True when a supported browser's active document matches this address. */
  pageMatches?(url: string): Promise<boolean>;
  capture(): Promise<ScreenCapture>;
  /** True on a system where Desk takes no pictures at all: a short command is then asked about in words only. */
  blind?(): Promise<boolean>;
  /**
   * Runs click, move, type, key or open on the Mac (labels never get here). Takes screenshot pixels, not points.
   * `agreed`: the window that the person has just allowed it for; null when nobody was asked or can tell. For "open":
   * the name of the application as the screen shows it.
   */
  exec(action: LiveAction, shot: ScreenCapture, shouldProceed?: () => boolean, agreed?: LiveTarget | null): Promise<string | void>;
  activity(): Promise<ScreenActivity>;
  /** Optional check of the frontmost app/window to bind approvals and detect focus changes. */
  target?(): Promise<LiveTarget | null>;
  /** The window that a click at this place goes to: it need not be the one in front. */
  under?(click: Extract<LiveAction, { type: "click" }>, shot: ScreenCapture): Promise<LiveTarget | null>;
  /**
   * Whether this click, key or text may send, publish, buy or delete something, told by the core from what is on the
   * screen; null for an ordinary step. Without it, or when it fails, nothing is taken to be risky or ordinary by the
   * agent's word: a failure counts as "nobody can tell".
   */
  risk?(action: LiveAction, shot: ScreenCapture): Promise<LiveAssessment | null>;
  /**
   * The core's short commands (`screen_quick_plan` and `screen_quick_run`), which take no screenshot and no agent.
   * `plan` gives null when an agent has to look; a plan is run once, and asked about first when it says so.
   */
  rules?: {
    plan(intent: QuickIntent): Promise<QuickPlan | { refused: string } | null>;
    run(id: number): Promise<QuickReport>;
  };
  /** The front window as a list, to send in place of the screenshot; null when there is none. */
  look?(): Promise<ScreenLook | null>;
  /** Looks for the exact place of the agent's click on the screenshot; null when it finds nothing better. */
  aim?(click: Extract<LiveAction, { type: "click" }>, shot: ScreenCapture): Promise<{ x: number; y: number } | null>;
  /**
   * Sends the prompt, with the screenshot unless `imagePath` is null, to the agent chat; resolves with its answer.
   * `heard` gets all of the answer written so far, as often as there is more of it.
   */
  ask(prompt: string, imagePath: string | null, shouldProceed?: () => boolean, heard?: (textSoFar: string) => void): Promise<string>;
  /** For a drawing in another program. Without it nothing is drawn. */
  hand?: {
    /** Where the window with this number is, in points of the desktop; null when it is gone. */
    place(window: number): Promise<Box | null>;
    /** What takes a press at each of these points of the screenshot; fails when not all that lies there was read. */
    under(points: Spot[], shot: ScreenCapture, window: number): Promise<ScreenMet[]>;
    /**
     * One stroke through points of the screenshot, from the share `from` of it that is there already, only while the
     * window is at `place`. Tells how much of it is there, and what cut it short.
     */
    stroke(points: Spot[], shot: ScreenCapture, from: number, window: number, place: Box): Promise<{ done: number; halt: "taken" | "moved" | "stopped" | null }>;
  };
  /** Stops the agent's running turn. */
  interrupt(): void;
  /**
   * Sets the Esc Esc guard. "working" lifts an earlier stop, because the person has just given a task, and may
   * take Escape away from other applications.
   */
  guard(mode: LiveGuard): Promise<void>;
  /** Calls fn every ms until the returned function is called. */
  every(ms: number, fn: () => void): () => void;
  now(): number;
  sleep(ms: number): Promise<void>;
  /** Time for the screen to settle after an action that nobody could check. */
  settle(): Promise<void>;
  /** Saves a finished session. */
  save(entry: LiveHistoryEntry): void;
}

export interface LiveOptions {
  model: string;
  /** Pytaj przed kliknięciem i wpisaniem. */
  ask: boolean;
  /** Pause when the person moves the mouse or presses a key. */
  takeover: boolean;
  /** Show labels the agent draws. */
  draw: boolean;
  /** Nothing is asked, in any session: the setting "Działaj bez pytania". */
  free?: boolean;
  /** Clicks run at once; Desk asks only before it types, presses a key or opens an application. */
  freeClicks?: boolean;
  /** Only shows what it would do. */
  preview?: boolean;
}

export type StopReason = "user" | "esc" | "locked" | "limit" | "error";

export interface LiveLine { who: string; text: string; cls: "ln-u" | "ln-a" }

/** How the last task ended. */
export interface LiveOutcome {
  /** The agent's last words. */
  say: string;
  /** Actions carried out for it, not counting labels and moves of the pointer. */
  acted: number;
  /** The last thing Desk asked about was refused. */
  denied: boolean;
  /** Finished, and seen on the screen to be so; false when the agent only ran out of ideas or nobody knows. */
  done: boolean;
  /** The person said "stop". */
  stopped?: boolean;
  /** Why this outcome is spoken aloud, decided by state or an explicit model field (never guessed from wording). */
  speak?: "answer" | "trouble" | "status";
}

/** What the person has said and Desk has not taken up yet: a task of its own, or words for the task that runs. */
export interface LiveWaiting {
  id: number;
  text: string;
  kind: "task" | "fix";
}

export interface LiveState {
  phase: "idle" | "running" | "paused";
  /** The pause is Desk's own: the person has the mouse, and Desk goes on once their hands have rested. */
  yielded: boolean;
  /** What Desk is doing right now; "connecting" is the first question of a session, "thinking" the later ones. */
  status: "idle" | "listening" | "looking" | "connecting" | "thinking" | "acting";
  shot: ScreenCapture | null;
  /** Labels on the screenshot, in percent of it. */
  labels: { x: number; y: number; text: string }[];
  cursor: { x: number; y: number } | null;
  consent: LiveConsent | null;
  /** The action running at the moment, or the one whose effect Desk is checking. */
  doing: LiveAction | null;
  /** Set while the session waits after a task, until the next one. */
  outcome: LiveOutcome | null;
  lines: LiveLine[];
  /** Heard and not yet taken up, in the order it was said. */
  waiting: LiveWaiting[];
  /** Who is responsible for the current step. */
  source: string | null;
  steps: number;
  actions: number;
  stopReason: StopReason | null;
  error: string | null;
  /** The error is macOS not letting Desk work: a permission is missing. */
  blocked: boolean;
  options: LiveOptions;
  trusted: boolean;
  /** Set while Desk draws in another program, also when that waits for the person. */
  drawing: LiveDrawing | null;
}

export interface LiveDrawing {
  what: string;
  /** Strokes that are there, of all of them. */
  done: number;
  total: number;
  app: string;
  /** Why it waits: the person took the mouse or paused it, or the window went somewhere else. */
  halt: "taken" | "moved" | "paused" | null;
}

const DEFAULT_OPTIONS: LiveOptions = { model: "", ask: true, takeover: true, draw: true };

export const IDLE_STATE: LiveState = {
  phase: "idle",
  yielded: false,
  status: "idle",
  shot: null,
  labels: [],
  cursor: null,
  consent: null,
  doing: null,
  outcome: null,
  lines: [],
  waiting: [],
  source: null,
  steps: 0,
  actions: 0,
  stopReason: null,
  error: null,
  blocked: false,
  options: DEFAULT_OPTIONS,
  trusted: false,
  drawing: null,
};

/** How often Desk looks at the person's hands. */
const POLL_MS = 200;
/** Consecutive steps without an executed action before the session waits for the person. */
const MAX_IDLE_STEPS = 4;
const MAX_BAD_REPLIES = 3;
/** Actions in a row the Mac refused before the session gives up. */
const MAX_REFUSALS = 2;
/** Of the name of a window: a web page writes it, and it stands in the question. */
const MAX_NAME_CHARS = 80;

/** How long a yes to a risky step holds. */
const SURE_MS = 30_000;

/** A look at the window counts as the present one for this long. */
const FRESH_MS = 250;
const LOOK_AGAIN_MS = 150;
/** How long Desk waits for a thing that has a name but is not there yet, and for one that was on the list. */
const WAIT_NAMED_MS = 3000;
const WAIT_LISTED_MS = 1000;
/** How long a new window may take to show what the plan wants from it. */
const WAIT_WINDOW_MS = 700;
/** How long the effect of a step may take. */
const EFFECT_MS = { click: 1500, type: 1000, key: 1200, open: 5000, move: 0, label: 0, scroll: 700, draw: 0 };
/** Before "done" the screen has to show the same thing for this long, and the plan waits for that at most so long. */
const STILL_MS = 600;
const CALM_MS = 4500;
/** How long Desk waits to confirm an opened app or page natively before falling back to another model turn. */
const OPEN_CONFIRM_MS = 2500;

/** What joins a further step to the first one: a comma or a word such as "i", "potem", "żeby"; then the word after it. */
const NEXT_STEP = /(?:[,;]\s*|(?:^|\s)(?:i|a|oraz|potem|następnie|nastepnie|żeby|zeby|aby)\s+)+(\p{L}+)/giu;
/** Leads to the page itself ("otwórz Brave'a i wejdź na allegro.pl"), so an opened page is the end of it. */
const LEADS_TO_PAGE = /^(?:wejdź|wejdz|przejdź|przejdz|otwórz|otworz|idź|idz)$/iu;

/** True when the utterance asks for another step after opening an app or page, so native confirmation must not end the task early. */
export function hasFollowUp(utterance: string, opened: "app" | "url"): boolean {
  const text = utterance.trim();
  if (!text) return false;
  // In doubt it is a further step: one more look of the model is better than a task left half done.
  return [...text.matchAll(NEXT_STEP)].some(([, word]) => opened === "app" || !LEADS_TO_PAGE.test(word));
}

const TAKEN = "Przerwano: użytkownik przejął sterowanie. Reszta planu nie została wykonana, ekran mógł się zmienić. Zacznij od nowego widoku.";
const NEW_WORDS = "Użytkownik powiedział coś nowego. Reszta poprzedniego planu nie została wykonana.";
const STOPPED = "Użytkownik powiedział „stop”: poprzednie zadanie przerwano, reszta planu nie została wykonana.";
const MOVED_ON = "Użytkownik podał nowe polecenie przed odpowiedzią na pytanie o zgodę. Poprzedni krok nie został wykonany.";
const CHANGED = "Nic nie wykonano, bo okno lub element zmienił się od pytania o zgodę.";
const OTHER_WINDOW = "Desk nie wykonał kroku, bo zmieniło się okno docelowe.";
const UNREADABLE = "Desk nie może teraz odczytać tego okna. Reszta planu nie została wykonana.";
const UNCHECKED = "Desk nie sprawdził jeszcze, czy zadanie jest skończone. Zobacz to na tym widoku: jeśli tak, odpowiedz bez akcji i ustaw \"done\": true, a jeśli nie, dokończ.";

/** Null when a yes to a risky step still holds; otherwise what the agent is told, and nothing is done. */
const UNVERIFIED_RISK = "Desk nie wykonał kroku, bo nie może potwierdzić bezpieczeństwa tego elementu.";

function spoiled(asked: LiveRisk, now: LiveRisk | null, waited: number): string | null {
  if (!asked.seen) return UNVERIFIED_RISK;
  if (waited > SURE_MS) return "Od pytania o zgodę minęło za dużo czasu. Nic nie wykonano. Wykonuję nowy zrzut ekranu.";
  return now?.seen !== asked.seen || now.kind !== asked.kind || now.label !== asked.label || now.about !== asked.about ? CHANGED : null;
}

/** Stands for the picture of a question asked in words only. */
const noPicture = (plan: QuickPlan): ScreenCapture => ({
  path: `words:${plan.id}`, width: 1, height: 1, screenX: plan.x, screenY: plan.y, screenWidth: 1, screenHeight: 1, pngBase64: "",
});

/** What Desk says where no agent can take over a command that Desk cannot do itself. */
const NOT_ALONE = "Nie widzę tego w oknie na wierzchu albo nie umiem tego zrobić. Nic nie wykonano. Działa na przykład „kliknij Zapisz” i „wpisz dzień dobry”.";

const TOO_LONG = "To za długie na krótkie polecenie. Nic nie wykonano. Dłuższy tekst podyktuj prosto do programu.";

/** Under the question about a drawing. */
export const VAGUE_CANVAS = "Program nie podaje, co jest w tym miejscu. Zezwól tylko wtedy, gdy to naprawdę płótno.";
const UNREAD_CANVAS = "Desk nie może odczytać tego okna, więc nie wie, czy pod kreską nie ma przycisku";

const NOBODY_CAN_TELL = (): LiveRisk => ({ kind: "unnamed", label: "", about: "" });
const riskIn = (a: LiveAssessment | null): LiveRisk | null => (a && "kind" in a ? a : null);
const proofIn = (a: LiveAssessment | null): string | null => (a && "local" in a ? a.local : null);

/** One sentence for the person: what to do by hand, when Desk could not check the step after a yes and so does not ask. */
function byHand(action: LiveAction, risk: LiveRisk | null): string {
  switch (action.type) {
    case "click": {
      const what = oneLine(risk?.label || action.why || "", MAX_NAME_CHARS);
      return what
        ? `Kliknij sam „${what}”: Desk nie może sprawdzić tego miejsca, więc nie pyta o zgodę.`
        : "Kliknij sam w zaznaczone miejsce: Desk nie może go sprawdzić, więc nie pyta o zgodę.";
    }
    case "type":
      return `Wpisz sam „${oneLine(action.text, MAX_NAME_CHARS)}”: Desk nie może sprawdzić tego pola, więc nie pyta o zgodę.`;
    case "key":
      return `Naciśnij sam ${action.key}: Desk nie może sprawdzić, co to zrobi, więc nie pyta o zgodę.`;
    default:
      return "Zrób ten krok sam: Desk nie może go sprawdzić, więc nie pyta o zgodę.";
  }
}

const sameTarget = (a: LiveTarget | null, b: LiveTarget | null): boolean =>
  a?.id != null && b?.id != null ? a.id === b.id && a.app === b.app : a?.app === b?.app && a?.window === b?.window;
const message = (e: unknown): string => String(e instanceof Error ? e.message : e);
const percent = (p: { x: number; y: number }, shot: ScreenCapture) => ({ x: (p.x / shot.width) * 100, y: (p.y / shot.height) * 100 });

class Stopped extends Error {}

/** Nothing can be done on the Mac until the person changes something, for example gives a permission. */
export class LiveBlocked extends Error {}

/** Desk did not click, because the person was moving the mouse at that moment. */
export class LiveTaken extends Error {}

/** The answer of the agent on its way. */
class Incoming {
  ended = false;
  failure: { error: unknown } | null = null;
  /** The agent has got the question. */
  heard = false;
  /** Desk wants no more of it. */
  dropped = false;
  private wakes: (() => void)[] = [];
  constructor(readonly reply: LiveReply, private readonly began: () => void) {}

  hear = (text: string) => {
    if (this.ended || this.dropped || !text) return;
    if (!this.heard) this.began();
    this.heard = true;
    this.reply.feed(text);
    this.nudge();
  };
  finish = (text: string) => {
    if (this.ended) return;
    if (text && !this.heard) {
      this.began();
      this.heard = true;
    }
    this.reply.end(text);
    this.ended = true;
    this.nudge();
  };
  fail = (error: unknown) => {
    this.ended = true;
    this.failure = { error };
    this.nudge();
  };
  nudge = () => {
    for (const wake of this.wakes.splice(0)) wake();
  };
  /** Until there is more of it, it ends, or the work is cut short. */
  more = () => new Promise<void>((r) => void this.wakes.push(r));
}

/** The front window as Desk last saw it. */
interface Glance {
  look: ScreenLook;
  /** All of the window was read; otherwise only the program and the window are known. */
  whole: boolean;
  target: LiveTarget | null;
  at: number;
}

/** What one answer of the agent works on. */
interface View {
  shot: ScreenCapture;
  target: LiveTarget | null;
  /** The list that went to the agent in place of the picture. */
  asked: ScreenLook | null;
  /** The list as it is now, and as it was right before the last step. */
  now: ScreenLook | null;
  base: ScreenLook | null;
  at: number;
  /** The last step was to open the application with these names: it, and no other, may come to the front. */
  opened: string[] | null;
  /** A step has run since the agent saw the window. */
  acted: boolean;
  /** The last step has brought up another window. */
  moved: boolean;
}

interface Run {
  executed: number;
  acted: number;
  /** Desk has seen the effect of the last step. */
  verified: boolean;
  opened: Opened | null;
  /**
   * What ended it before the plan did: "cut" by the person or a setting, "view" for the agent to look again, "refused" by
   * the Mac, "denied" by the person, "handed" to the person because Desk could not keep a yes to it.
   */
  stopped: "cut" | "view" | "refused" | "denied" | "handed" | null;
}

type DrawAction = Extract<LiveAction, { type: "draw" }>;
/** A drawing that the person has agreed to, and how far it is. */
interface Job {
  action: DrawAction;
  /** Moved along with the window. */
  shot: ScreenCapture;
  target: LiveTarget & { id: number };
  place: Box;
  next: number;
  /** Of the next stroke, when it was cut short. */
  part: number;
  /** What each brush and colour was when the person said yes (`pickMark`). */
  picks: Map<string, string>;
  /** They were told that the program does not say what is on the canvas. */
  vague: boolean;
}

const pickKey = (p: Spot) => `${p.x},${p.y}`;
/** The very thing at that place, and what a press of it means. */
const pickMark = (met: ScreenMet, risk: LiveRisk | null) => JSON.stringify([met.mark, risk?.kind ?? "", risk?.label ?? ""]);

type Opened = { apps: string[] } | { url: string; target: LiveTarget };
type LiveTask = {
  utterance: string;
  say: string;
  acted: number;
  denied: boolean;
  address: { url: string; target: LiveTarget } | null;
};

export class LiveSession {
  private state: LiveState = IDLE_STATE;
  private listeners = new Set<() => void>();
  private opts: LiveOptions = { ...DEFAULT_OPTIONS };
  private runId = 0;
  private startedAt = 0;
  private pending: string | null = null;
  /** Tasks said while another one ran, in the order they were said. */
  private queue: { id: number; text: string }[] = [];
  private heardCount = 0;
  /** Why Desk did not do the last command itself, when the core told. */
  private unable = "";
  /** The person said "stop": the task that runs is over, whatever the loop was doing. */
  private dropTask = false;
  private wake: (() => void) | null = null;
  private resumeWake: (() => void) | null = null;
  private consentWake: ((v: "allow" | "always" | "deny" | "cancel") => void) | null = null;
  private streamWake: (() => void) | null = null;
  private trusted = false;
  private epoch = 0;
  /** What has cut the work short last. */
  private cutBy: "hands" | "words" | "stop" | "queue" = "hands";
  private expected: { x: number; y: number } | null = null;
  private lastActionAt = 0;
  /** Desk itself moves the pointer or types, or the person has just agreed to it with the mouse in their hand. */
  private ownHand = false;
  private resting: RestingHands | null = null;
  private returning = false;
  /** What is not finished goes on after a pause, without another question. */
  private job: Job | null = null;
  /** Of the drawing that is asked about now. */
  private agreedTo: Pick<Job, "picks" | "vague"> = { picks: new Map(), vague: false };
  private refusals = 0;
  private guarded: LiveGuard = "off";
  private stopPoll: (() => void) | null = null;
  private title = "";
  private log: string[] = [];

  constructor(private deps: LiveDeps) {}

  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => void this.listeners.delete(l);
  };
  getState = (): LiveState => this.state;
  get active(): boolean {
    return this.state.phase !== "idle";
  }

  private set(p: Partial<LiveState>) {
    this.state = { ...this.state, ...p };
    this.listeners.forEach((l) => l());
  }
  private line(who: string, text: string, cls: LiveLine["cls"]) {
    if (text) this.set({ lines: [...this.state.lines, { who, text, cls }] });
  }
  /** From here on: what the person did before (typing the task, pressing a button) is not a takeover. */
  private handsOff() {
    this.expected = null;
    this.lastActionAt = this.deps.now();
  }
  /** Nothing that was begun before may happen from now on. */
  private cut(by: "hands" | "words" | "stop" | "queue" = "hands") {
    this.epoch++;
    this.cutBy = by;
    this.consentWake?.("cancel");
    this.streamWake?.();
  }
  /** The guard of the work that goes on after a pause. */
  private watched: Promise<void> = Promise.resolve();
  private async watch(mode: LiveGuard): Promise<void> {
    if (mode === this.guarded && mode !== "working") return;
    this.guarded = mode;
    const id = this.runId;
    try {
      await this.deps.guard(mode);
    } catch (e) {
      // Esc Esc unavailable: the Stop button still works, and the Mac refuses to be touched. Tell the person.
      if (this.alive(id)) this.set({ error: message(e) });
    }
  }
  private syncPoll() {
    if (this.active && this.opts.takeover) {
      if (!this.stopPoll) {
        this.handsOff();
        this.stopPoll = this.deps.every(POLL_MS, () => void (this.state.yielded ? this.tryReturn() : this.checkTakeover()));
      }
    } else if (this.stopPoll) {
      this.stopPoll();
      this.stopPoll = null;
    }
  }

  /** Updates effective session policy immediately; tightening Ask resets session trust and cancels in-flight actions. */
  updateOptions(patch: Partial<Omit<LiveOptions, "model">>): void {
    const prevAsk = this.opts.ask;
    this.opts = { ...this.opts, ...patch };
    if (patch.ask === true) {
      this.trusted = false;
      if (this.active) this.cut();
    } else if (patch.ask === false && prevAsk && this.active) {
      this.cut();
    }
    if (patch.takeover !== undefined && this.active) {
      this.syncPoll();
      // Nobody watches the hands any more, so nobody can tell when to go on.
      if (!this.opts.takeover && this.state.yielded) this.keepPause();
    }
    this.set({ options: { ...this.opts }, trusted: this.trusted, ...(patch.ask !== undefined && this.active ? { consent: null, cursor: null } : {}) });
  }

  /** Starts a session. The agent only starts working with the first thing the person says. */
  async start(opts: LiveOptions): Promise<void> {
    if (this.active) return;
    this.opts = { ...opts };
    const id = ++this.runId;
    this.startedAt = this.deps.now();
    this.pending = null;
    this.queue = [];
    this.dropTask = false;
    this.trusted = false;
    this.epoch = 0;
    this.expected = null;
    this.lastActionAt = this.startedAt;
    this.ownHand = false;
    this.title = "";
    this.log = [];
    this.state = { ...IDLE_STATE, phase: "running", status: "listening", options: { ...this.opts }, trusted: false };
    this.listeners.forEach((l) => l());
    this.syncPoll();
    void this.loop(id);
  }

  /**
   * What the person said (voice final or typed). Nothing of it is lost, and no model is asked what it is for: "stop" ends
   * the task at once and "czekaj" pauses it; words that change the task that runs ("nie, w Brave") end the plan made
   * before them and go to it; anything else is a task of its own and waits its turn.
   */
  say(text: string) {
    const t = text.trim();
    if (!t || !this.active) return;
    const kind = spokenKind(t);
    const { phase, status } = this.state;
    const idle = phase === "running" && status === "listening";
    if (kind === "stop") return this.stopTask();
    if (kind === "wait") {
      if (!idle) this.pause();
      return;
    }
    if (kind === "resume" && phase === "paused") return this.resume();
    if (!idle && this.deps.rules) {
      const quick = parseQuick(t);
      // Volume does not touch windows, focus or pointer, so it can run right away without disturbing the active task.
      if (quick?.kind === "do" && quick.intent.kind === "volume") {
        void this.runSideCommand(this.runId, t, quick.intent);
        return;
      }
    }
    if (idle) {
      this.queue.push({ id: ++this.heardCount, text: t });
      this.set({ status: "looking", outcome: null, source: null });
    } else if (kind === "fix") {
      this.pending = this.pending ? `${this.pending} ${t}` : t;
      if (phase === "running") this.cut("words");
    } else {
      this.queue.push({ id: ++this.heardCount, text: t });
      // A new command said while a consent card is on screen dismisses the card without counting as a refusal.
      if (this.state.consent && phase === "running") this.cut("queue");
    }
    this.showWaiting();
    this.wake?.();
  }

  /** Runs a non-conflicting local command (e.g. volume) alongside an active task, without asking the model. */
  private async runSideCommand(id: number, text: string, intent: QuickIntent): Promise<void> {
    const rules = this.deps.rules;
    if (!rules) return;
    const found = await rules.plan(intent).catch(() => null);
    if (!this.alive(id) || !found || "refused" in found || found.risk || found.asks) return;
    const report = await rules.run(found.id).catch(() => null);
    if (!this.alive(id) || !report || report.state === "ask" || report.state === "gone") return;
    this.line("Ty", text, "ln-u");
    if (report.text) this.line("Desk", report.text, "ln-a");
    this.log.push(`Desk sam wykonał „${text}”: ${report.text}`);
  }

  /** Takes back what waits: one of it, or all. */
  forget(id?: number) {
    if (id === undefined || id === 0) this.pending = null;
    this.queue = id === undefined ? [] : this.queue.filter((q) => q.id !== id);
    this.showWaiting();
  }

  private showWaiting() {
    const fix: LiveWaiting[] = this.pending ? [{ id: 0, text: this.pending, kind: "fix" }] : [];
    this.set({ waiting: [...fix, ...this.queue.map((q) => ({ ...q, kind: "task" as const }))] });
  }

  /** "stop" said: the task that runs ends at once, with what waits after it. The session goes on listening. */
  private stopTask() {
    this.queue = [];
    this.pending = null;
    this.showWaiting();
    const { phase, status } = this.state;
    if (phase === "idle" || (phase === "running" && status === "listening")) return;
    this.dropTask = true;
    this.cut("stop");
    this.deps.interrupt();
    if (phase === "paused") {
      this.handsOff();
      this.goOn();
    }
  }

  stop(reason: StopReason = "user") {
    if (!this.active) return;
    this.runId++;
    this.job = null;
    this.pending = null;
    this.queue = [];
    this.dropTask = false;
    this.trusted = false;
    this.stopPoll?.();
    this.stopPoll = null;
    this.wake?.();
    this.resumeWake?.();
    this.cut();
    this.deps.interrupt();
    void this.watch("off");
    const s = this.state;
    if (s.steps > 0 || s.actions > 0 || this.title) {
      this.deps.save({
        id: `live-${this.startedAt}`,
        title: this.title || "Sesja na żywo",
        startedAt: this.startedAt,
        durationMs: this.deps.now() - this.startedAt,
        model: this.opts.model,
        steps: s.steps,
        actions: s.actions,
        log: this.log,
      });
    }
    // "Do not ask" holds for one session: the next one asks unless the person says so again.
    this.opts.ask = true;
    this.state = {
      ...IDLE_STATE,
      shot: null,
      lines: s.lines,
      steps: s.steps,
      actions: s.actions,
      stopReason: reason,
      error: reason === "error" ? s.error : null,
      blocked: s.blocked,
      options: { ...this.opts },
      trusted: false,
    };
    this.listeners.forEach((l) => l());
  }

  /** The person's own pause: it lasts until they end it, also when Desk had already let go of the mouse. */
  pause() {
    if (this.state.yielded) return this.keepPause();
    this.halt(false);
  }

  /** The pause that Desk began becomes one that only the person ends. */
  private keepPause() {
    this.set({ yielded: false });
    void this.watch("listening");
  }

  private halt(yielded: boolean) {
    if (this.state.phase !== "running") return;
    this.cut();
    const { drawing } = this.state;
    this.set({ phase: "paused", yielded, consent: null, cursor: null, drawing: drawing && { ...drawing, halt: drawing.halt ?? "paused" } });
    this.resting = yielded ? new RestingHands(this.deps.now()) : null;
    void this.watch(yielded ? "yielded" : "listening");
  }

  resume() {
    if (this.state.phase !== "paused") return;
    this.handsOff();
    if (this.state.status !== "listening") this.watched = this.watch("working");
    this.goOn();
  }

  private goOn() {
    this.set({ phase: "running", yielded: false });
    this.resumeWake?.();
  }

  /** One poll while the person has the mouse; public for the timer and the tests. The work starts from a new look. */
  async tryReturn(): Promise<void> {
    if (this.returning || !this.state.yielded || this.state.phase !== "paused") return;
    const id = this.runId;
    const epoch = this.epoch;
    const mine = () => this.alive(id) && this.epoch === epoch && this.state.yielded && this.state.phase === "paused";
    this.returning = true;
    try {
      const a = await this.deps.activity();
      if (!mine() || !this.resting?.rested(a, this.deps.now())) return;
      // From here on a pause or Stop has to tell the core again, whatever it knew before.
      this.guarded = "returning";
      let allowed = true;
      await this.deps.guard("returning").catch(() => (allowed = false));
      if (!mine()) {
        // The person's own pause came first: the core must not be left working. (Stop and "Wznów" have told it already.)
        if (allowed && this.alive(id) && this.getState().phase === "paused") {
          this.guarded = "working";
          await this.watch("listening");
        }
        return;
      }
      if (!allowed) {
        // Esc Esc has been pressed, or it cannot be watched: only the person can end this pause.
        this.guarded = "returning";
        this.keepPause();
        return;
      }
      this.guarded = "working";
      this.watched = Promise.resolve();
      this.handsOff();
      this.goOn();
    } catch {
      /* no reading: the person still has the mouse */
    } finally {
      this.returning = false;
    }
  }

  allow(always = false, frame?: string) {
    if (this.state.phase !== "running" || !this.consentWake) return;
    if (frame !== undefined && this.state.consent?.frame !== frame) return;
    // A question about something risky is answered for this step only.
    always &&= !this.state.consent?.risk;
    if (always) {
      this.trusted = true;
      this.set({ trusted: true });
    }
    this.consentWake(always ? "always" : "allow");
  }
  deny(frame?: string) {
    if (this.state.phase !== "running" || !this.consentWake) return;
    if (frame !== undefined && this.state.consent?.frame !== frame) return;
    this.consentWake("deny");
  }

  /**
   * One poll of the takeover watcher; public so the timer and tests call the same code. It matters only while
   * Desk acts without asking: an action that waits for the person's consent cannot surprise them, and they have
   * to move the mouse to give it. The timer (no epoch) looks only between Desk's own movements, because a click
   * carries the pointer along.
   */
  async checkTakeover(expectedEpoch?: number): Promise<boolean> {
    if (this.state.phase !== "running" || !this.opts.takeover || (this.asks("click") && !this.opts.preview)) return false;
    const skip = () => expectedEpoch === undefined && (this.state.status === "listening" || this.state.consent !== null || this.ownHand);
    if (skip()) return false;
    const id = this.runId;
    const epoch = expectedEpoch ?? this.epoch;
    if (this.epoch !== epoch) return true;
    const acted = this.lastActionAt;
    try {
      const a = await this.deps.activity();
      if (!this.alive(id) || this.state.phase !== "running" || this.epoch !== epoch) return false;
      // Desk has moved meanwhile, or the person has answered a question: the reading is about something else.
      if (skip() || this.lastActionAt !== acted) return false;
      if (this.expected === null) this.expected = { x: a.x, y: a.y };
      if (tookOver(this.expected, a, (this.deps.now() - this.lastActionAt) / 1000)) {
        this.halt(true);
        return true;
      }
    } catch {
      /* no reading: do not pause on a failed poll */
    }
    return false;
  }

  // ── loop ──────────────────────────────────────────────────────────────

  private alive(id: number) {
    return this.runId === id && this.active;
  }

  private current(id: number, epoch: number) {
    return this.alive(id) && this.epoch === epoch && this.state.phase === "running";
  }

  private asks(type: LiveAction["type"]): boolean {
    return this.opts.ask && !this.opts.free && !this.trusted && !this.opts.preview && !(this.opts.freeClicks && type === "click");
  }

  private waitUtterance(id: number): Promise<string | null> {
    return new Promise((resolve) => {
      const check = () => {
        if (!this.alive(id)) return resolve(null);
        const next = this.pending ?? this.queue.shift()?.text ?? null;
        if (next) {
          this.pending = null;
          this.wake = null;
          this.showWaiting();
          if (this.state.status === "listening") this.set({ status: "looking", outcome: null, source: null });
          return resolve(next);
        }
      };
      this.wake = check;
      if (!this.pending && !this.queue.length) {
        this.set({ status: "listening" });
        void this.watch("listening");
      }
      check();
    });
  }

  private async untilRunning(id: number): Promise<boolean> {
    while (this.alive(id) && this.state.phase === "paused") {
      await new Promise<void>((r) => (this.resumeWake = r));
      // Only from then on Esc Esc can stop it, and the core lets it act.
      await this.watched;
    }
    return this.alive(id);
  }

  /** The window that gets this action: for a click the one at its place, for anything else the one in front. */
  private async receiver(action: LiveAction, shot: ScreenCapture, front: LiveTarget | null): Promise<LiveTarget | null> {
    const at = action.type === "draw" ? { type: "click" as const, ...middleOfBox(action.canvas), button: "left" as const, double: false, why: "" } : action;
    return at.type === "click" && this.deps.under ? this.deps.under(at, shot).catch(() => null) : front;
  }

  /** What lies at these points; null when it was not all read, also a moment later. */
  private async under(points: Spot[], shot: ScreenCapture, window: number): Promise<ScreenMet[] | null> {
    const ask = () => this.deps.hand?.under(points, shot, window).catch(() => null) ?? null;
    let met = await ask();
    if (!met) {
      await this.deps.sleep(LOOK_AGAIN_MS);
      met = await ask();
    }
    return met?.length === points.length ? met : null;
  }

  /** The brushes and colours that a drawing would press, or why it may not begin. One without a name is for the person to judge. */
  private async checkPicks(action: DrawAction, shot: ScreenCapture, window: number): Promise<Map<string, string> | string> {
    const marks = new Map<string, string>();
    const picks = picksOf(action);
    if (!picks.length) return marks;
    const met = await this.under(picks, shot, window);
    if (!met) return UNREAD_CANVAS;
    for (const [i, pick] of picks.entries()) {
      const risk = riskIn(await this.riskOf({ type: "click", x: pick.x, y: pick.y, button: "left", double: false, why: pick.why }, shot));
      if (risk && risk.kind !== "unnamed") return `„${oneLine(risk.label, MAX_NAME_CHARS)}” to nie wybór koloru ani pędzla. Takie kliknięcie podaj osobno.`;
      if (!met[i].mark) return "w miejscu koloru albo pędzla nic nie ma";
      marks.set(pickKey(pick), pickMark(met[i], risk));
    }
    return marks;
  }

  /**
   * Why these strokes may not be drawn: one begins or ends on something that takes a press. Otherwise whether the program
   * leaves it to the person to say what lies there. A dot is a click, and so is a line that
   * comes back to where it began: without this a drawing could press what Desk asks about.
   */
  private async onControl(strokes: DrawStroke[], from: number, shot: ScreenCapture, window: number): Promise<string | { vague: boolean }> {
    const met = await this.under(strokes.flatMap(({ points }) => pressedAt(points, from)), shot, window);
    if (!met || met.some((m) => !m.mark)) return UNREAD_CANVAS;
    const hit = met.find((m) => m.press);
    return hit ? `kreska zaczyna się albo kończy na elemencie „${oneLine(hit.label, MAX_NAME_CHARS)}”, który można nacisnąć` : { vague: met.some((m) => m.vague) };
  }

  private riskOf(action: LiveAction, shot: ScreenCapture): Promise<LiveAssessment | null> {
    return this.deps.risk ? this.deps.risk(action, shot).catch(NOBODY_CAN_TELL) : Promise.resolve(null);
  }

  /**
   * Whether Desk can check after a yes what it would ask about now, by the same rules as the check after the yes. A risky
   * step needs the mark of its whole window (or of a program without any, with the window's number). An ordinary one
   * from the list is checked again on the list; one from the picture needs the native mark of its element.
   */
  private keepable(risk: LiveRisk | null, assessment: LiveAssessment | null, list: ScreenLook | null, agreed: LiveTarget | null): boolean {
    if (!this.deps.risk) return true;
    if (risk) return !!risk.seen && (risk.seen !== BLIND || agreed?.id != null);
    if (proofIn(assessment)) return agreed?.id != null && !!agreed.app;
    return !!list || !assessment;
  }

  /**
   * What the core can do by itself. "agent": not such a command, or nothing was done and an agent may try. After a
   * step whose end nobody knows there is no second try.
   */
  private async command(
    id: number, epoch: number, text: string, task: LiveTask,
  ): Promise<"done" | "agent" | "interrupted"> {
    this.unable = "";
    const rules = this.deps.rules;
    const command = rules && parseQuick(text);
    if (!rules || command?.kind !== "do") return "agent";
    // Reading the window takes a moment too: the person sees it at once, not silence.
    this.set({ status: "looking", doing: null, source: "Desk" });
    const found = await rules.plan(command.intent).catch((e) => {
      this.unable = message(e);
      return null;
    });
    if (!this.alive(id)) return "done";
    if (!this.current(id, epoch)) return "interrupted";
    if (!found) return "agent";
    const finish = (say: string, done = true, speak: LiveOutcome["speak"] = done ? "status" : "trouble") => {
      this.line("Desk", say, "ln-a");
      this.set({ doing: null, ...(!this.pending && !this.queue.length && { outcome: this.outcome(task, done, say, speak) }) });
      return "done" as const;
    };
    if ("refused" in found) return finish(found.refused, true, "trouble");
    let plan = found;
    /** The core said that the yes no longer holds: whatever the settings are, it is asked again. */
    let again = false;
    for (;;) {
      const needed = again || plan.risk !== null || (plan.asks !== null && this.asks(plan.asks));
      let action: LiveAction = command.intent.kind === "type"
        ? { type: "type", text: command.intent.text, why: plan.label }
        : { type: "click", x: 0, y: 0, button: "left", double: false, why: plan.label };
      let shot: ScreenCapture | null = null;
      // A picture only to show where the step goes: for the question, or for the preview.
      if (needed || (this.opts.preview && plan.asks)) {
        const words = this.deps.blind ? await this.deps.blind() : false;
        shot = words ? noPicture(plan) : await this.deps.capture();
        if (!this.alive(id)) return "done";
        if (!this.current(id, epoch)) return "interrupted";
        if (action.type === "click") action = { ...action, ...(words ? { x: plan.x, y: plan.y } : toPicturePoint(plan, shot)) };
        if (!words) this.set({ shot });
      }
      if (this.opts.preview) {
        if (shot && plan.asks) this.set({ labels: [{ ...percent(toPicturePoint(plan, shot), shot), text: plan.label }] });
        this.line("Desk", `Podgląd: ${text}`, "ln-a");
        this.set({ outcome: this.outcome(task, true, "", "status") });
        return "done";
      }
      if (needed && shot) {
        const risk: LiveRisk | null = plan.risk && { kind: plan.risk, label: plan.label, about: "" };
        const verdict = await this.consent(action, shot, { app: plan.app, window: plan.window }, risk);
        if (!this.alive(id)) return "done";
        if (verdict === "deny") {
          task.denied = true;
          if (!this.pending && !this.queue.length) this.set({ outcome: this.outcome(task, true, task.say, "status") });
          return "done";
        }
        if (!this.current(id, epoch) || verdict === "cancel") return "interrupted";
        task.denied = false;
      }
      if (!(await this.untilRunning(id))) return "done";
      if (!this.current(id, epoch) || (await this.checkTakeover(epoch))) return "interrupted";
      if (!this.current(id, epoch)) return "interrupted";
      if (this.state.actions >= MAX_SESSION_ACTIONS) {
        this.fail(id, "limit");
        return "done";
      }
      this.set({ status: "acting", doing: action });
      let report: QuickReport;
      this.ownHand = true;
      try {
        report = await rules.run(plan.id);
      } catch (e) {
        // An error means that nothing was done.
        if (!this.alive(id)) return "done";
        this.unable = message(e);
        this.set({ doing: null });
        return this.current(id, epoch) ? "agent" : "interrupted";
      } finally {
        if (this.alive(id)) this.ownHand = false;
      }
      if (!this.alive(id)) return "done";
      if (report.state === "ask" && report.plan) {
        plan = report.plan;
        again = true;
        if (!this.current(id, epoch)) return "interrupted";
        continue;
      }
      if (report.state === "gone") {
        this.unable = report.text;
        this.set({ doing: null });
        return this.current(id, epoch) ? "agent" : "interrupted";
      }
      this.handsOff();
      task.acted++;
      const note = `Desk sam wykonał „${text}”: ${report.text}`;
      this.log.push(note);
      this.set({ actions: this.state.actions + 1 });
      // Whatever nobody could check has not passed for done.
      return finish(report.text, report.state === "done");
    }
  }

  private consent(
    action: LiveAction, shot: ScreenCapture, target: LiveTarget | null, risk: LiveRisk | null,
  ): Promise<"allow" | "always" | "deny" | "cancel"> {
    const words = shot.path.startsWith("words:");
    this.set({
      consent: {
        action,
        // Without a picture the place says nothing; the core has found it by this very name.
        text: words && action.type === "click" ? `kliknąć „${oneLine(action.why, MAX_NAME_CHARS)}”` : consentText(action),
        frame: shot.path,
        display: words ? "" : `${shot.screenWidth}x${shot.screenHeight}`,
        target: target && { ...target, app: oneLine(target.app, MAX_NAME_CHARS), window: oneLine(target.window, MAX_NAME_CHARS) },
        risk: risk && { kind: risk.kind, label: oneLine(risk.label, MAX_NAME_CHARS), about: oneLine(risk.about, 120) },
        ...(action.type === "draw" && this.agreedTo.vague && { vague: true, text: `${consentText(action)}. ${VAGUE_CANVAS}` }),
        at: this.deps.now(),
      },
      // The person sees where the click will land (the cursor marker) next to the card, not only the agent's words.
      cursor: action.type === "click" && !words ? percent(action, shot) : null,
    });
    return new Promise((resolve) => {
      this.consentWake = (v) => {
        this.consentWake = null;
        this.handsOff();
        this.set({ consent: null, cursor: null });
        resolve(v);
      };
    });
  }

  private async loop(id: number) {
    let first = true;
    let continuing = false;
    /** What the agent has not been told yet. */
    let notes: string[] = [];
    let idleSteps = 0;
    let badReplies = 0;
    let picture = false;
    let task: LiveTask = { utterance: "", say: "", acted: 0, denied: false, address: null };
    /** What the person said and the agent has not heard yet. */
    let unsent: string | null = null;
    /** The work was cut short: by the person's hands, new words or a setting. False when the session is over. */
    const goOn = async (): Promise<boolean> => {
      if (!(await this.untilRunning(id))) return false;
      if (this.job && !this.dropTask && this.cutBy === "hands") {
        continuing = true;
        return true;
      }
      if (this.job) {
        notes.push(`przerwano rysunek „${this.job.action.why}”: jest ${this.job.next} z ${this.job.action.strokes.length} pociągnięć`);
        this.dropJob();
      }
      if (this.dropTask) {
        // "stop": the task is over. The agent hears of it with the next task.
        this.dropTask = false;
        continuing = false;
        unsent = null;
        if (notes.at(-1) !== STOPPED) notes.push(STOPPED);
        this.line("Desk", "Zatrzymane.", "ln-a");
        this.set({ doing: null, consent: null, cursor: null, labels: [], outcome: { ...this.outcome(task, false, "Zatrzymane.", "status"), stopped: true } });
        return true;
      }
      if (this.cutBy === "queue") {
        // A new command arrived during a consent question: dismiss the question (not a denial) and start the next queued task.
        continuing = false;
        unsent = null;
        if (notes.at(-1) !== MOVED_ON) notes.push(MOVED_ON);
        this.set({ doing: null, consent: null, cursor: null, labels: [] });
        return true;
      }
      const why = this.cutBy === "words" ? NEW_WORDS : TAKEN;
      if (notes.at(-1) !== why) notes.push(why);
      // Words for the task that runs go to it; the agent hears them with the rest of the task when it has not yet.
      continuing = true;
      return true;
    };
    try {
      while (this.alive(id)) {
        const fresh = !continuing;
        if (fresh) {
          unsent = await this.waitUtterance(id);
          if (unsent === null) return;
          if (!this.title) this.title = unsent.slice(0, 52);
          this.line("Ty", unsent, "ln-u");
          idleSteps = 0;
          task = { utterance: unsent, say: "", acted: 0, denied: false, address: null };
          this.refusals = 0;
          this.handsOff();
          if (!(await this.untilRunning(id))) return;
          await this.watch("working");
          if (!this.alive(id)) return;
        } else if (this.pending) {
          this.line("Ty", this.pending, "ln-u");
          task.utterance = task.utterance ? `${task.utterance} ${this.pending}` : this.pending;
          unsent = unsent ? `${unsent} ${this.pending}` : this.pending;
          this.pending = null;
          this.showWaiting();
        }
        if (!(await this.untilRunning(id))) return;
        const epoch = this.epoch;
        if (this.dropTask || !this.current(id, epoch)) {
          if (!(await goOn())) return;
          continue;
        }

        if (this.job) {
          const ended = await this.drawOn(id, epoch, notes);
          if (!this.alive(id)) return;
          if (ended === "interrupted") {
            if (!(await goOn())) return;
            continue;
          }
          if (ended === "done") task.acted++;
          // The agent looks at what has come of it.
        }

        // Without pictures no agent takes over, so words cut short by the person's hands are a command again after the pause.
        const alone = (await this.deps.blind?.().catch(() => false)) === true;
        if (!this.alive(id)) return;
        if (!this.current(id, epoch)) {
          if (!(await goOn())) return;
          continue;
        }
        if (alone) continuing = false;
        if ((fresh || alone) && unsent) {
          this.set({ labels: [] });
          const ran = await this.command(id, epoch, unsent, task);
          if (!this.alive(id)) return;
          if (ran === "done") {
            unsent = null;
            continue;
          }
          if (ran === "interrupted") {
            if (!(await goOn())) return;
            continue;
          }
        }
        // An agent would only fail without a picture, and that would end the session.
        if (alone) {
          const say = this.unable || (unsent && unsent.length > LONGEST ? TOO_LONG : NOT_ALONE);
          unsent = null;
          this.line("Desk", say, "ln-a");
          this.set({ doing: null, ...(!this.pending && !this.queue.length && { outcome: this.outcome(task, false, say, "trouble") }) });
          continue;
        }

        this.set({ status: "looking", labels: [], consent: null, doing: null, source: null });
        const view = await this.view(id, epoch);
        if (!this.alive(id)) return;
        if (!view || !this.current(id, epoch)) {
          if (!(await goOn())) return;
          continue;
        }
        if (picture) view.asked = null;
        picture = false;

        let incoming: Incoming;
        let run: Run;
        for (;;) {
          this.set({ shot: view.shot, cursor: null, status: first ? "connecting" : "thinking", steps: this.state.steps + 1 });
          const sent = notes;
          notes = [];
          incoming = this.question(id, epoch, buildStepPrompt({ first, utterance: unsent, notes: sent, look: view.asked ?? undefined }), view);
          run = await this.carryOut(id, epoch, incoming, view, task, notes);
          if (!this.alive(id)) return;
          const askPicture = !run.stopped && !incoming.failure && !run.executed && view.asked !== null && incoming.reply.look;
          if (incoming.heard) first = false;
          else notes = [...sent, ...notes];
          if (!askPicture) {
            if (incoming.heard) unsent = null;
            break;
          }
          // The same step again, with the picture.
          view.asked = null;
        }
        if (run.stopped && !incoming.ended) {
          incoming.dropped = true;
          this.deps.interrupt();
        }
        if (run.stopped === "cut") {
          this.set({ doing: null });
          if (!(await goOn())) return;
          continue;
        }
        if (incoming.failure && !run.stopped) throw incoming.failure.error;

        const { reply } = incoming;
        if (!run.stopped && reply.error) {
          if (++badReplies > MAX_BAD_REPLIES) throw new Error("Agent odpowiada w złym formacie (oczekiwany JSON).");
          notes.push(`Odpowiedź nie była poprawnym obiektem JSON (${reply.error}). Odpowiedz samym obiektem JSON z polami actions, done, say.`);
          this.set({ doing: null });
          continuing = true;
          continue;
        }
        badReplies = 0;
        if (!run.stopped) notes.push(...reply.rejected.map((r) => `odrzucono: ${r}`));
        // Asked for with a picture already there, it means that the screen is not ready: a moment later there is a new one.
        if (reply.look && !run.stopped) notes.push("Oto nowy widok ekranu.");
        picture = reply.look;

        let done = false;
        if (!run.stopped && reply.done) {
          // Nothing was touched after the look on which the agent says so, or Desk sees it for itself
          // (only when the utterance had no further step after opening the app or page).
          const canConfirm = run.opened && !hasFollowUp(task.utterance, "apps" in run.opened ? "app" : "url");
          const confirmed = canConfirm && await this.confirmOpening(id, epoch, run.opened!);
          const open = confirmed || !run.acted ? null : view.asked && run.verified ? await this.calm(id, epoch, view) : UNCHECKED;
          if (!this.alive(id)) return;
          if (!this.current(id, epoch)) {
            this.set({ doing: null });
            if (!(await goOn())) return;
            continue;
          }
          if (open) notes.push(open);
          done = open === null;
        }
        this.set({ doing: null });
        // Words about how it went count only when it went so.
        if (!reply.saidFirst && !run.stopped && !reply.spoiled && (done || !reply.done)) this.hearWords(reply.say, task);

        // The hand that moved right after the last step is noticed before the next question, not after it.
        if (run.acted && !done && ((await this.checkTakeover(epoch)) || !this.current(id, epoch))) {
          if (!this.alive(id) || !(await goOn())) return;
          continue;
        }

        idleSteps = run.executed ? 0 : idleSteps + 1;
        const refusedByPerson = run.stopped === "denied" && reply.done;
        // Handed to the person: the task waits for them, not for another turn of the agent.
        const handed = run.stopped === "handed";
        continuing = !done && !refusedByPerson && !handed && (run.stopped !== null || reply.done || notes.length + run.executed > 0) && idleSteps < MAX_IDLE_STEPS;
        // Something new said in the meantime replaces or follows the task: it goes on without an ending.
        if (!continuing && !this.pending && !this.queue.length) {
          const speak: LiveOutcome["speak"] = handed || (!done && !refusedByPerson) || reply.trouble
            ? "trouble"
            : reply.answer
              ? "answer"
              : "status";
          this.set({ outcome: this.outcome(task, done || refusedByPerson, task.say, speak) });
        }
        if (continuing && (run.executed || reply.look) && !view.asked && this.current(id, epoch)) await this.deps.settle();
      }
    } catch (e) {
      if (e instanceof Stopped || !this.alive(id)) return;
      this.set({ blocked: e instanceof LiveBlocked });
      this.fail(id, "error", message(e));
    }
  }

  private fail(id: number, reason: StopReason, error?: string) {
    if (!this.alive(id)) return;
    if (error) this.set({ error });
    this.stop(reason);
  }

  private hearWords(say: string, task: { say: string }) {
    this.line(this.opts.model || "Agent", say, "ln-a");
    if (say) task.say = say;
  }

  private outcome(task: LiveTask, done: boolean, say = task.say, speak: LiveOutcome["speak"] = "status"): LiveOutcome {
    return { say, acted: task.acted, denied: task.denied, done, speak };
  }

  /** For the last step of a finished plan, a native check can replace another model turn. */
  private async confirmOpening(id: number, epoch: number, opened: Opened): Promise<boolean> {
    if (!this.deps.target || ("url" in opened && !this.deps.pageMatches)) return false;
    const began = this.deps.now();
    while (this.current(id, epoch)) {
      const current = await this.deps.target().catch(() => null);
      if (!this.current(id, epoch)) return false;
      if ("apps" in opened) {
        if (current && isCalled(current.app, opened.apps)) return true;
      } else {
        if (!sameTarget(opened.target, current)) return false;
        if (await this.deps.pageMatches!(opened.url).catch(() => false)) return this.current(id, epoch);
      }
      if (this.deps.now() - began >= OPEN_CONFIRM_MS) return false;
      await this.deps.sleep(LOOK_AGAIN_MS);
    }
    return false;
  }

  /** The picture and the list of the front window, taken at the same time; null when the work was cut short. */
  private async view(id: number, epoch: number): Promise<View | null> {
    // Read while the screenshot is taken: the list goes to the agent in its place when it says enough.
    const looking = this.deps.look?.().catch(() => null);
    const shot = await this.deps.capture();
    if (!this.current(id, epoch)) return null;
    const target = shot.targetApp
      ? { app: shot.targetApp, window: shot.targetWindow ?? "", id: shot.targetId }
      : ((await this.deps.target?.().catch(() => null)) ?? null);
    const read = (await looking) ?? null;
    const asked = read && usableLook(read, shot);
    return { shot, target, asked, now: asked, base: asked, at: this.deps.now(), opened: null, acted: false, moved: false };
  }

  private ahead: { at: number; glance: Promise<Glance | null> } | null = null;
  private question(id: number, epoch: number, prompt: string, view: View): Incoming {
    const list = view.asked;
    this.ahead = null;
    const incoming = new Incoming(new LiveReply(view.shot, list?.items), () => {
      // The first step will want to know what is there now: this look is ready when the step is.
      if (!this.current(id, epoch)) return;
      this.set({ source: this.opts.model || "Agent" });
      if (list) this.ahead = { at: this.deps.now(), glance: this.glance(view.shot) };
    });
    this.streamWake = incoming.nudge;
    void this.deps
      .ask(prompt, list ? null : view.shot.path, () => this.current(id, epoch) && !incoming.dropped, incoming.hear)
      .then(incoming.finish, incoming.fail);
    return incoming;
  }

  /** The front window as it is now; null when it changed under the look or could not be read. */
  private async glance(shot: ScreenCapture): Promise<Glance | null> {
    const front = () => (this.deps.target ? this.deps.target().catch(() => null) : Promise.resolve(null));
    const before = await front();
    const look = (await this.deps.look?.().catch(() => null)) ?? null;
    const target = await front();
    if (!look || !sameTarget(before, target)) return null;
    const whole = wholeLook(look, shot);
    return { look: whole ?? { ...look, items: [] }, whole: whole !== null, target, at: this.deps.now() };
  }

  /** Whether the plan goes on, and why not. */
  private async find(
    id: number, epoch: number, step: PlanStep, view: View, asked: ScreenLook, base: ScreenLook,
  ): Promise<{ item: LookItem | null } | { why: string } | "cut"> {
    const began = this.deps.now();
    const placed = step.named !== undefined || step.item !== undefined;
    const wait = step.named ? WAIT_NAMED_MS : WAIT_LISTED_MS;
    let strangerSince: number | null = null;
    // Also what the last step has brought up is looked at with this step in mind.
    let known = view.now !== null && !view.opened && this.deps.now() - view.at <= FRESH_MS && !surprise(base, view.now, null, step, asked);
    const found = (item: LookItem | null) => {
      view.base = view.now;
      view.moved = false;
      return { item };
    };
    for (;;) {
      let why: string | null = null;
      if (!known) {
        const ahead = this.ahead;
        this.ahead = null;
        const waited = this.deps.now() - began;
        let glance: Glance | null;
        if (view.opened) {
          // Another program may be on another display: the picture is taken anew too, for the places on it.
          const next = await this.view(id, epoch);
          if (!next || !this.current(id, epoch)) return "cut";
          glance = next.asked && { look: next.asked, whole: true, target: next.target, at: next.at };
          if (glance) {
            view.shot = next.shot;
            this.set({ shot: next.shot });
          }
        } else {
          glance = await (ahead && this.deps.now() - ahead.at <= FRESH_MS * 2 ? ahead.glance : this.glance(view.shot));
          if (!this.current(id, epoch)) return "cut";
        }
        if (glance) {
          const came = surprise(base, glance.look, view.opened, step, asked);
          if (came?.sure) return came;
          if (came) {
            strangerSince ??= this.deps.now();
            if (this.deps.now() - strangerSince >= WAIT_WINDOW_MS) return came;
            why = came.why;
          } else if (glance.whole) {
            // Another window of the same program: only after a step of Desk, and only for a thing found there by its name.
            const elsewhere = !view.opened && view.target !== null && !sameTarget(view.target, glance.target);
            const mayMove = view.acted && placed && view.target?.app === glance.target?.app;
            if (elsewhere && !mayMove) return { why: OTHER_WINDOW };
            if (view.opened) {
              view.moved = !sameTarget(view.target, glance.target);
              // From here on the plan is about this application, and the one before it is a stranger.
              base = glance.look;
            }
            view.now = glance.look;
            view.at = glance.at;
            view.target = glance.target ?? view.target;
            known = true;
          }
        }
        if (!known) {
          if (waited >= WAIT_NAMED_MS) return { why: why ?? UNREADABLE };
          await this.deps.sleep(LOOK_AGAIN_MS);
          if (!this.current(id, epoch)) return "cut";
          continue;
        }
        view.opened = null;
      }
      if (!placed) {
        // Text and keys go wherever the cursor is: in a window that has just come up, only into a field that waits for them.
        const ready = !view.moved || view.now!.items.some((i) => i.role === "field" && i.focused);
        return ready ? found(null) : { why: OTHER_WINDOW };
      }
      const place = locate(step, view.now!, asked);
      if (typeof place === "object") return found(place);
      if (place === "many" || this.deps.now() - began >= wait) return { why: `${lost(step, place)} Reszta planu nie została wykonana.` };
      known = false;
      await this.deps.sleep(LOOK_AGAIN_MS);
      if (!this.current(id, epoch)) return "cut";
    }
  }

  /** Looks until the effect of the step shows; otherwise what the agent is told. */
  private async verify(id: number, epoch: number, action: LiveAction, item: LookItem | null, before: ScreenLook, view: View, asked: ScreenLook): Promise<null | string | "cut"> {
    const began = this.deps.now();
    const { opened } = view;
    for (;;) {
      const glance = await this.glance(view.shot);
      if (!this.current(id, epoch)) return "cut";
      const came = glance && surprise(before, glance.look, opened, null, asked);
      if (glance) {
        if (came?.sure) return `${came.why} Reszta planu nie została wykonana.`;
        if ((glance.whole || opened) && worked(action, before, glance.look, item, opened)) {
          view.now = glance.look;
          view.at = glance.at;
          view.moved = !opened && view.target !== null && !sameTarget(view.target, glance.target);
          view.target = glance.target ?? view.target;
          return null;
        }
      }
      if (this.deps.now() - began >= EFFECT_MS[action.type]) {
        if (came) return `${came.why} Reszta planu nie została wykonana.`;
        return glance ? "Po tej akcji nic się nie zmieniło na ekranie, więc mogła nie zadziałać. Reszta planu nie została wykonana." : UNREADABLE;
      }
      await this.deps.sleep(LOOK_AGAIN_MS);
      if (!this.current(id, epoch)) return "cut";
    }
  }

  /** Waits until the screen rests after the last step. Null when nothing speaks against "done". */
  private async calm(id: number, epoch: number, view: View): Promise<string | null> {
    const began = this.deps.now();
    const base = view.base!;
    let look = view.now!;
    let since = view.at;
    for (;;) {
      const came = surprise(base, look, view.opened, null, view.asked!);
      if (came) return came.why;
      const now = this.deps.now();
      if (now - since >= STILL_MS && !isBusy(base, look)) return null;
      if (now - began >= CALM_MS) return UNCHECKED;
      await this.deps.sleep(LOOK_AGAIN_MS);
      if (!this.current(id, epoch)) return null;
      const glance = await this.glance(view.shot);
      if (!this.current(id, epoch)) return null;
      if (!glance?.whole) {
        since = this.deps.now();
        continue;
      }
      if (print(glance.look) !== print(look)) since = glance.at;
      look = glance.look;
    }
  }

  /**
   * Carries out the steps of an answer, each as soon as it is whole. Every one passes the same checks right before it
   * runs, whenever it was written.
   */
  private async carryOut(id: number, epoch: number, incoming: Incoming, view: View, task: LiveTask, notes: string[]): Promise<Run> {
    const { reply } = incoming;
    const { asked } = view;
    const run: Run = { executed: 0, acted: 0, verified: false, opened: null, stopped: null };
    const end = (stopped: Run["stopped"], why?: string): Run => {
      if (why) notes.push(why);
      run.stopped = stopped;
      return run;
    };
    const here = () => this.current(id, epoch);
    /** The picture has been used up: a step has run since, or a question with this picture has been answered. */
    let oldShot = false;
    let spoke = false;
    for (let idx = 0; ; idx++) {
      while (here() && !incoming.ended && !reply.spoiled && reply.steps.length <= idx) await incoming.more();
      if (!here()) return end("cut");
      if (!spoke && reply.saidFirst && !reply.spoiled) {
        spoke = true;
        this.hearWords(reply.say, task);
      }
      if (incoming.failure || reply.spoiled || reply.look || idx >= reply.steps.length) return run;
      const step = reply.steps[idx];
      let { action } = step;
      let item: LookItem | null = null;
      if (run.acted && !asked) return end("view", "Wykonano akcję mogącą zmienić ekran. Przed kolejną wykonuję nowy zrzut.");
      if (this.state.actions >= MAX_SESSION_ACTIONS) {
        this.fail(id, "limit");
        return end("cut");
      }
      if (asked && this.opts.preview) {
        // Nothing runs, so what the plan only expects never comes.
        const place = step.named || step.item ? locate(step, asked, asked) : null;
        if (typeof place === "string") {
          notes.push(`podgląd: ${nameOf(step)} pojawiłby się dopiero po poprzednich akcjach`);
          continue;
        }
        item = place;
      } else if (asked) {
        const found = await this.find(id, epoch, step, view, asked, view.base ?? asked);
        if (!here() || found === "cut") return end("cut");
        if ("why" in found) return end("view", found.why);
        item = found.item;
        // Something has changed since the picture was taken, for example while the agent was thinking.
        oldShot ||= print(view.now!) !== print(asked);
      }
      const put = () => {
        if (!item || !("x" in action)) return true;
        const middle = middleOf(item);
        action = { ...action, ...toPicturePoint(middle, view.shot) };
        return isInDisplay(middle, view.shot);
      };
      if (!put()) return end("view", lost(step, "none"));
      // A click from the list is already in the middle of its control.
      if (action.type === "click" && !asked && this.deps.aim) {
        // Before the question, so the person sees and agrees to the very place that gets the click.
        const place = await this.deps.aim(action, view.shot).catch(() => null);
        if (!here()) return end("cut");
        if (place) action = { ...action, ...place };
      }
      const touches = needsConsent(action);
      const drawn = action.type === "draw" ? action : null;
      const judged = touches && action.type !== "open";
      // What may send, publish, buy or delete is asked about in every mode.
      const assess = () => judged && !drawn && !this.opts.preview ? this.riskOf(action, view.shot) : Promise.resolve(null);
      if (drawn && !this.opts.preview) {
        const window = (await this.receiver(drawn, view.shot, view.target))?.id;
        if (!here()) return end("cut");
        if (window == null) return end("view", "nie narysowano: Desk nie wie, w którym oknie jest płótno");
        const picks = await this.checkPicks(drawn, view.shot, window);
        if (!here()) return end("cut");
        if (typeof picks === "string") return end("view", `nie narysowano: ${picks}`);
        const pressed = await this.onControl(drawn.strokes, 0, view.shot, window);
        if (!here()) return end("cut");
        if (typeof pressed === "string") return end("view", `nie narysowano: ${pressed}`);
        this.agreedTo = { picks, vague: pressed.vague };
      }
      let assessment: LiveAssessment | null = null;
      let risk: LiveRisk | null = null;
      let consents = false;
      let agreed: LiveTarget | null = null;
      /** Desk would not keep a yes to this step: it says what to do by hand, and asks nothing. */
      const handOver = (): Run => {
        const say = byHand(action, risk);
        this.line("Desk", say, "ln-a");
        task.say = say;
        if (action.type === "click") this.set({ cursor: percent(action, view.shot) });
        return end("handed", `Desk nie zapytał o zgodę i nie wykonał: ${consentText(action)}, bo nie może sprawdzić tego kroku po zgodzie. Nie ponawiaj go: użytkownik dostał prośbę, żeby zrobił to sam.`);
      };
      // Whether a yes can be kept is known before the question: one more reading, and then no question at all.
      for (let reading = 0; ; reading++) {
        const decide = () => {
          const found = riskIn(assessment);
          const plain = !found && !!assessment && "local" in assessment && assessment.plain === true;
          return { found, asks: found !== null || (drawn !== null && !this.opts.preview) || (touches && !plain && this.asks(action.type)) };
        };
        assessment = await assess();
        if (!here()) return end("cut");
        ({ found: risk, asks: consents } = decide());
        if (consents && oldShot) {
          // The person sees the place on a picture of the screen as it is, and answers for that picture.
          const shot = await this.deps.capture();
          if (!here()) return end("cut");
          view.shot = shot;
          oldShot = false;
          this.set({ shot });
          if (!put()) return end("view", lost(step, "none"));
          assessment = await assess();
          if (!here()) return end("cut");
          ({ found: risk, asks: consents } = decide());
        }
        agreed = consents ? await this.receiver(action, view.shot, view.target) : null;
        if (!here()) return end("cut");
        if (!consents || this.keepable(risk, assessment, asked, agreed)) break;
        if (reading >= 1) return handOver();
      }
      const askedAt = this.deps.now();
      if (consents) {
        oldShot = true;
        const verdict = await this.consent(action, view.shot, agreed, risk);
        if (!this.alive(id)) return end("cut");
        if (verdict === "deny") {
          task.denied = true;
          return end(here() ? "denied" : "cut", `użytkownik odrzucił: ${consentText(action)}`);
        }
        if (!here() || verdict === "cancel") return end("cut");
        task.denied = false;
        // The hand that has pressed "Zezwól" still holds the mouse.
        this.ownHand = true;
      }
      const refuse = (why: string) => {
        // A yes that Desk cannot keep after all: the person is told what to do by hand, and the agent does not retry.
        if (why === UNVERIFIED_RISK) return handOver();
        this.line("Desk", why, "ln-a");
        return end("view", why);
      };
      try {
        let partial = false;
        if (consents && asked && action.type !== "open") {
          let glance = await this.glance(view.shot);
          if (!here()) return end("cut");
          // One more reading: half of a big window is often read a moment later.
          if (!glance?.whole) glance = await this.glance(view.shot);
          if (!here()) return end("cut");
          if (glance?.whole) {
            const came = surprise(view.now!, glance.look, null, step, asked);
            const place = item && locate(step, glance.look, asked);
            const moved = item && (typeof place !== "object" || !place || Math.abs(place.x - item.x) > 4 || Math.abs(place.y - item.y) > 4);
            if (came || moved) return refuse(CHANGED);
            view.now = glance.look;
            view.at = glance.at;
          } else {
            partial = true;
            if (glance && surprise(view.now!, glance.look, null, step, asked)?.sure) return refuse(CHANGED);
          }
        }
        if (consents) this.handsOff();
        if (await this.checkTakeover(epoch)) return end("cut");
        if (!here()) return end("cut");
        if (judged) {
          const front = view.target && this.deps.target ? await this.deps.target().catch(() => null) : view.target;
          const gets = consents ? await this.receiver(action, view.shot, agreed) : agreed;
          if (!here()) return end("cut");
          if (!sameTarget(view.target, front) || !sameTarget(agreed, gets)) return refuse(OTHER_WINDOW);
          if (consents && this.deps.risk) {
            const now = await this.riskOf(action, view.shot);
            if (!here()) return end("cut");
            const nowRisk = riskIn(now);
            const elapsed = this.deps.now() - askedAt;
            if (risk) {
              // The native mark of the whole window is the proof: a half-read list adds nothing to it.
              const why = risk.seen === BLIND && gets?.id == null ? UNVERIFIED_RISK : spoiled(risk, nowRisk, elapsed);
              if (why) return refuse(why);
            } else if (nowRisk) {
              return refuse("Desk nie wykonał kroku, bo po zgodzie okazał się ryzykowny.");
            } else {
              const proof = proofIn(assessment);
              const checked = proofIn(now);
              if (proof || partial || (assessment && !asked)) {
                if (!proof || !checked || agreed?.id == null || !agreed.app) return refuse(UNVERIFIED_RISK);
                if (proof !== checked || elapsed > SURE_MS) return refuse(CHANGED);
              }
            }
          } else if (partial) {
            return refuse(CHANGED);
          }
        }
        const before = view.now;
        const result = await this.perform(id, epoch, action, view, agreed, notes);
        if (result === "interrupted") return end("cut");
        if (result === "refused") return end("refused");
        if (result === "shown") continue;
        run.executed++;
        if (!touches && action.type !== "scroll") continue;
        run.acted++;
        view.acted = true;
        task.acted++;
        oldShot = true;
        run.verified = false;
        this.ownHand = false;
        const target = view.target;
        const submittedAddress = !risk && action.type === "key" && /^(?:enter|return)$/.test(action.key)
          && target?.id != null && task.address && sameTarget(task.address.target, target) ? task.address : null;
        const address = action.type === "type" ? webAddress(action.text) : null;
        task.address = address && target?.id != null ? { url: address, target } : null;
        const dockApp = !risk && assessment && "local" in assessment ? assessment.opens : undefined;
        run.opened = view.opened ? { apps: view.opened } : dockApp ? { apps: [dockApp] } : submittedAddress;
        if (!asked || !before) continue;
        const failed = await this.verify(id, epoch, action, item, before, view, asked);
        if (!here() || failed === "cut") return end("cut");
        if (failed) return end("view", failed);
        run.verified = !isSilent(action);
      } finally {
        if (this.alive(id)) this.ownHand = false;
      }
    }
  }

  /**
   * "interrupted": paused or superseded before the action was complete. "refused": the Mac did not run it.
   * "shown": the preview, nothing was run.
   */
  private async perform(
    id: number, epoch: number, action: LiveAction, view: View, agreed: LiveTarget | null, notes: string[],
  ): Promise<"done" | "interrupted" | "refused" | "shown"> {
    const { shot } = view;
    if (!this.alive(id)) throw new Stopped();
    if (!this.current(id, epoch)) return "interrupted";
    this.set({ status: "acting", doing: action });
    if (this.opts.preview && (needsConsent(action) || action.type === "scroll")) {
      if (action.type === "click") this.set({ labels: [...this.state.labels, { ...percent(action, shot), text: action.why || "Tutaj" }] });
      notes.push(`podgląd: nie wykonano, tylko pokazano: ${consentText(action)}`);
      return "shown";
    }
    if (action.type === "draw") {
      const target = agreed ?? (await this.receiver(action, shot, view.target));
      const place = target?.id != null ? await this.deps.hand?.place(target.id).catch(() => null) : null;
      if (!this.alive(id)) throw new Stopped();
      if (!this.current(id, epoch)) return "interrupted";
      if (target?.id == null || !place) {
        notes.push(`nie wykonano: ${consentText(action)} (Desk nie wie, w którym oknie to jest)`);
        return "refused";
      }
      this.job = { action, shot, target: { ...target, id: target.id }, place, next: 0, part: 0, ...this.agreedTo };
      return this.drawOn(id, epoch, notes);
    }
    let stillCurrent = true;
    if (action.type === "label") {
      if (this.opts.draw) this.set({ labels: [...this.state.labels, { ...percent(action, shot), text: action.text }] });
      else notes.push(`podpis pominięty (rysowanie wyłączone): „${action.text}”`);
    } else {
      this.ownHand = true;
      // A look taken before this step shows the window as it was: the next step must not take it for the present one.
      this.ahead = null;
      try {
        const here = () => this.current(id, epoch);
        const name = action.type === "scroll" && action.until ? await this.seek(action, shot, here, notes) : await this.deps.exec(action, shot, here, agreed);
        if (action.type === "open") view.opened = name ? [action.app, name] : [action.app];
      } catch (e) {
        if (!this.alive(id)) throw new Stopped();
        this.ownHand = false;
        if (!this.current(id, epoch)) return "interrupted";
        const taken = e instanceof LiveTaken;
        if (e instanceof LiveBlocked || (!taken && ++this.refusals >= MAX_REFUSALS)) throw e;
        notes.push(`nie wykonano: ${consentText(action)} (${message(e)})`);
        if (!taken || !this.opts.takeover) return "refused";
        this.halt(true);
        return "interrupted";
      }
      this.refusals = 0;
      // Stop + Start while the action was running: this run is over, it must not write into the new session.
      if (!this.alive(id)) throw new Stopped();
      stillCurrent = this.current(id, epoch);
      if (stillCurrent) {
        if (action.type === "click" || action.type === "move") this.set({ cursor: percent(action, shot) });
        const a = await this.deps.activity().catch(() => null);
        if (!this.alive(id)) throw new Stopped();
        stillCurrent = this.current(id, epoch);
        if (stillCurrent) {
          this.expected = a && { x: a.x, y: a.y };
          this.lastActionAt = this.deps.now();
        }
      }
      this.ownHand = false;
    }
    notes.push(actionNote(action));
    this.log.push(actionNote(action));
    this.set({ actions: this.state.actions + 1 });
    return stillCurrent ? "done" : "interrupted";
  }
  /** Scrolls page by page until the text is on the screen, or the end of it. The agent need not look in between. */
  private async seek(action: Extract<LiveAction, { type: "scroll" }>, shot: ScreenCapture, here: () => boolean, notes: string[]): Promise<void> {
    const wanted = action.until.toLocaleLowerCase();
    const has = (look: ScreenLook | null) => !!look?.items.some((i) => i.name.toLocaleLowerCase().includes(wanted));
    const look = async () => {
      const seen = (await this.deps.look?.().catch(() => null)) ?? null;
      return seen && wholeLook(seen, shot);
    };
    let before = await look();
    if (has(before)) return;
    for (let page = 0; page < (before ? MAX_SEEK_PAGES : 1) && here(); page++) {
      await this.deps.exec({ ...action, pages: 1, until: "" }, shot, here);
      const now = await look();
      if (has(now)) return;
      // Nothing has moved: this is the end.
      if (!now || (before && print(now) === print(before))) break;
      before = now;
    }
    if (here()) notes.push(`po przewinięciu Desk nie znalazł napisu „${action.until}”`);
  }

  private dropJob() {
    this.job = null;
    this.set({ drawing: null });
  }

  /** The drawing waits until the person lets it go on: they may have drawn something themselves meanwhile. */
  private holdDrawing(why: "taken" | "moved" | "paused"): "interrupted" {
    const { drawing } = this.state;
    if (drawing) this.set({ drawing: { ...drawing, halt: why } });
    this.halt(false);
    return "interrupted";
  }

  /** Draws what is left of the drawing. "refused": it ends here, and the agent is told why. */
  private async drawOn(id: number, epoch: number, notes: string[]): Promise<"done" | "interrupted" | "refused"> {
    const job = this.job!;
    const { action, target } = job;
    const hand = this.deps.hand!;
    const total = action.strokes.length;
    const here = () => this.current(id, epoch);
    const shown = () => this.set({ drawing: { what: action.why, done: job.next, total, app: oneLine(target.app, MAX_NAME_CHARS), halt: null } });
    const give = (why: string) => {
      notes.push(`przerwano rysunek „${action.why}”: jest ${job.next} z ${total} pociągnięć (${why})`);
      this.dropJob();
      return "refused" as const;
    };
    this.set({ status: "acting", doing: action, consent: null, cursor: null });
    shown();
    this.ownHand = true;
    this.ahead = null;
    try {
      const place = await hand.place(target.id);
      if (!this.alive(id)) throw new Stopped();
      if (!here()) return "interrupted";
      if (!place || place.w !== job.place.w || place.h !== job.place.h) return give("okno zniknęło albo zmieniło rozmiar");
      // Only moved: the canvas has moved with it.
      const { shot } = job;
      job.shot = { ...shot, screenX: (shot.screenX ?? 0) + place.x - job.place.x, screenY: (shot.screenY ?? 0) + place.y - job.place.y };
      job.place = place;
      // The person may have chosen another colour during the pause.
      for (let pick = pickFor(action, job.next); job.next < total; pick = action.strokes[job.next]?.pick) {
        if (pick) {
          const press: LiveAction = { type: "click", x: pick.x, y: pick.y, button: "left", double: false, why: pick.why };
          const risk = riskIn(await this.riskOf(press, job.shot));
          if (!this.alive(id)) throw new Stopped();
          if (!here()) return "interrupted";
          const met = await this.under([pick], job.shot, target.id);
          if (!this.alive(id)) throw new Stopped();
          if (!here()) return "interrupted";
          if (!met) return give(UNREAD_CANVAS);
          // The person has agreed to one very thing, also when it has no name.
          if (job.picks.get(pickKey(pick)) !== pickMark(met[0], risk)) return give("w miejscu koloru jest teraz inny przycisk");
          await this.deps.exec(press, job.shot, here, target);
          if (!this.alive(id)) throw new Stopped();
          if (!here()) return "interrupted";
        }
        // Right before each one: a stroke may have brought up a window inside the program.
        const pressed = await this.onControl([action.strokes[job.next]], job.part, job.shot, target.id);
        if (!this.alive(id)) throw new Stopped();
        if (!here()) return "interrupted";
        if (typeof pressed === "string") return give(pressed);
        // The canvas had a name when the person said yes, and this has none.
        if (pressed.vague && !job.vague) return give("program nie podaje już, co jest pod kreską");
        const { done, halt } = await hand.stroke(action.strokes[job.next].points, job.shot, job.part, target.id, job.place);
        if (!this.alive(id)) throw new Stopped();
        job.part = done;
        if (!here()) return "interrupted";
        if (halt) return this.holdDrawing(halt === "stopped" ? "paused" : halt);
        job.next++;
        job.part = 0;
        shown();
      }
    } catch (e) {
      if (!this.alive(id)) throw new Stopped();
      if (!here()) return "interrupted";
      if (e instanceof LiveTaken) return this.holdDrawing("taken");
      if (e instanceof LiveBlocked || ++this.refusals >= MAX_REFUSALS) throw e;
      return give(message(e));
    } finally {
      if (this.alive(id)) this.ownHand = false;
    }
    this.refusals = 0;
    notes.push(actionNote(action));
    this.log.push(actionNote(action));
    this.dropJob();
    this.handsOff();
    this.set({ actions: this.state.actions + 1 });
    return "done";
  }
}
