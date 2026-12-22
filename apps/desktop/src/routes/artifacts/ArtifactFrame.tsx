import type { Artifact } from "@desk2/protocol";
import { convertFileSrc } from "@tauri-apps/api/core";
import { useLayoutEffect, useState } from "react";
import { useTr } from "@/dc/useTr";
import { isTauriRuntime } from "@/lib/api";
import { artifactFixture } from "@/lib/artifactFixture";

/** Where Desk serves a version (artifacts/page.rs). `still`: without its scripts. */
export const artifactUrl = (id: string, version: number, how: "live" | "still") => `${convertFileSrc("", "deskartifact")}${id}/${version}/${how}`;

/**
 * A page of an agent, shut in: the frame has no origin of its own, so it reaches neither Desk nor
 * its storage. Never give it `allow-same-origin`. What it may load is up to the rules of page.rs.
 */
function Frame({ id, version, how, title, className }: { id: string; version: number; how: "live" | "still"; title: string; className?: string }) {
  const where = isTauriRuntime() ? { src: artifactUrl(id, version, how) } : { srcDoc: artifactFixture.page };
  return <iframe {...where} className={className} title={title} sandbox={how === "live" ? "allow-scripts" : ""} referrerPolicy="no-referrer" loading={how === "still" ? "lazy" : undefined} />;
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
const running = {
  get: () => {
    try {
      return localStorage.getItem(RUNNING);
    } catch {
      return null;
    }
  },
  set: (key: string | null) => {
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
export function ArtifactPage({ artifact, version }: { artifact: Artifact; version: number }) {
  const tr = useTr();
  const key = `${artifact.id}/${version}`;
  const scripts = artifact.format === "html";
  const [held, setHeld] = useState(() => scripts && running.get() === key);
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
      <div className="art-page">
        <Frame key={held ? "still" : "live"} id={artifact.id} version={version} how={held ? "still" : "live"} title={artifact.name} />
      </div>
    </>
  );
}
