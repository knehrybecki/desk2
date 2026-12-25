import type { ReactNode } from "react";
import { Check, Play, X } from "lucide-react";
import type { Notice } from "@desk2/protocol";
import type { NoticeButton } from "@/components/notices/parts";
import { durationText, fill, type Tr } from "./startText";

type State = "wait" | "work" | "bad" | "done" | "miss" | "idle";
/** The state is a shape and a sign as well as a colour; its word stands beside it. */
export function Mark({ is }: { is: State }) {
  const Icon = is === "work" ? Play : is === "done" ? Check : is === "bad" || is === "miss" ? X : null;
  return <span className={`st-i is-${is}`} aria-hidden="true">{Icon ? <Icon size={12} strokeWidth={3} /> : is === "wait" ? "!" : null}</span>;
}

export function Head({ children, link, onLink }: { children: ReactNode; link?: string; onLink?: () => void }) {
  return (
    <div className="st-head">
      <h2>{children}</h2>
      {link && <button type="button" className="st-b is-text" onClick={onLink}>{link}</button>}
    </div>
  );
}

/** In the first field its answers are the main buttons; below they are quiet. Opening is main only where nothing else can be done. */
export function Buttons({ list, big }: { list: NoticeButton[]; big?: boolean }) {
  const main = (b: NoticeButton) => big && (b.does === "allow" || b.does === "ready" || b.does === "run" || list.length === 1);
  return (
    <div className="st-acts">
      {list.map((b) => (
        <button key={b.does + b.text} type="button" className={`st-b${main(b) ? " is-main" : b.does === "open" && list.length > 1 ? " is-text" : ""}${big ? " is-big" : ""}`} disabled={b.disabled} onClick={b.press}>{b.text}</button>
      ))}
    </div>
  );
}

export const waited = (n: Notice, now: number, tr: Tr) => fill(tr("czeka {time}"), { time: durationText(now - n.at * 1000, tr) });

/** Whether it can be agreed to right here: then nothing of it may be hidden. */
export const agrees = (list: NoticeButton[]) => list.some((b) => b.does === "allow" || b.does === "ready");
