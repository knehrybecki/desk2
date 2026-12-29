import type { Artifact } from "@desk2/protocol";
import { convertFileSrc } from "@tauri-apps/api/core";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { useTr } from "@/dc/useTr";
import { isTauriRuntime } from "@/lib/api";
import { artifactFixture } from "@/lib/artifactFixture";
import { frameOf, screenOf, toldSize, type Look, type Size, type Told } from "./pageSize";

/**
 * `still`: without its scripts. `thumb`: a small picture; Desk lets scripts run in it only when the
 * page would be empty without them (artifacts/page.rs decides, by the rules of the page).
 */
type How = "live" | "still" | "thumb";
/** Where Desk serves a version (artifacts/page.rs). */
export const artifactUrl = (id: string, version: number, how: How) => `${convertFileSrc("", "deskartifact")}${id}/${version}/${how}`;

/**
 * A page of an agent, shut in: the frame has no origin of its own, so it reaches neither Desk nor
 * its storage. Never give it `allow-same-origin`. What it may load is up to the rules of page.rs.
 * `onTold`: once, how big the page says it is. `onShown`: it has loaded.
 */
export function Frame({ id, version, how, title, style, onTold, onShown }: { id: string; version: number; how: How; title: string; style?: CSSProperties; onTold?: (size: Told) => void; onShown?: () => void }) {
  const where = isTauriRuntime() ? { src: artifactUrl(id, version, how) } : { srcDoc: artifactFixture.page };
  const ref = useRef<HTMLIFrameElement>(null);
  const tell = useRef(onTold);
  const timer = useRef(0);
  const say = (size: Told) => {
    window.clearTimeout(timer.current);
    tell.current?.(size);
    tell.current = undefined;
  };
  useEffect(() => {
    if (!onTold) return;
    const onMessage = (e: MessageEvent) => {
      const size = e.source && e.source === ref.current?.contentWindow ? toldSize(e.data) : null;
      if (size) say(size);
    };
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
      window.clearTimeout(timer.current);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <iframe
      ref={ref}
      {...where}
      title={title}
      style={style}
      sandbox={how === "still" ? "" : "allow-scripts"}
      loading={how === "still" && !onTold ? "lazy" : undefined}
      onLoad={() => {
        onShown?.();
        // Its message comes right after it has loaded, or never.
        if (onTold) timer.current = window.setTimeout(() => say(null), 200);
      }}
    />
  );
}

/** A small picture of a version: the page itself, scaled down, with nothing in it running. */
export function ArtifactThumb({ id, version }: { id: string; version: number }) {
  return (
    <span className="art-thumb" aria-hidden="true" inert>
      <Frame id={id} version={version} how="still" title="" />
    </span>
  );
}

const RUNNING = "desk2.artifact.running";
/** Started by this run of Desk, and how many times: a page may be on the canvas and in the window. */
const ours = new Map<string, number>();
const noted = (): string[] => {
  try {
    return (localStorage.getItem(RUNNING) ?? "").split("\n").filter(Boolean);
  } catch {
    return [];
  }
};
const note = (keys: string[]) => {
  try {
    if (keys.length) localStorage.setItem(RUNNING, keys.join("\n"));
    else localStorage.removeItem(RUNNING);
  } catch {
    /* Without storage the page simply opens with its scripts. */
  }
};
/** The pages whose scripts run now, by "id/version"; the ones left over were running when Desk went down. */
export const running = {
  tookDown: (key: string) => !ours.has(key) && noted().includes(key),
  /** Whether any page of these artifacts is shown without its scripts for that reason. */
  holds: (ids: string[]) => noted().some((key) => !ours.has(key) && ids.includes(key.slice(0, key.lastIndexOf("/")))),
  /** The owner lets all of them run again. */
  forgive: () => note(noted().filter((key) => ours.has(key))),
  /** Returns how to end it. */
  start: (key: string): (() => void) => {
    ours.set(key, (ours.get(key) ?? 0) + 1);
    if (!noted().includes(key)) note([...noted(), key]);
    let on = true;
    return () => {
      if (!on) return;
      on = false;
      const left = ours.get(key)! - 1;
      if (left) ours.set(key, left);
      else {
        ours.delete(key);
        note(noted().filter((k) => k !== key));
      }
    };
  },
};

// Desk ends or starts anew by the owner's will (host.rs): what runs now did not hang it.
if (typeof window !== "undefined") for (const end of ["desk-goodbye", "pagehide"]) window.addEventListener(end, () => note(noted().filter((key) => !ours.has(key))));

/** The boxes that scroll or move pictures: one is drawn a little before it comes into sight. */
const SCROLLS = ".mk-list, .mk-canvas, .mk-versions";
/** Out of sight for this long, a picture is let go: each is a whole page with its scripts. */
const LET_GO = 1_000;

/** Pictures that may run scripts start two at a time: a wall of mockups does not hold up the window. */
const AT_ONCE = 2;
const waiting: (() => void)[] = [];
let drawing = 0;
const next = () => {
  while (drawing < AT_ONCE && waiting.length) {
    drawing += 1;
    waiting.shift()!();
  }
};

/**
 * A picture of a mockup for the screen Makiety and its canvas. Unlike the one in a conversation it
 * also shows a page that draws itself with a script. It fills the box it is put in, 16:10.
 * It is there only while it is in sight or close to it.
 */
export function ArtifactPicture({ id, version }: { id: string; version: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [how, setHow] = useState<"still" | "thumb" | null>(null);
  const done = useRef<() => void>(() => {});
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => el.style.setProperty("--art-w", String(el.clientWidth));
    fit();
    const watch = new ResizeObserver(fit);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  useEffect(() => {
    const key = `${id}/${version}`;
    let timer = 0;
    // Its scripts run on after it is drawn, so it stays noted for as long as it is there.
    let stop = () => {};
    let finish = () => {};
    const start = () => {
      stop = running.start(key);
      finish = () => {
        window.clearTimeout(timer);
        finish = () => {};
        drawing -= 1;
        next();
      };
      done.current = () => void (timer = window.setTimeout(() => finish(), 300));
      timer = window.setTimeout(() => finish(), 8_000);
      setHow("thumb");
    };
    const seen = () => {
      if (on) return;
      on = true;
      if (running.tookDown(key)) return setHow("still");
      waiting.push(start);
      next();
    };
    let on = false;
    const letGo = () => {
      on = false;
      const at = waiting.indexOf(start);
      if (at >= 0) waiting.splice(at, 1);
      finish();
      stop();
      stop = () => {};
      setHow(null);
    };
    let leaving = 0;
    const watch = new IntersectionObserver((all) => {
      window.clearTimeout(leaving);
      if (all[all.length - 1].isIntersecting) seen();
      else if (on) leaving = window.setTimeout(letGo, LET_GO);
    }, { root: ref.current?.closest(SCROLLS), rootMargin: "300px" });
    if (ref.current) watch.observe(ref.current);
    return () => {
      watch.disconnect();
      window.clearTimeout(leaving);
      letGo();
    };
  }, [id, version]);
  return (
    <span className="art-thumb" ref={ref} aria-hidden="true" inert>
      {how && <Frame key={`${id}/${version}/${how}`} id={id} version={version} how={how} title="" onShown={() => done.current()} />}
    </span>
  );
}

/**
 * A version with its scripts. A page that never stops counting holds up the whole window, so the one
 * that was open when Desk went down opens without them until the owner says otherwise.
 */
export function ArtifactPage({ artifact, version, look }: { artifact: Artifact; version: number; look: Look }) {
  const tr = useTr();
  const key = `${artifact.id}/${version}`;
  const scripts = artifact.format === "html";
  const [held, setHeld] = useState(() => scripts && running.tookDown(key));
  // Before the frame loads: later the page may leave no time for it.
  useLayoutEffect(() => {
    if (!scripts || held) return;
    return running.start(key);
  }, [scripts, held, key]);
  return (
    <>
      {held && (
        <div className="art-held">
          <span>{tr("Desk zamknął się, gdy ta strona była otwarta. Pokazuję ją bez skryptów.")}</span>
          <button type="button" className="btn-ghost btn-sm" onClick={() => setHeld(false)}>
            {tr("Uruchom skrypty")}
          </button>
        </div>
      )}
      {/* On another screen the page starts anew, so that it says its size again. */}
      <Room key={`${held ? "still" : "live"}-${look.phone}`} artifact={artifact} version={version} how={held ? "still" : "live"} look={look} />
    </>
  );
}

/** The page on its screen, inside the room that the panel or the window has for it. */
function Room({ artifact, version, how, look }: { artifact: Artifact; version: number; how: "live" | "still"; look: Look }) {
  const ref = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState<Size>({ width: 0, height: 0 });
  const [told, setTold] = useState<Told>();
  const screen = screenOf(artifact, look);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setRoom((was) => (was.width === el.clientWidth && was.height === el.clientHeight ? was : { width: el.clientWidth, height: el.clientHeight }));
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  // A picture stands in the middle of its screen: begin there.
  const picture = artifact.format !== "html" && !!screen;
  useLayoutEffect(() => {
    const scroller = ref.current?.firstElementChild;
    if (picture && scroller) scroller.scrollLeft = (scroller.scrollWidth - scroller.clientWidth) / 2;
  }, [picture]);
  const frame = screen && frameOf(room, screen, look.zoom, told);
  return (
    <div className="art-page" ref={ref}>
      <div className="art-scroll" data-zoom={screen ? look.zoom : undefined}>
        <div className="art-screen" style={frame ? { width: frame.width * frame.scale, height: frame.height * frame.scale } : undefined}>
          <Frame
            id={artifact.id}
            version={version}
            how={how}
            title={artifact.name}
            style={frame ? { width: frame.width, height: frame.height, transform: frame.scale < 1 ? `scale(${frame.scale})` : undefined } : undefined}
            onTold={setTold}
          />
        </div>
      </div>
    </div>
  );
}
