import { useState } from "react";
import { Check, CircleAlert, FileText, KeyRound, Undo2 } from "lucide-react";
import { AgentAvatar } from "@/components/AgentAvatar";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFoot, DialogHead } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import type { GivenRow, KeepChoice, LinkChoice, SharedLink, SharedOverview } from "@/lib/skillsShareApi";
import { useT } from "@/state/prefs";
import { choices, conflicts, firstPicks, gets, givenLinks, givenSkills, heldBack, keepOf, lacksLinks, lacksSkills, receivers, withKeep, type Picks } from "./skillsShare";
import { Faces, Fold, KeepRow, KeyBadge, nameOf, namesOf, Place, underName, useBoth, useCount } from "./skillsParts";

const without = (list: string[], item: string) => list.filter((x) => x !== item);

/** What everybody gets, before anything is written. */
export function GiveDialog({ all, busy, stale, onGive, onClose }: { all: SharedOverview; busy: boolean; /** Why what is shown here may be out of date. */ stale: string; onGive: (agents: string[], links: LinkChoice[], keep: KeepChoice) => void; onClose: () => void }) {
  const t = useT();
  const both = useBoth();
  const count = useCount();
  const [picks, setPicks] = useState<Picks>(() => firstPicks(all));
  const set = (patch: Partial<Picks>) => setPicks((was) => ({ ...was, ...patch }));
  const skills = givenSkills(all);
  const clash = conflicts(all).filter((c) => picks.agents.includes(c.agent));
  // Only what somebody can still get, or has in another form.
  const links = givenLinks(all).filter((l) => l.conflicts.length || all.agents.some((a) => !l.on.includes(a) && !l.cannot.some((c) => c.agent === a)));
  const keyed = links.filter((l) => l.key && !picks.skipped.includes(l.id) && receivers(picks, l).length);
  const sent = choices(all, picks);
  const total = both(new Set(picks.agents.flatMap((a) => lacksSkills(all, a).map((s) => s.id))).size, links.filter((l) => sent.some((c) => c.id === l.id) && receivers(picks, l).length).length);
  const refused = givenLinks(all).flatMap((l) => l.cannot.filter((c) => !l.on.includes(c.agent)).map((c) => ({ ...c, name: l.name })));
  const stays = [...all.connectors, ...all.plugins, ...new Set(refused.map((r) => r.name))];
  return (
    <Dialog modal className="sk-dialog" label={t("sks.give")} onClose={busy ? () => {} : onClose}>
      <DialogHead title={t("sks.give")} subtitle={t("sks.dialogHint")} />
      <div className="sk-body">
        <section>
          <h3>{t("sks.who")}</h3>
          <div className="sk-who">{all.agents.map((a) => {
            const yes = picks.agents.includes(a), { skills: s, links: c } = gets(all, picks, a);
            const damaged = all.damaged.find((d) => d.agent === a), held = yes ? heldBack(all, picks, a).map((l) => l.name).join(", ") : "";
            const now = [both(s, c), held && t("sks.heldBack", { names: held })].filter(Boolean).join(" · ");
            return (
              <label key={a} className="check">
                <input type="checkbox" checked={yes} disabled={!!damaged} onChange={() => set({ agents: yes ? without(picks.agents, a) : all.agents.filter((x) => x === a || picks.agents.includes(x)) })} />
                <AgentAvatar id={a} size="sm" />
                <span className="sk-two"><b>{nameOf(a)}</b><span>{damaged ? <span className="t-rose">{underName(a, damaged.why)}</span> : !yes ? t("sks.noChange") : now || t(lacksLinks(all, a).length ? "sks.noChange" : "sks.already")}</span></span>
              </label>
            );
          })}</div>
        </section>
        {clash.map(({ link, agent, theirs, key }) => {
          const id = `${link.id}|${agent}`, claude = picks.replace.includes(id);
          return (
            <section key={id} className="sk-conflict">
              <h3>{t(key ? "sks.conflictKey" : link.program ? "sks.conflictProgram" : "sks.conflictPlace", { name: link.name, agent: nameOf(agent) })}</h3>
              <div className="sk-pair" role="radiogroup" aria-label={link.name}>
                <label><input type="radio" name={id} checked={!claude} onChange={() => set({ replace: without(picks.replace, id) })} /><span className="sk-two"><b>{t("sks.keepTheirs", { agent: nameOf(agent) })}</b><span className={key ? "" : "mono"}>{key ? t("sks.anotherKey") : theirs}</span></span></label>
                <label><input type="radio" name={id} checked={claude} onChange={() => set({ replace: [...picks.replace, id] })} /><span className="sk-two"><b>{t("sks.takeClaude")}</b><span className="mono">{link.place}</span></span></label>
              </div>
            </section>
          );
        })}
        {links.length > 0 && (
          <section>
            <h3>{t("sks.links")}</h3>
            <p>{t("sks.linksHint")}</p>
            <ul className="sk-rows">{links.map((l) => {
              const off = picks.skipped.includes(l.id), to = receivers(picks, l), wait = l.key && !picks.keys && to.length > 0;
              return (
                <li key={l.id} data-off={off || wait || undefined}>
                  <span className="sk-two"><b>{l.name}{l.key && <KeyBadge />}</b><Place link={l} /></span>
                  {!off && (wait ? <span className="sk-soft">{t("sks.needsConsent")}</span> : <Faces of={to} />)}
                  <Switch label={t("sks.giveLink", { name: l.name })} checked={!off} onChange={(v) => set({ skipped: v ? without(picks.skipped, l.id) : [...picks.skipped, l.id] })} />
                </li>
              );
            })}</ul>
          </section>
        )}
        {skills.length > 0 && (
          <Fold title={count("skills", skills.length)} sum={skills.map((s) => s.name).join(", ")}>
            <p>{t("sks.skillsHint")}</p>
            <ul className="sk-rows">{skills.map((s) => (
              <li key={s.id}><span className="sk-two"><b>{s.name}{s.scripts && <span className="badge">{t("sks.scripts")}</span>}</b><span className="sk-about">{s.about}</span></span><Faces of={picks.agents.filter((a) => !s.on.includes(a))} /></li>
            ))}</ul>
          </Fold>
        )}
        {stays.length > 0 && (
          <Fold title={t("sks.cannot")} sum={stays.join(", ")}>
            <ul className="sk-plain">
              {all.connectors.length > 0 && <li>{t("sks.cannotConnectors", { names: all.connectors.join(", ") })}</li>}
              {all.plugins.length > 0 && <li>{t("sks.cannotPlugins", { names: all.plugins.join(", ") })}</li>}
              {refused.map((r) => <li key={r.name + r.agent}>{t("sks.cannotLink", { name: r.name, agent: nameOf(r.agent), why: r.why })}</li>)}
            </ul>
          </Fold>
        )}
        <KeepRow on={picks.keep} disabled={busy} onChange={(v) => setPicks((was) => withKeep(was, v))} />
        {(keyed.length > 0 || picks.keep) && (
          <label className="check sk-consent"><span className="sk-mark"><input type="checkbox" checked={picks.keys} onChange={() => set({ keys: !picks.keys })} /></span>
            <span className="sk-two"><b>{t(!picks.keep ? "sks.consent" : keyed.length ? "sks.consentAlways" : "sks.consentLater", { names: keyed.map((l) => l.name).join(", ") })}</b><span>{t("sks.consentHint")}</span></span></label>
        )}
      </div>
      <DialogFoot className="sk-foot">
        <span className="sk-soft">{stale ? <span className="t-rose" role="alert">{stale}</span> : keyed.length > 0 && !picks.keys ? t("sks.without", { names: keyed.map((l) => l.name).join(", ") }) : t("sks.undoHint")}</span>
        <span className="row"><Button variant="quiet" disabled={busy} onClick={onClose}>{t("sks.cancel")}</Button>
          <Button variant="primary" busy={busy} disabled={!!stale || !total} onClick={() => onGive(picks.agents, sent, keepOf(all, picks))}>
            {busy ? t("sks.saving") : total ? t("sks.giveNow", { what: total }) : t("sks.nothing")}</Button></span>
      </DialogFoot>
    </Dialog>
  );
}

