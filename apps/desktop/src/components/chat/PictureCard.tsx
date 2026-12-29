import { useQuery } from "@tanstack/react-query";
import { useState, type CSSProperties, type ReactNode } from "react";
import { useDeskLocked } from "@/components/lockContext";
import { api } from "@/lib/api";
import type { AnswerPart } from "@/lib/answerParts";
import type { MadePicture } from "@/lib/madePicture";
import { openArtifact, useArtifact } from "@/routes/artifacts/artifactData";
import { useChatCardEnv } from "./cards/ChatCardContext";
import { D, Icon } from "./icons";

type Tr = (text: string) => string;

/** Twice the widest place in a conversation, for a sharp screen. */
const WIDTH = 1400;

/** The place of a picture is as high as the picture will be, so nothing moves when it comes. */
const place = (shape: string): CSSProperties => {
  const [w, h] = shape.split(":").map(Number);
  return { "--cx-ratio": String(w! / h!) } as CSSProperties;
};

/** A picture an agent had made: first its place, then the picture with whose limit it used, or why there is none. */
export function PictureCard({ part, tr, label, enter }: {
  part: Extract<AnswerPart, { kind: "picture" }>;
  tr: Tr;
  /** "Rysuje obrazek", with the light of the step that runs now. */
  label: ReactNode;
  enter: boolean;
}) {
  const cls = enter ? "cx-card cx-part-enter" : "cx-card";
  if (part.picture) return <Made picture={part.picture} shape={part.shape} tr={tr} cls={cls} />;
  if (!part.drawing) return <div className={cls}><div className="cx-head cx-picture-said"><Icon d={D.picture} /><span>{part.said}</span></div></div>;
  return (
    <div className={cls} role="status" aria-busy="true">
      <div className="cx-picture"><div className="cx-picture-box" style={place(part.shape)} /></div>
      <div className="cx-head"><Icon d={D.picture} />{label}</div>
    </div>
  );
}

function Made({ picture, shape, tr, cls }: { picture: MadePicture; shape: string; tr: Tr; cls: string }) {
  const { id, version, from, left } = picture;
  const env = useChatCardEnv();
  const locked = useDeskLocked();
  const { artifact: known } = useArtifact(id);
  const artifact = env.madePicture ? undefined : known;
  const name = artifact?.name || picture.name || tr("Obrazek");
  const { data: url, isError } = useQuery({
    queryKey: ["picture", ...(env.madePicture ? [env.threadId] : []), id, version], enabled: !locked, retry: false, staleTime: Infinity, gcTime: 60_000,
    queryFn: () => (env.madePicture ? env.madePicture(id) : api.pictureView(id, version, WIDTH)),
  });
  const [saved, setSaved] = useState<{ state: "saving" | "done" | "failed"; text: string } | null>(null);
  const save = async () => {
    setSaved({ state: "saving", text: "" });
    try {
      setSaved({ state: "done", text: await api.pictureSave(id, version, env.root) });
    } catch (e) {
      setSaved({ state: "failed", text: String(e) });
    }
  };
  // A loose conversation has no folder to save it in.
  const inProject = !!artifact?.project && !!env.root;
  return (
    <figure className={cls} data-artifact={id}>
      <div className="cx-picture">
        <button type="button" className="cx-picture-box" style={place(shape)} aria-label={tr("Powiększ: {name}").replace("{name}", name)} disabled={!artifact} onClick={() => openArtifact(id, undefined, version)}>
          {url ? <img src={url} alt={name} /> : isError && <span className="muted">{tr("Tego obrazka nie ma już w Desku.")}</span>}
        </button>
      </div>
      <figcaption className="cx-head cx-picture-foot">
        <Icon d={D.picture} />
        <span className="cx-name" title={name}>{name}</span>
        {from && <span className="muted" title={tr("Obrazek zużył Twój limit u tego dostawcy.")}>{from}</span>}
        <span className="grow" />
        {inProject && saved?.state !== "done" && <button type="button" className="sbtn" disabled={saved?.state === "saving"} onClick={() => void save()}>{tr("Zapisz w projekcie")}</button>}
        {env.sendMessage && !env.stale && (
          <button type="button" className="sbtn" disabled={left === 0} title={left === 0 ? tr("Ta rozmowa ma już wszystkie obrazki, na które pozwalają ustawienia.") : undefined} onClick={() => env.sendMessage!(tr("Zrób inny obrazek zamiast „{name}”.").replace("{name}", name))}>
            {tr("Zrób inny")}
          </button>
        )}
        {(saved?.state === "done" || saved?.state === "failed") && (
          <span className={saved.state === "done" ? "cx-picture-note muted" : "cx-picture-note cx-bad"} role="status">{saved.state === "done" ? tr("Zapisano: {path}").replace("{path}", saved.text) : saved.text}</span>
        )}
      </figcaption>
    </figure>
  );
}
