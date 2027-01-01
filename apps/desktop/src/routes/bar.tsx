// The page of the bar over the system: one black shape that grows out of the notch. It shows what Desk's window tells it
// (lib/bar.ts) and passes on what the person did, nothing more. The core keeps it in a panel of its own
// (src-tauri/src/freefall/bar.rs) and lets it call three commands, so nothing here may import lib/api.ts.
import {
  useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type MouseEvent,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { DictationOverlay, type DrawingAct, DrawingOverlay, isTalking } from "@desk2/ui";
import { makeTr } from "@/i18n/tpl";
import type { BarMode, BarOrder, BarView } from "@/lib/bar";
import { useCore } from "@/lib/useCore";

type Size = [width: number, height: number];
type Tr = (text: string) => string;

/** The small form is one line under the notch. The height always comes from the content. */
const SMALL = 350;
const LARGE = 540;
/** Without a notch the closed bar slides out of the edge of the display. */
const EDGE: Size = [186, 0];
/** The notch, and beside it the first row of the bar: its text must start below. */
const TOP = 32;
/** A click this soon after the answers came into view was meant for something else. */
const TOO_SOON_MS = 400;
/** In characters. The core passes on no order that is longer than `LONGEST_ORDER` in mailbox.rs. */
const LONGEST_TASK = 5000;

const isSmall = (mode: Mode) => mode === "working" || mode === "done" || mode === "numbers";
/** The person can give it a task. */
const takesTask = (mode: Mode) => mode === "idle" || mode === "listening" || mode === "answer";
/** Desk or the person works in the application in front, so the keyboard belongs there. */
const worksElsewhere = (mode: Mode) =>
  isSmall(mode) || mode === "dictate" || mode === "consent" || mode === "paused" || mode === "quick" || mode === "notice";
type Mode = BarMode | "hidden";

const ignore = () => {};
/** Shows why Desk did not take an order, "" once it takes one again. The page has one bar. */
let tell: (trouble: string) => void = ignore;
const send = (order: BarOrder) => invoke("freefall_order", { order: JSON.stringify(order) }).then(
  () => tell(""),
  (error) => {
    tell(String(error));
    throw error;
  },
);
const pass = (order: BarOrder) => void send(order).catch(ignore);
const leave = () => pass({ type: "leave" });

/** How loud the person is, straight from the core (freefall.rs). */
function levels(hear: (level: number) => void): () => void {
  const off = listen<{ level: number; muted: boolean }>("voice://level", ({ payload }) => hear(payload.muted ? 0 : payload.level));
  return () => void off.then((stop) => stop()).catch(ignore);
}

/** The overlay of the dictation is as wide as what it says (dictation.css). */
function dictateWidth({ state }: NonNullable<BarView["dictate"]>): number {
  return isTalking(state) ? 460 : state === "done" || state === "copied" || state === "pass" ? 360 : 400;
}

interface Page { open: boolean; notch: Size | null; view: string }

function parseView(text: string): BarView | null {
  try {
    return JSON.parse(text) as BarView;
  } catch {
    return null;
  }
}

export function BarPage() {
  const { open, notch, view } = useCore("freefall://view", () => invoke<Page>("freefall_view"), { open: false, notch: null, view: "" });
  return <Bar view={useMemo(() => (open ? parseView(view) : null), [open, view])} notch={notch} />;
}

/** `view`: null while the bar is closed. */
function Bar({ view, notch }: { view: BarView | null; notch: Size | null }) {
  const [draft, setDraft] = useState("");
  const [menu, setMenu] = useState(false);
  const [height, setHeight] = useState<number | null>(null);
  const [trouble, setTrouble] = useState("");
  const field = useRef<HTMLInputElement>(null);
  /** The keyboard was here and has gone to another application. */
  const away = useRef(false);
  /** Since when the person can see the answers to the question. */
  const answersSeen = useRef(Infinity);
  const lang = view?.lang ?? "pl";
  const tr = useMemo(() => makeTr(lang), [lang]);

  // Whoever writes no longer speaks: at once, before Desk's window switches the microphone off.
  const listening = !!view?.listening && !draft;
  const mode: Mode = !view ? "hidden" : view.mode === "listening" && draft ? "idle" : view.mode;
  const before = useRef(mode);
  const empty = mode === "idle" && !draft && !menu;
  const dictate = mode === "dictate" ? view?.dictate : undefined;
  const draw = view?.draw;
  const width = dictate ? dictateWidth(dictate) : draw ? (draw.state === "hold" || draw.state === "lost" ? 460 : LARGE) : isSmall(mode) ? SMALL : LARGE;
  const keyboard = !worksElsewhere(mode);

  useEffect(() => void (document.documentElement.lang = lang), [lang]);
  useEffect(() => {
    tell = setTrouble;
    return () => void (tell = ignore);
  }, []);
  useEffect(() => {
    setTrouble("");
    if (!takesTask(mode)) setMenu(false);
    if (mode === "hidden") setDraft("");
    // Nobody spoke, so the microphone went off, and the person works elsewhere.
    if (before.current === "listening" && empty && away.current) leave();
    before.current = mode;
  }, [mode]);
  useEffect(() => {
    if (view && height !== null) void invoke("freefall_fit", { width, height, keyboard }).catch(ignore);
  }, [!view, width, height, keyboard]);
  useEffect(() => {
    const goes = () => {
      away.current = true;
      if (empty) leave();
    };
    const comes = () => {
      away.current = false;
      field.current?.focus();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing) return;
      e.preventDefault();
      if (menu) setMenu(false);
      else leave();
    };
    window.addEventListener("blur", goes);
    window.addEventListener("focus", comes);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("blur", goes);
      window.removeEventListener("focus", comes);
      window.removeEventListener("keydown", key);
    };
  });

  const measure = useCallback((content: HTMLDivElement) => {
    const look = () => setHeight(content.offsetHeight);
    // Before the first picture, so that both sides start to move together.
    look();
    const watch = new ResizeObserver(look);
    watch.observe(content);
    return () => {
      watch.disconnect();
      setHeight(null);
    };
  }, []);
  // The shape grows around them, and on a busy Mac it may be drawn a second after the question came.
  const watchAnswers = useCallback((row: HTMLDivElement) => {
    const watch = new IntersectionObserver((seen) => {
      answersSeen.current = seen.at(-1)!.intersectionRatio < 0.99 ? Infinity : performance.now();
    }, { threshold: 0.99 });
    watch.observe(row);
    return () => {
      watch.disconnect();
      answersSeen.current = Infinity;
    };
  }, []);

  const write = (text: string) => {
    // Also when it does not listen yet: the microphone takes a moment to start.
    if (!draft && text) pass({ type: "typing" });
    setDraft(text);
  };
  const speak = () => {
    setDraft("");
    pass({ type: "listen", on: !listening });
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text) {
      if (listening) pass({ type: "listen", on: false });
      return;
    }
    setDraft("");
    setMenu(false);
    send({ type: "say", text }).catch(() => setDraft(draft));
  };
  const answer = (allow: boolean, always = false) => {
    if (view && performance.now() - answersSeen.current > TOO_SOON_MS) pass({ type: "answer", allow, always, frame: view.frame });
  };

  const drawn = (act: DrawingAct) => {
    if (act === "yes" || act === "no") answer(act === "yes");
    else pass({ type: act === "hold" ? "pause" : act === "go" ? "resume" : "stop" });
  };

  const closed = notch ?? EDGE;
  const size = { width: view ? width : closed[0], height: view ? (height ?? closed[1]) : closed[1] };
  const heard = mode === "listening" ? view?.text : "";
  return (
    <div
      className="pk"
      data-mode={mode}
      data-listening={listening}
      style={{ "--pk-top": `${Math.max(TOP, notch?.[1] ?? 0)}px` } as CSSProperties}
      onMouseDown={keepKeyboard}
      onContextMenu={(e) => {
        if (!(e.target as Element).closest("input")) e.preventDefault();
      }}
    >
      <form className="pk-shape" aria-label={tr("Pasek Desk")} style={size} onSubmit={submit}>
        {view && (
          <div className="pk-view">
            <div className="pk-fit" ref={measure} style={{ width }}>
              {dictate ? (
                <div className="pk-dict" data-notch={!!notch}>
                  <DictationOverlay host="bar" look={dictate} levels={levels} onAct={(act) => pass({ type: "dictate", act })} />
                </div>
              ) : draw ? (
                <div className="pk-dict" data-notch={!!notch} key={draw.state}>
                  <DrawingOverlay look={draw} actsRef={draw.state === "ask" ? watchAnswers : undefined} onAct={drawn} />
                  {trouble && <p className="pk-sub" role="alert" data-trouble="true">{trouble}</p>}
                </div>
              ) : isSmall(mode) ? (
                <div className="pk-mini" key="small" data-queued={!!view.queued}>
                  {view.ok ? <span className="pk-check"><Icon size={20} width={2.6} path="m4.5 12.8 4.7 4.7L19.5 7" /></span> : <Wave />}
                  <span className="pk-status" role={trouble ? "alert" : "status"} data-trouble={!!trouble} title={trouble || undefined}>{trouble || view.text}</span>
                  <div className="pk-mini-acts">
                    {view.corner && <span className="pk-who pk-mini-who">{view.corner}</span>}
                    <Speaker mode={view.options.speech} compact tr={tr} />
                    {(mode === "working" || mode === "numbers") && <Stop tr={tr} />}
                  </div>
                  {view.queued && <Queued text={view.queued} tr={tr} />}
                </div>
              ) : (
                <div className="pk-large" key="large">
                  <div className="pk-ears">
                    <span>{view.app}</span>
                    <div className="pk-corner">
                      {view.corner && <span className="pk-who">{view.corner}</span>}
                      <Speaker mode={view.options.speech} tr={tr} />
                      {takesTask(mode) && (
                        <button type="button" className="pk-dots" aria-label={tr("Ustawienia paska")} aria-expanded={menu} onClick={() => setMenu(!menu)}>
                          <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="19" cy="12" r="2" /></svg>
                        </button>
                      )}
                      {(mode === "consent" || mode === "paused") && <Stop tr={tr} />}
                      {(mode === "answer" || mode === "permissions" || mode === "off" || mode === "notice") && (
                        <button type="button" className="pk-dots" aria-label={tr("Zamknij")} onClick={leave}><Icon size={14} width={2.4} path="M5 5l14 14M19 5 5 19" /></button>
                      )}
                    </div>
                  </div>
                  <div className="pk-body">
                    {mode === "answer" && !menu && <p className="pk-text pk-answer" role="status">{view.text}</p>}
                    {takesTask(mode) ? (
                      <div className="pk-line">
                        <button
                          type="button"
                          className="pk-mic"
                          aria-label={tr(listening ? "Przestań słuchać" : "Mów do Desk")}
                          title={tr(listening ? "Przestań słuchać" : "Mów do Desk")}
                          aria-pressed={listening}
                          onClick={speak}
                        >
                          <Wave />
                        </button>
                        {heard && <p className="pk-big pk-heard"><span>{heard}</span></p>}
                        <input
                          ref={field}
                          className="pk-field"
                          data-covered={!!heard}
                          aria-label={tr("Polecenie dla Desk")}
                          autoFocus
                          autoComplete="off"
                          autoCorrect="off"
                          autoCapitalize="off"
                          spellCheck={false}
                          maxLength={LONGEST_TASK}
                          value={draft}
                          placeholder={tr(listening ? "Słucham" : mode === "answer" ? "Dopowiedz coś" : "Co mam zrobić?")}
                          onChange={(e) => write(e.target.value)}
                        />
                        {draft.trim() && (
                          <button type="submit" className="pk-round pk-round--go" aria-label={tr("Wyślij polecenie")}><Icon size={16} width={2.4} path="M12 19V5M6 11l6-6 6 6" /></button>
                        )}
                      </div>
                    ) : (
                      <div className="pk-line">
                        <Wave />
                        <div className="pk-text" role="alert">
                          <h2 className="pk-big">{view.text || (mode === "paused" ? tr("Teraz sterujesz Ty") : "")}</h2>
                          {view.detail && <p className="pk-sub">{view.detail}</p>}
                        </div>
                        {mode === "paused" && <button type="button" className="pk-b pk-b--go" onClick={() => pass({ type: "resume" })}>{tr("Wznów")}</button>}
                      </div>
                    )}
                    {mode === "consent" && (
                      <div className="pk-acts" key={view.frame} ref={watchAnswers}>
                        <button type="button" className="pk-b pk-b--go" onClick={() => answer(true)}>{view.yes}</button>
                        <button type="button" className="pk-b" onClick={() => answer(false)}>{view.no}</button>
                        {!view.once && <button type="button" className="pk-b pk-b--text" onClick={() => answer(true, true)}>{tr("Nie pytaj więcej")}</button>}
                      </div>
                    )}
                    {mode === "notice" && (view.yes || view.no) && (
                      <div className="pk-acts">
                        {view.yes && <button type="button" className="pk-b pk-b--go" onClick={() => pass({ type: "quick", pick: "suggest" })}>{view.yes}</button>}
                        {view.no && <button type="button" className={view.yes ? "pk-b" : "pk-b pk-b--go"} onClick={() => pass({ type: "quick", pick: "claude" })}>{view.no}</button>}
                      </div>
                    )}
                    {mode === "error" && (
                      <div className="pk-acts">
                        {view.yes && <button type="button" className="pk-b pk-b--go" onClick={() => pass({ type: "retry" })}>{view.yes}</button>}
                        <button type="button" className="pk-b" onClick={leave}>{tr("Zakończ")}</button>
                      </div>
                    )}
                    {mode === "off" && (
                      <div className="pk-acts">
                        <button type="button" className="pk-b pk-b--go" onClick={() => pass({ type: "settings", tab: "browser" })}>{tr("Włącz w Ustawieniach")}</button>
                      </div>
                    )}
                    {mode === "permissions" && (
                      <ul className="pk-rows">
                        {view.permissions.map(({ id, name, why, ok }) => (
                          <li className="pk-row" key={id}>
                            <span>{name}<small>{why}</small></span>
                            {ok
                              ? <span className="pk-on"><Icon size={15} width={2.6} path="m5 12.5 4.5 4.5L19 7.5" />{tr("Włączone")}</span>
                              : <button type="button" className="pk-b" onClick={() => pass({ type: "permission", id })}>{tr("Włącz")}</button>}
                          </li>
                        ))}
                      </ul>
                    )}
                    {menu && takesTask(mode) && <Settings options={view.options} tr={tr} />}
                    {view.queued && <Queued text={view.queued} tr={tr} />}
                    {trouble && <p className="pk-sub" role="alert" data-trouble="true">{trouble}</p>}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </form>
    </div>
  );
}

/** Pressing a button would take the keyboard away from the field. */
function keepKeyboard(e: MouseEvent) {
  if (!(e.target as Element).closest("input, .pk-text")) e.preventDefault();
}

function Settings({ options, tr }: { options: BarView["options"]; tr: Tr }) {
  const change = (patch: Partial<Omit<BarView["options"], "shortcut" | "speech">>) => pass({ type: "options", ...patch });
  const row = (label: string, on: boolean, flip: () => void) => (
    <li className="pk-row"><span>{label}</span><button type="button" className="switch" role="switch" aria-label={label} aria-checked={on} onClick={flip} /></li>
  );
  return (
    <ul className="pk-rows pk-rows--wide">
      <li className="pk-row"><span>{tr("Ekran ogląda")}</span><span className="pk-who">Claude</span></li>
      <li className="pk-row">
        <span>{tr("Głośnik")}</span>
        <div className="pk-seg" role="group" aria-label={tr("Głośnik")}>
          {(["needed", "always", "muted"] as const).map((mode) => (
            <button key={mode} type="button" className="pk-seg-b" aria-pressed={options.speech === mode} onClick={() => pass({ type: "speech", mode })}>
              {tr(SPEECH_LABEL[mode])}
            </button>
          ))}
        </div>
      </li>
      {row(tr("Pytaj przed kliknięciem i pisaniem"), options.ask, () => change({ ask: !options.ask }))}
      {row(tr("Pauza, gdy ruszysz myszą lub klawiaturą"), options.takeover, () => change({ takeover: !options.takeover }))}
      {row(tr("Rysuj podpisy na ekranie"), options.draw, () => change({ draw: !options.draw }))}
      <li className="pk-row">
        <span id="pk-keys">{tr("Skrót")}</span>
        <button type="button" className="pk-b" aria-describedby="pk-keys" onClick={() => pass({ type: "settings", tab: "shortcuts" })}>{options.shortcut}</button>
      </li>
    </ul>
  );
}

/** The one sign of the bar. */
const Wave = () => <span className="pk-wave" aria-hidden="true"><i /><i /><i /><i /><i /></span>;

const Stop = ({ tr }: { tr: Tr }) => (
  <button type="button" className="pk-round" aria-label={tr("Zatrzymaj")} title={tr("Zatrzymaj (dwa razy Esc)")} onClick={() => pass({ type: "stop" })}>
    <svg width="10" height="10" viewBox="0 0 10 10" fill="currentColor" aria-hidden="true"><rect width="10" height="10" rx="2.5" /></svg>
  </button>
);

type SpeechMode = BarView["options"]["speech"];
const SPEECH_ORDER: readonly SpeechMode[] = ["needed", "always", "muted"];
const SPEECH_LABEL: Record<SpeechMode, string> = { needed: "Tylko gdy trzeba", always: "Zawsze", muted: "Cicho" };
const SPEECH_ARIA: Record<SpeechMode, string> = {
  needed: "Głośnik: tylko gdy trzeba",
  always: "Głośnik: zawsze",
  muted: "Głośnik: cicho",
};
const nextSpeech = (mode: SpeechMode): SpeechMode => SPEECH_ORDER[(SPEECH_ORDER.indexOf(mode) + 1) % SPEECH_ORDER.length];

const Speaker = ({ mode, compact = false, tr }: { mode: SpeechMode; compact?: boolean; tr: Tr }) => {
  const aria = tr(SPEECH_ARIA[mode]);
  return (
    <button
      type="button"
      className={compact ? "pk-spk pk-spk--compact" : "pk-spk"}
      aria-label={aria}
      title={aria}
      data-speech={mode}
      onClick={() => pass({ type: "speech", mode: nextSpeech(mode) })}
    >
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
        {mode === "muted" && <path d="m22 9-6 6M16 9l6 6" />}
        {mode === "needed" && <path d="M15.5 8.5a5 5 0 0 1 0 7" />}
        {mode === "always" && <path d="M15.5 8.5a5 5 0 0 1 0 7M19 5a9 9 0 0 1 0 14" />}
      </svg>
      {!compact && <span>{tr(SPEECH_LABEL[mode])}</span>}
    </button>
  );
};

const Queued = ({ text, tr }: { text: string; tr: Tr }) => (
  <div className="pk-queued" role="status">
    <span title={text}>{text}</span>
    <button type="button" className="pk-queued-del" aria-label={tr("Usuń")} title={tr("Usuń")} onClick={() => pass({ type: "forget" })}>
      <Icon size={12} width={2.4} path="M5 5l14 14M19 5 5 19" />
    </button>
  </div>
);

const Icon = ({ size, width, path }: { size: number; width: number; path: string }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={path} /></svg>
);