/** `trouble`: connections that do not answer; null while they are still being tried. */
export function ResultDialog({ rows, trouble, saved, open, busy, onUndo, onAgain, onFile, onClose }: {
  rows: GivenRow[]; trouble: string[] | null; /** Something was written, so there is something to undo. */ saved: boolean; open: { n: number; agents: string[] }; busy: boolean; onUndo: () => void; onAgain: () => void; onFile: (path: string) => void; onClose: () => void;
}) {
  const t = useT();
  const both = useBoth();
  const count = useCount();
  const bad = rows.filter((r) => r.error), file = bad.find((r) => r.file)?.file;
  const title = bad.length ? t("sks.notSaved", { agents: namesOf(bad.map((r) => r.agent)) }) : trouble?.length ? count("doneTrouble", trouble.length) : t("sks.done");
  return (
    <Dialog modal className="sk-dialog is-small" label={title} onClose={onClose}>
      <DialogHead title={title} />
      <div className="sk-body">
        <ul className="sk-rows">{rows.map((r) => {
          const what = both(r.skills, r.links);
          return (
            <li key={r.agent}><AgentAvatar id={r.agent} size="sm" />
              <span className="sk-two"><b>{nameOf(r.agent)}</b>{(what || !r.error) && <span>{what ? `+ ${what}` : t("sks.noChange")}</span>}{r.error && <span role="alert">{underName(r.agent, r.error)}</span>}</span>
              {r.error ? <CircleAlert size={16} className="t-rose" aria-label={t("sks.error")} /> : <Check size={16} className="t-emerald" aria-label={t("sks.saved")} />}</li>
          );
        })}</ul>
        {trouble === null && <p role="status">{t("sks.checking")}</p>}
        {trouble?.map((name) => (
          <div className="sk-trouble" key={name}><span className="sk-mark"><CircleAlert size={16} className="t-rose" aria-hidden /></span><span className="sk-two"><b>{t("sks.noAnswer", { name })}</b><span>{t("sks.noAnswerHint")}</span></span></div>
        ))}
        {saved && <p>{t("sks.works")}{open.n > 0 && ` ${count("sessions", open.n, { agents: namesOf(open.agents) })}`}</p>}
      </div>
      <DialogFoot className="sk-foot">
        {saved ? <button type="button" className="btn-ghost" disabled={busy} onClick={onUndo}><Undo2 size={14} aria-hidden />{t(bad.length ? "sks.undoAll" : "sks.undo")}</button> : <span />}
        <span className="row">
          {file && <button type="button" className="btn-ghost" onClick={() => onFile(file)}><FileText size={14} aria-hidden />{t("sks.showFile")}</button>}
          {bad.length ? <button type="button" className="btn-primary" disabled={busy} onClick={onAgain}>{t("sks.again")}</button> : <button type="button" className="btn-primary" onClick={onClose}>{t("sks.close")}</button>}
        </span>
      </DialogFoot>
    </Dialog>
  );
}

/** One connection for one agent, or for all of them. */
export function OneDialog({ link, agents, busy, onGive, onClose }: { link: SharedLink; agents: string[]; busy: boolean; onGive: () => void; onClose: () => void }) {
  const t = useT();
  return (
    <Dialog modal className="sk-dialog is-small" label={t("sks.oneTitle", { name: link.name })} onClose={onClose}>
      <DialogHead title={t("sks.oneTitle", { name: link.name })} subtitle={<span className="row wrap">{t("sks.oneTo")} {agents.map((a) => <span className="row" key={a}><AgentAvatar id={a} size="xs" />{nameOf(a)}</span>)}</span>} />
      <div className="sk-body"><Place link={link} />{link.key && <span className="sk-place"><KeyRound size={14} aria-hidden /><span>{t("sks.oneKey")}</span></span>}</div>
      <DialogFoot><Button variant="quiet" onClick={onClose}>{t("sks.cancel")}</Button>
        <Button variant="primary" disabled={busy || !agents.length} onClick={onGive}>{t(link.key ? "sks.oneGiveKey" : "sks.oneGive")}</Button></DialogFoot>
    </Dialog>
  );
}
