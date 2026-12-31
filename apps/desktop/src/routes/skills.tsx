import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, FileText, Minus, Plus, RefreshCw, Search, Undo2 } from "lucide-react";
import { AgentAvatar } from "@/components/AgentAvatar";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFoot, DialogHead } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/api";
import { listMotion } from "@/lib/listMotion";
import { skillsDataApi } from "@/lib/skillsDataApi";
import type { GivenRow, KeepChoice, LinkChoice, SharedLink, SharedSkill } from "@/lib/skillsShareApi";
import { useDesk } from "@/state/deskContext";
import { usePrefs, useT } from "@/state/prefs";
import { AddDialog } from "./skillsAdd";
import { GiveDialog, OneDialog, ResultDialog } from "./skillsGive";
import { cannot, conflicts, everybodyHas, givenLinks, givenSkills, lacksLinks, lacksSkills, possibleLinks, split } from "./skillsShare";
import { KeepRow, KeyBadge, nameOf, namesOf, Place, underName, useBoth, useDeedText } from "./skillsParts";
import { SKILLS_KEY as KEY, SKILLS_NEWS_KEY } from "@/components/SkillsSameNotice";

type Tested = "wait" | "ok" | { error: string };
/** A connection that was added comes in once; the others make room for it. */
const linksMotion = listMotion(".sk-link");
const agentOf = (id: string) => (id === "antigravity" ? "agy" : id);

