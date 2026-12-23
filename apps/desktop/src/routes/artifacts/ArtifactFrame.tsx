import type { Artifact } from "@desk2/protocol";
import { convertFileSrc } from "@tauri-apps/api/core";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { useTr } from "@/dc/useTr";
import { isTauriRuntime } from "@/lib/api";
import { artifactFixture } from "@/lib/artifactFixture";
import { frameOf, screenOf, toldSize, type Look, type Size, type Told } from "./pageSize";

/** Where Desk serves a version (artifacts/page.rs). `still`: without its scripts. */
export const artifactUrl = (id: string, version: number, how: "live" | "still") => `${convertFileSrc("", "deskartifact")}${id}/${version}/${how}`;

/**
 * A page of an agent, shut in: the frame has no origin of its own, so it reaches neither Desk nor
 * its storage. Never give it `allow-same-origin`. What it may load is up to the rules of page.rs.
 * `onTold`: once, how big the page says it is.
 */
function Frame({ id, version, how, title, style, onTold }: { id: string; version: number; how: "live" | "still"; title: string; style?: CSSProperties; onTold?: (size: Told) => void }) {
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
      sandbox={how === "live" ? "allow-scripts" : ""}
      loading={how === "still" && !onTold ? "lazy" : undefined}
      // Its message comes right after it has loaded, or never.
      onLoad={onTold && (() => void (timer.current = window.setTimeout(() => say(null), 200)))}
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
/** Set by this run of Desk: the page only moves between the panel and the window. */
let ours: string | null = null;
const running = {
  tookDown: (key: string) => {
    try {
      return ours !== key && localStorage.getItem(RUNNING) === key;
    } catch {
      return false;
    }
  },
  set: (key: string | null) => {
    ours = key;
    try {
      if (key) localStorage.setItem(RUNNING, key);
      else localStorage.removeItem(RUNNING);
    } catch {
      /* Without storage the page simply opens with its scripts. */
    }
  },
};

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
    running.set(key);
    return () => running.set(null);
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
