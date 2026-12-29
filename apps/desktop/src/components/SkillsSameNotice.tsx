import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { listen } from "@tauri-apps/api/event";
import { api, isTauriRuntime } from "@/lib/api";
import type { SkillsNews } from "@/lib/skillsShareApi";
import { namesOf, useBoth, useDeedText } from "@/routes/skillsParts";
import { useT } from "@/state/prefs";
import { useToast } from "./ui/toast";

export const SKILLS_KEY = "skills-share";
export const SKILLS_NEWS_KEY = ["skills-share-news"];

/** Whether somebody can see the window now. */
function useShown(): boolean {
  const [shown, setShown] = useState(() => !document.hidden);
  useEffect(() => {
    const look = () => setShown(!document.hidden);
    document.addEventListener("visibilitychange", look);
    return () => document.removeEventListener("visibilitychange", look);
  }, []);
  return shown;
}

/**
 * Keeping the other agents the same as Claude (`skills_hub/share/same.rs`): one question, asked until it is answered, and
 * a quiet word about what Desk did by itself. `here`: the screen itself is open and says it all.
 */
export function SkillsSameNotice({ locked, here, onOpen }: { locked: boolean; here: boolean; onOpen: () => void }) {
  const t = useT();
  const both = useBoth();
  const deedText = useDeedText();
  const toast = useToast();
  const qc = useQueryClient();
  const shown = useShown();
  const told = useRef(new Set<string>());
  const { data: news } = useQuery<SkillsNews>({ queryKey: SKILLS_NEWS_KEY, queryFn: () => api.skillsShareNews([]), enabled: !locked, staleTime: Infinity, retry: false });
  const again = () => Promise.all([qc.invalidateQueries({ queryKey: [SKILLS_KEY] }), qc.invalidateQueries({ queryKey: SKILLS_NEWS_KEY })]);
  const act = useMutation({ mutationFn: (run: () => Promise<void>) => run(), onError: (e) => toast(String(e)), onSettled: again });

  useEffect(() => {
    if (!isTauriRuntime()) return;
    const off = listen("skills-share://news", () => {
      void qc.invalidateQueries({ queryKey: SKILLS_NEWS_KEY });
      void qc.invalidateQueries({ queryKey: [SKILLS_KEY] });
    }, { target: "main" });
    return () => void off.then((fn) => fn()).catch(() => {});
  }, [qc]);

  // Said once, and only when somebody can see it.
  useEffect(() => {
    if (!news || locked || !shown) return;
    const fresh = <T extends { token: string }>(all: T[]) => all.filter((x) => !told.current.has(x.token));
    const done = fresh(news.done), trouble = fresh(news.trouble), held = fresh(news.held);
    const tokens = [...done, ...trouble, ...held].map((x) => x.token);
    if (!tokens.length) return;
    for (const token of tokens) told.current.add(token);
    const see = here ? undefined : { label: t("sks.see"), run: onOpen };
    if (done.length) {
      const all = (part: "given" | "changed" | "gone") => [...new Set(done.flatMap((d) => d[part]))];
      const text = deedText({ given: all("given"), changed: all("changed"), gone: all("gone") });
      const [only] = done;
      if (done.length === 1 && only.undo) toast(text, t("sks.undo"), () => act.mutate(async () => { await api.skillsShareUndo(only.id); toast(t("sks.undoneDeed")); }), see);
      else toast(text, see?.label, see?.run);
    }
    if (held.length) toast(t("sks.held", { names: held.map((x) => x.text).join(", ") }), see?.label, see?.run);
    for (const { text } of trouble) toast(text, see?.label, see?.run);
    void api.skillsShareNews(tokens).catch(() => {});
  }, [news, locked, shown, here, onOpen, act, deedText, t, toast]);

  const ask = news?.ask;
  if (!ask || locked || here) return null;
  const answer = (keep: boolean, keys: boolean) => act.mutate(() => api.skillsShareKeep(keep, keys));
  return (
    <article className="surface" role="status" aria-label={t("sks.ask")} style={{ padding: 12, borderRadius: 12, background: "var(--elevated)", border: "1px solid var(--hairline-strong)", boxShadow: "var(--shadow-2xl)", pointerEvents: "auto" }}>
      <strong>{t("sks.ask")}</strong>
      <div className="muted stack" style={{ fontSize: 12, gap: 6, marginTop: 4 }}>
        <span>{t("sks.askLack", { agents: namesOf(ask.agents), what: both(ask.skills, ask.links) })}</span>
        <span>{t("sks.askHint")}</span>
        <span>{t("sks.askKeys")}</span>
      </div>
      <div className="row wrap" style={{ gap: 6, marginTop: 8 }}>
        <button type="button" className="btn-primary btn-sm" disabled={act.isPending} onClick={() => answer(true, true)}>{t(act.isPending ? "sks.saving" : "sks.askYes")}</button>
        <button type="button" className="btn-ghost btn-sm" disabled={act.isPending} onClick={() => answer(true, false)}>{t("sks.askNoKeys")}</button>
        <button type="button" className="btn-ghost btn-sm" disabled={act.isPending} onClick={() => answer(false, false)}>{t("sks.askLater")}</button>
      </div>
    </article>
  );
}