/** Skills and connections (MCP): who has what, and giving the others the same as Claude. */
export function SkillsHubView() {
  const t = useT();
  const both = useBoth();
  const deedText = useDeedText();
  const { lang } = usePrefs();
  const toast = useToast();
  const qc = useQueryClient();
  const { layout, projects, sessions } = useDesk();
  const extra = useMemo(() => [...new Set([...(layout?.extraFolders ?? []), ...projects.map((p) => p.path)])], [layout?.extraFolders, projects]);
  const { data: all, error, isFetching, refetch } = useQuery({ queryKey: [KEY, extra], queryFn: () => api.skillsShareLoad(extra) });
  // Opening the screen is a look too: what came of it is told as always.
  useEffect(() => { void qc.invalidateQueries({ queryKey: SKILLS_NEWS_KEY }); }, [qc, all?.deed?.id, all?.asked]);

  const [tab, setTab] = useState<"skills" | "links">("skills");
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<"give" | "add" | null>(null);
  const [one, setOne] = useState<{ link: SharedLink; agents: string[] } | null>(null);
  const [shown, setShown] = useState<string | null>(null);
  const [result, setResult] = useState<{ rows: GivenRow[]; undo: number | null; trouble: string[] | null; again: () => void } | null>(null);
  /** The result closed with an error in it: the top of the screen keeps the way back to it until something changes. */
  const [failed, setFailed] = useState<typeof result>(null);
  const [tests, setTests] = useState<Record<string, Tested>>({});

  /** One change at a time; the screen shows what is on the disk afterwards, also after an error. */
  const change = useMutation({
    mutationFn: (run: () => Promise<void>) => run(),
    onError: (e) => toast(String(e)),
    onSettled: () => Promise.all([qc.invalidateQueries({ queryKey: [KEY] }), qc.invalidateQueries({ queryKey: ["chat-shared-mcp"] })]),
  });
  const busy = change.isPending;
  const run = (action: () => Promise<void>) => { setFailed(null); change.mutate(action); };

  const give = (agents: string[], links: LinkChoice[], keep: KeepChoice) => run(async () => {
    const { rows, undo: saved } = await api.skillsShareGive(agents, links, keep);
    setOpen(null);
    const again = () => give(agents, links, keep);
    const tried = links.length > 0 && rows.some((r) => r.links > 0);
    setResult({ rows, undo: saved, trouble: tried ? null : [], again });
    if (!tried) return;
    // The window does not wait: a program may take seconds to start.
    void Promise.all(links.map((l) => api.skillsShareTest(l.id, extra).then(() => "", () => all?.links.find((x) => x.id === l.id)?.name ?? l.id)))
      .then((names) => setResult((was) => (was?.rows === rows ? { ...was, trouble: names.filter(Boolean) } : was)));
  });
  const undo = (id: number, byItself = false) => run(async () => { await api.skillsShareUndo(id); setResult(null); toast(t(byItself ? "sks.undoneDeed" : "sks.undone")); });
  const closeResult = () => { setFailed(result?.rows.some((r) => r.error) ? result : null); setResult(null); };
  const setSkill = (s: SharedSkill, agents: string[], on: boolean) => run(() => api.skillsShareSkill(s.id, agents, on, extra));
  /** `key`: only from the window that asked for it. Without it Desk refuses to hand a key over. */
  const linkOn = (link: SharedLink, agents: string[], on: boolean, key = false) =>
    run(async () => { await api.skillsShareLink({ id: link.id, place: link.place, key, replace: [] }, agents, on, extra); setOne(null); });
  const setLink = (link: SharedLink, agents: string[], on: boolean) => {
    // Turning on again what the agent has of its own hands over nothing.
    const fresh = agents.filter((a) => !link.conflicts.some((c) => c.agent === a));
    if (on && link.key && fresh.length) setOne({ link, agents });
    else linkOn(link, agents, on);
  };
  const test = async (link: SharedLink) => {
    const put = (is: Tested) => setTests((was) => ({ ...was, [link.id]: is }));
    put("wait");
    await api.skillsShareTest(link.id, extra).then(() => put("ok"), (e) => put({ error: String(e) }));
  };
  const openFile = (path: string) => void api.openFile(...split(path)).catch((e) => toast(String(e)));

  const head = (
    <header className="page-head">
      <div className="stack">
        <h1 className="hero-title">{t("sks.title")}</h1>
        <div className="muted">{t("sks.lead")}</div>
      </div>
      <button type="button" className="btn-ghost" disabled={isFetching} onClick={() => void refetch()}><RefreshCw size={14} className={isFetching ? "is-loading-icon" : ""} aria-hidden />{t("sks.refresh")}</button>
    </header>
  );
  if (!all) {
    return (
      <div className="scr stage-bg skills"><div className="page">{head}
        <section className="surface sk-card">{error ? <><h2>{t("sks.failed")}</h2><p role="alert">{String(error)}</p></> : <p role="status">{t("sks.loading")}</p>}</section>
      </div></div>
    );
  }

  const damaged = (a: string) => all.damaged.find((d) => d.agent === a);
  // What stands here is from before the error: nothing may be written because of it.
  const stale = error ? t("sks.stale", { why: String(error) }) : "";
  const locked = busy || !!stale;
  const agents = all.agents, skills = givenSkills(all), links = givenLinks(all);
  const empty = !skills.length && !links.length;
  const same = everybodyHas(all), clash = conflicts(all);
  const waiting = all.links.find((l) => all.waiting.includes(l.id));
  const deed = all.deed;
  const keep = <>
    <KeepRow on={all.keep} disabled={locked} onChange={(v) => run(() => api.skillsShareKeep(v, false))} />
    {all.keep && <div className="sk-keep is-under"><span className="sk-two"><b>{t("sks.keepKeys")}</b><span>{t("sks.keepKeysHint")}</span></span><Switch label={t("sks.keepKeys")} checked={all.keys} disabled={locked} onChange={(v) => run(() => api.skillsShareKeep(true, v))} /></div>}
    {deed && <div className="sk-keep is-under"><span className="sk-two"><b>{t("sks.deed")}</b><span>{new Date(deed.at * 1000).toLocaleString(lang, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}. {deedText(deed)}</span></span>
      {deed.undo && <button type="button" className="btn-ghost btn-sm" disabled={locked} aria-label={t("sks.undoDeed")} title={t("sks.undoDeed")} onClick={() => undo(deed.id, true)}><Undo2 size={12} aria-hidden />{t("sks.undo")}</button>}</div>}
  </>;
  const canGet = (l: SharedLink) => agents.filter((a) => !cannot(l, a) && !damaged(a));
  const rows = all.skills.filter((s) => (s.name + s.about).toLowerCase().includes(query.trim().toLowerCase()));
  const picked = all.skills.find((s) => s.id === shown);
  const got = result ? sessions.map((s) => agentOf(s.agent)).filter((a) => result.rows.some((r) => r.agent === a && (r.skills || r.links))) : [];

  const title = failed ? t("sks.notAll") : waiting ? t("sks.new", { name: waiting.name }) : same ? t("sks.same") : t("sks.differ");
  const last = all.undo;
  const undoButton = last && <button type="button" className="btn-ghost" disabled={locked} title={last.names.length ? t("sks.undoWhat", { names: last.names.join(", ") }) : undefined} onClick={() => undo(last.id)}><Undo2 size={14} aria-hidden />{t("sks.undo")}</button>;
  const card = empty ? (
    <section className="surface sk-card is-empty">
      <AgentAvatar id="bot-blob-blue" size={48} state="idle" />
      <h2>{t("sks.empty")}</h2><p>{t("sks.emptyHint")}</p>
      <button type="button" className="btn-primary" onClick={() => setOpen("add")}>{t("sks.add")}</button>
    </section>
  ) : !agents.length ? (
    <section className="surface sk-card"><h2>{t("sks.claudeHas", { what: both(skills.length, links.length) })}</h2><p>{t("sks.nobody")}</p></section>
  ) : (
    <section className="surface sk-card" aria-label={t("sks.card")}>
      <div className="sk-top">
        <div className="sk-say">
          <h2>{same && !waiting && !failed && <Check size={18} className="t-emerald" aria-hidden />}{title}</h2>
          {failed ? <p>{t("sks.notAllHint", { agents: namesOf(failed.rows.filter((r) => r.error).map((r) => r.agent)) })}</p> : waiting ? <p>{t("sks.newHint")}</p> : !same && <p>{t("sks.claudeHas", { what: both(skills.length, links.length) })}</p>}
        </div>
        <span className="row wrap">
          {failed ? <button type="button" className="btn-primary" onClick={() => setResult(failed)}>{t("sks.seeWhat")}</button> : waiting ? <>
            {undoButton}
            <button type="button" className="btn-ghost" disabled={locked} onClick={() => run(() => api.skillsShareOnlyClaude(waiting.id))}>{t("sks.onlyClaude")}</button>
            <button type="button" className="btn-primary" disabled={locked} onClick={() => setOne({ link: waiting, agents: canGet(waiting).filter((a) => !waiting.on.includes(a)) })}>{t("sks.seeGive")}</button>
          </> : <>
            {undoButton}
            {!same ? <button type="button" className="btn-primary sk-main" disabled={locked} onClick={() => setOpen("give")}>{t("sks.give")}</button>
              : clash.length > 0 && <button type="button" className="btn-ghost" onClick={() => setOpen("give")}>{t("sks.compare")}</button>}
          </>}
        </span>
      </div>
      {stale && <p className="t-rose" role="alert">{stale}</p>}
      {(!waiting || failed || all.damaged.length > 0 || all.trouble.length > 0) && <ul className="sk-agents">{agents.map((a) => {
        const s = lacksSkills(all, a).length, c = lacksLinks(all, a).length, cc = possibleLinks(all, a).length, bad = damaged(a);
        const stuck = all.trouble.find((x) => x.agent === a);
        const unsaved = failed?.rows.some((r) => r.agent === a && r.error);
        const has = [skills.length > 0 && t("sks.hasSkills", { n: skills.length - s, of: skills.length }), cc > 0 && t("sks.hasLinks", { n: cc - c, of: cc })].filter(Boolean).join(", ");
        return (
          <li key={a}><AgentAvatar id={a} size="sm" />
            <span className="sk-two"><b>{nameOf(a)}</b><span>{bad ? <span className="t-rose">{underName(a, bad.why)}</span> : unsaved ? <span className="t-rose">{t("sks.unsaved")}</span> : stuck ? <span className="t-rose">{underName(a, stuck.why)}</span> : !s && !c ? t("sks.hasAll") : has}</span>
              {bad && <button type="button" className="btn-ghost btn-sm sk-file" onClick={() => openFile(bad.file)}><FileText size={12} aria-hidden />{t("sks.showFile")}</button>}</span></li>
        );
      })}</ul>}
      {(same || all.keep) && !failed && keep}
      {all.missing.length > 0 && <p className="sk-soft">{t(all.keep ? "sks.missingKeep" : "sks.missing", { agents: namesOf(all.missing) })}</p>}
    </section>
  );

  const badge = (row: { project: string | null }) => row.project && <span className="badge" title={row.project}>{t("sks.ofProject", { name: split(row.project)[1] })}</span>;
  return (
    <div className="scr stage-bg skills">
      <div className="grow sk-scroll">
        <div className="page">
          {head}
          {card}
          {(all.skills.length > 0 || all.links.length > 0) && <>
            <div className="between wrap sk-bar">
              <div className="tabs">
                <button type="button" className="row" aria-pressed={tab === "skills"} onClick={() => setTab("skills")}>{t("sks.tabSkills")}<span className="badge">{all.skills.length}</span></button>
                <button type="button" className="row" aria-pressed={tab === "links"} onClick={() => setTab("links")}>{t("sks.tabLinks")}<span className="badge">{all.links.length}</span></button>
              </div>
              {tab === "skills"
                ? <label className="sk-search"><Search size={14} aria-hidden /><input className="field" type="search" autoCorrect="off" autoCapitalize="none" autoComplete="off" spellCheck={false} aria-label={t("sks.search")} placeholder={t("sks.searchHint")} value={query} onChange={(e) => setQuery(e.target.value)} /></label>
                : <button type="button" className="btn-ghost" onClick={() => setOpen("add")}><Plus size={14} aria-hidden />{t("sks.add")}</button>}
            </div>
            {tab === "skills" ? (
              <div className="surface sk-table">
                {rows.length > 0 ? (
                  <table aria-label={t("sks.table")}>
                    <thead><tr>
                      <th>{t("sks.skill")}</th>
                      {["claude", ...agents].map((a) => <th key={a}><span><AgentAvatar id={a} size="xs" />{nameOf(a)}</span></th>)}
                      {agents.length > 1 && <th className="sk-all">{t("sks.all")}</th>}
                    </tr></thead>
                    <tbody>{rows.map((s) => {
                      const free = agents.filter((a) => !s.locked.includes(a));
                      const why = (a: string) => damaged(a) ? damaged(a)?.why : s.kind === "project" ? t("sks.lockProject") : t("sks.lockGrok");
                      return (
                        <tr key={s.id}>
                          <td><span className="sk-two"><b><button type="button" className="sk-name" aria-label={t("sks.show", { name: s.name })} onClick={() => setShown(s.id)}>{s.name}</button>
                            {s.scripts && <span className="badge">{t("sks.scripts")}</span>}{s.kind === "builtin" && <span className="badge">{t("sks.ofDesk")}</span>}{badge(s)}</b><span className="sk-about">{s.about}</span></span></td>
                          <td>{s.claude ? <Check size={14} className="t-emerald" aria-label={t("sks.inClaude")} /> : <Minus size={14} className="muted" aria-label={t("sks.notInClaude")} />}</td>
                          {agents.map((a) => <td key={a} title={free.includes(a) ? undefined : why(a)}><Switch label={t("sks.switch", { name: s.name, agent: nameOf(a) })} checked={s.on.includes(a)} disabled={locked || !free.includes(a)} onChange={(v) => setSkill(s, [a], v)} /></td>)}
                          {agents.length > 1 && <td className="sk-all"><Switch label={t("sks.switchAll", { name: s.name })} checked={free.length > 0 && free.every((a) => s.on.includes(a))} disabled={locked || free.length < 2} onChange={(v) => setSkill(s, free, v)} /></td>}
                        </tr>
                      );
                    })}</tbody>
                  </table>
                ) : <div className="stack sk-empty" role="status"><AgentAvatar id="bot-blob-blue" size={48} state="asleep" /><div className="muted">{t("sks.none")}</div>{query && <button type="button" className="btn-ghost" onClick={() => setQuery("")}>{t("sks.clear")}</button>}</div>}
              </div>
            ) : all.links.length ? (
              <div className="sk-grid" ref={linksMotion}>{all.links.map((l) => {
                const free = canGet(l), tested = tests[l.id];
                return (
                  <article className="surface sk-link" data-row={l.id} key={l.id}>
                    <div className="between"><h3>{l.name}</h3><span className="row">{badge(l)}{l.kind === "left" && <span className="badge">{t("sks.left")}</span>}{l.key && <KeyBadge />}</span></div>
                    <Place link={l} />
                    {l.conflicts.map((c) => <p className="sk-soft" key={c.agent}>{c.key ? t("sks.otherKey", { agent: nameOf(c.agent) }) : t("sks.otherPlace", { agent: nameOf(c.agent), place: c.theirs })}</p>)}
                    <div className="sk-link-agents">
                      {(l.kind === "claude" || l.kind === "desk") && <div className="between"><span className="row"><AgentAvatar id="claude" size="xs" />Claude</span><Switch label={t("sks.switch", { name: l.name, agent: "Claude" })} checked={l.claude} disabled={locked} onChange={(v) => linkOn(l, ["claude"], v)} /></div>}
                      {agents.map((a) => {
                        const no = damaged(a) ?? cannot(l, a);
                        return <div className="between" key={a} title={no?.why}><span className="row"><AgentAvatar id={a} size="xs" />{nameOf(a)}</span><Switch label={t("sks.switch", { name: l.name, agent: nameOf(a) })} checked={l.on.includes(a)} disabled={locked || !!no} onChange={(v) => setLink(l, [a], v)} /></div>;
                      })}
                    </div>
                    {typeof tested === "object" && <p className="t-rose" role="alert">{tested.error}</p>}
                    <div className="between sk-link-all">
                      <span className="row">
                        {l.kind !== "left" && <Button size="sm" busy={tested === "wait"} onClick={() => void test(l)}>{t(tested === "wait" ? "sks.testing" : "sks.test")}</Button>}
                        {tested === "ok" && <span className="t-emerald row" role="status"><Check size={14} aria-hidden />{t("sks.testOk")}</span>}
                        {l.kind === "project" && l.project && <button type="button" className="btn-ghost btn-sm" onClick={() => openFile(`${l.project}/${l.id.startsWith("grok::") ? ".grok/config.toml" : ".mcp.json"}`)}><FileText size={12} aria-hidden />{t("sks.editSource")}</button>}
                      </span>
                      {free.length > 1 && <span className="row"><b>{t("sks.all")}</b><Switch label={t("sks.switchAll", { name: l.name })} checked={free.every((a) => l.on.includes(a))} disabled={locked} onChange={(v) => setLink(l, v ? free.filter((a) => !l.on.includes(a)) : free, v)} /></span>}
                    </div>
                  </article>
                );
              })}</div>
            ) : <div className="surface sk-table"><div className="stack sk-empty"><AgentAvatar id="bot-blob-blue" size={48} state="idle" /><div className="muted">{t("sks.noLinks")}</div></div></div>}
          </>}
        </div>
      </div>

      {open === "give" && <GiveDialog all={all} busy={busy} stale={stale} onGive={give} onClose={() => setOpen(null)} />}
      {open === "add" && <AddDialog taken={all.links.map((l) => l.name)} agents={agents.filter((a) => ["codex", "gemini", "opencode"].includes(a) && !damaged(a))} onClose={() => setOpen(null)}
        onAdd={async (input) => { await skillsDataApi.add(input, extra); await qc.invalidateQueries({ queryKey: [KEY] }); setOpen(null); setTab("links"); toast(t("sks.added", { name: input.name })); }} />}
      {one && <OneDialog link={one.link} agents={one.agents} busy={locked} onClose={() => setOne(null)} onGive={() => linkOn(one.link, one.agents, true, one.link.key)} />}
      {result && <ResultDialog rows={result.rows} trouble={result.trouble} saved={result.undo !== null} open={{ n: got.length, agents: [...new Set(got)] }} busy={busy} onUndo={() => { if (result.undo !== null) undo(result.undo); }} onAgain={result.again} onFile={openFile} onClose={closeResult} />}
      {picked && (
        <Dialog modal className="sk-dialog" label={t("sks.preview")} onClose={() => setShown(null)}>
          <DialogHead title={picked.name} closeLabel={t("sks.close")} onClose={() => setShown(null)} />
          <div className="sk-body">
            <p>{picked.about}</p>
            {picked.content ? <pre className="code sk-text">{picked.content}</pre> : <div className="mono caption muted sk-path">{picked.path}</div>}
            {picked.kind === "claude" && <div className="sk-keep"><span className="sk-two"><b>{t("sks.useInClaude")}</b></span><Switch label={t("sks.useInClaude")} checked={picked.claude} disabled={locked} onChange={(v) => setSkill(picked, ["claude"], v)} /></div>}
          </div>
          {picked.kind !== "builtin" && <DialogFoot><button type="button" className="btn-primary" onClick={() => openFile(picked.path)}><FileText size={14} aria-hidden />{t("sks.edit")}</button></DialogFoot>}
        </Dialog>
      )}
    </div>
  );
}
