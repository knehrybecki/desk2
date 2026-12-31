/**
 * "Screens" of a project: Desk goes through a web front by itself and lists what is broken.
 * One contract for the engine (Rust), the desktop app and the phone.
 *
 * A state is one thing a person can see, such as the cart with a product in it. A view is a state in one
 * size, theme, language and kind of data: one tile on the wall. The first run maps the project (finds its
 * states and the shortest way to each); later runs check only the states that use a changed file.
 *
 * The engine keeps the results of all runs. Every item it sends is whole and in its newest version: the
 * receiver puts it in place of the one it had under that id. Events of one front come in order.
 *
 * Words: what comes from the project (screens, buttons, files) stays as it is there. Desk's own sentences
 * come in both languages, or as a code that the app puts into words.
 */

/** "window": the smallest window of a desktop app that cannot be as narrow as a phone. */
export type FrontSize = "phone" | "tablet" | "window" | "desktop";

/** The made-up data: as prepared, empty lists, an error of the server, very long texts. */
export type FrontDataMode = "normal" | "empty" | "error" | "long";

/** A sentence for a person in both languages of Desk. */
export interface FrontText {
  pl: string;
  en: string;
}

/** What Desk recognised in a folder before it started anything. A project can have a few fronts. */
export interface FrontProject {
  root: string;
  /** Where this front is inside of `root`: "" or for example "apps/web". */
  dir: string;
  /** Names only, for example "React + Vite". */
  label: string;
  /** The project's own command that starts it. */
  start: string;
  screens: number;
  sizes: FrontSize[];
  themes: string[];
  languages: string[];
  dataModes: FrontDataMode[];
  /** The person agreed that Desk may start this project and check it by itself. */
  allowed: boolean;
}

/** One step on the way to a state. `target` is what a person would call it, for example "Do koszyka". */
export interface FrontStep {
  act: "open" | "click" | "type" | "key";
  target: string;
  value?: string;
}

/** The same state keeps its id in later runs, also when the project is mapped again. */
export interface FrontState {
  id: string;
  /** The heading or the address of the screen, as the project calls it. */
  screen: string;
  /** What was clicked to get here from the screen as it opens. Empty: the screen as it opens. */
  name: string;
  /** The state this one was reached from. */
  parent?: string;
  /** The shortest way here from the start address. */
  steps: FrontStep[];
  /** Files of the project this state is made of, relative to `root`, pictures and fonts too. */
  files: string[];
}

/** A picture of a view. A new picture has a new name, so what was loaded under a name never goes stale. */
export interface FrontShot {
  name: string;
  /** In CSS pixels of the page. Places of problems are in the same pixels. */
  width: number;
  height: number;
}

export interface FrontView {
  id: string;
  state: string;
  size: FrontSize;
  theme: string;
  language: string;
  data: FrontDataMode;
  /** "failed": Desk could not get here, so it does not know whether this view is fine. */
  status: "waiting" | "checking" | "ok" | "problem" | "failed";
  /** It looks different than before the last change. Then `before` is there too. */
  changed: boolean;
  shot?: FrontShot;
  before?: FrontShot;
}

export type FrontPhase = "starting" | "mapping" | "checking" | "done" | "stopped" | "failed";

/** Why a run did not start or ended early. The app has the words for each. */
export type FrontReason =
  /** Packages of the project are not installed. */
  | "packages"
  /** The start command is not there. */
  | "command"
  /** The project does not compile. */
  | "code"
  /** The server did not answer in time. */
  | "timeout"
  /** No Chrome, Chromium, Brave or Edge on this computer. */
  | "browser"
  /** The server or the browser died while Desk worked. */
  | "lost"
  /** Out of time or states. The rest is in `skipped` and the next run goes on from there. */
  | "limit"
  /** The person stopped it. */
  | "person"
  /** The agent of the session got the next message. */
  | "turn"
  /** Desk or the session was closed. */
  | "closed";

export interface FrontSkipped {
  /** In the words of the project: an address or a button. */
  what: string;
  why: "login" | "server" | "time" | "unreachable";
}

export interface FrontRun {
  id: string;
  /** "map": looks for states. "all": every known view again. "changed": only the views made of `changedFiles`. */
  scope: "map" | "all" | "changed";
  /** Relative to `root`. Empty unless the scope is "changed". */
  changedFiles: string[];
  phase: FrontPhase;
  startedAt: number;
  ms: number;
  /** Of this run. While mapping: found so far, because the number of all views is known only at the end. */
  states: number;
  views: number;
  checked: number;
  changed: number;
  /** Open problems of the whole project after this run, not only of the views it checked. */
  problems: number;
  reason?: FrontReason;
  /** The last lines the project's server wrote, when it did not start or died. */
  log?: string;
  /** What Desk did not see. Always shown: a clean result must not promise more than was checked. */
  skipped: FrontSkipped[];
}

export interface FrontRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type FrontKind =
  | "page-wide"
  | "text-cut"
  | "text-spill"
  | "text-ellipsis"
  | "overlap"
  | "off-screen"
  | "contrast"
  | "touch-target"
  | "broken-image"
  | "blank"
  | "loading"
  | "leak"
  | "no-name"
  | "odd-one"
  | "js-error"
  | "request-failed"
  /** A click does nothing, or something invisible lies on the button and takes it. */
  | "dead-click";

export interface FrontProblem {
  /** The same defect on many views is one problem with one id, also in later runs. */
  id: string;
  kind: FrontKind;
  severity: "high" | "medium" | "low";
  /** What is wrong, in one sentence. Why it bothers a person the app says by `kind`. */
  title: FrontText;
  /** Every view that has it now, in the whole project. A fixed one keeps the places it had. */
  places: { view: string; rects: FrontRect[] }[];
  /** Only when it is known, never a guess. */
  file?: string;
  line?: number;
  /** The shortest way to break it, when it takes a few clicks. */
  steps?: FrontStep[];
  /** "back": it was fixed once and has returned. "kept": the person said it is on purpose. */
  status: "new" | "fixing" | "checking" | "fixed" | "back" | "kept";
}

/** Sent while the engine works, in small batches so that the wall fills smoothly. */
export type FrontEvent =
  | { type: "run"; run: FrontRun }
  | { type: "states"; run: string; states: FrontState[] }
  | { type: "views"; run: string; views: FrontView[] }
  | { type: "problems"; run: string; problems: FrontProblem[] }
  /** These are no longer in the project: a screen was removed, or no way leads to it. */
  | { type: "gone"; run: string; states: string[]; views: string[]; problems: string[] };

/** All that is known about one front. A window that has just opened or reconnected starts from it. */
export interface FrontSnapshot {
  project: FrontProject;
  /** The newest run, also a finished one. Null before the first. */
  run: FrontRun | null;
  states: FrontState[];
  views: FrontView[];
  problems: FrontProblem[];
}
