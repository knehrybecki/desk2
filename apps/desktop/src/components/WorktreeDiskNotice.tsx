import { useState, type ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTr } from "@/dc/useTr";
import { usePrefs } from "@/state/prefs";
import { useToast } from "@/components/ui/toast";
import { DISK_KEY, diskSize, useWorktreeDisk, worktreeDisk, type DiskTask } from "@/lib/worktreeDisk";

const SHOWN = 3;

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <article className="surface" role="status" style={{ padding: "10px 12px", borderRadius: 12, background: "var(--elevated)", border: "1px solid var(--hairline-strong)", boxShadow: "var(--shadow-2xl)", pointerEvents: "auto" }}>
      <strong>{title}</strong>
      {children}
    </article>
  );
}

/** What waits for the disk of the worktrees, what stopped with it, and too little space. */
export function WorktreeDiskNotice({ locked, onOptions }: { locked: boolean; onOptions: () => void }) {
  const tr = useTr();
  const { lang } = usePrefs();
  const toast = useToast();
  const qc = useQueryClient();
  const { chosen, mac, tasks, paused, disks } = useWorktreeDisk();
  /** Notices the owner has put away; one comes back when it is about something else. */
  const [put, setPut] = useState<string[]>([]);
  const act = useMutation({
    mutationFn: ({ task, here }: { task: DiskTask; here: boolean }): Promise<unknown> => (here ? worktreeDisk.here(task.id) : worktreeDisk.drop(task.id)),
    onError: (e) => toast(String(e)),
    onSettled: () => void qc.invalidateQueries({ queryKey: DISK_KEY }),
  });
  if (locked) return null;

  const later = (key: string) => <button type="button" className="btn-ghost btn-sm" onClick={() => setPut([...put, key])}>{tr("Później")}</button>;
  const what = (task: DiskTask) => <div className="mono cut" title={task.branch}>{task.project.split(/[\\/]/).pop()} · {task.branch}</div>;
  const rest = (n: number) => n > SHOWN && <div className="muted" style={{ fontSize: 12 }}>{tr("i jeszcze {n}").replace("{n}", String(n - SHOWN))}</div>;

  const waiting = tasks.filter((t) => t.state === "waiting");
  const failed = tasks.filter((t) => t.state === "failed");
  const waitKey = `wait ${waiting.map((t) => t.id).join()}`;
  const off = disks.flatMap((disk) => {
    const n = paused.filter((p) => p.disk === disk.id).length;
    const key = `off ${disk.id} ${disk.present}`;
    // Present and paused at once: only for the moment in which it starts again, or is let go.
    return n && !disk.present && !put.includes(key) ? [{ disk, n, key }] : [];
  });
  const low = [
    ...(mac.low ? [{ key: "low mac", text: tr("Na tym komputerze zostało mało miejsca: {free}.").replace("{free}", diskSize(mac.free, lang)) }] : []),
    ...(chosen?.space.low ? [{ key: `low ${chosen.id}`, text: tr("Na dysku „{disk}” zostało mało miejsca: {free}.").replace("{disk}", chosen.name).replace("{free}", diskSize(chosen.space.free, lang)) }] : []),
  ].filter((l) => !put.includes(l.key));

  return (
    <>
      {!!waiting.length && !put.includes(waitKey) && (
        <Card title={tr("Czeka na dysk „{disk}”").replace("{disk}", waiting[0].disk)}>
          <div className="muted" style={{ fontSize: 12 }}>{tr("Ruszy samo, gdy podłączysz dysk.")}</div>
          {waiting.slice(0, SHOWN).map((task) => (
            <div key={task.id} style={{ marginTop: 6 }}>
              {what(task)}
              <div className="row wrap" style={{ gap: 6, marginTop: 4 }}>
                <button type="button" className="btn-primary btn-sm" disabled={act.isPending} onClick={() => act.mutate({ task, here: true })}>{tr("Zrób na tym komputerze")}</button>
                {/* A step belongs to a run, which is stopped where it was started. */}
                {task.kind !== "step" && <button type="button" className="btn-ghost btn-sm" disabled={act.isPending} onClick={() => act.mutate({ task, here: false })}>{tr("Nie rób tego")}</button>}
              </div>
            </div>
          ))}
          {rest(waiting.length)}
          <div style={{ marginTop: 6 }}>{later(waitKey)}</div>
        </Card>
      )}
      {!!failed.length && (
        <Card title={tr("Nie udało się po powrocie dysku")}>
          {failed.slice(0, SHOWN).map((task) => (
            <div key={task.id} style={{ marginTop: 6 }}>
              {what(task)}
              <div className="muted" style={{ fontSize: 12, overflowWrap: "anywhere" }}>{task.error}{task.path && <> <span className="mono">{task.path}</span></>}</div>
              <button type="button" className="btn-ghost btn-sm" disabled={act.isPending} onClick={() => act.mutate({ task, here: false })}>{tr("Usuń z listy")}</button>
            </div>
          ))}
          {rest(failed.length)}
        </Card>
      )}
      {off.map(({ disk, n, key }) => (
        <Card key={key} title={tr("Dysk „{disk}” jest odłączony").replace("{disk}", disk.name)}>
          <div className="muted" style={{ fontSize: 12 }}>{tr("Wstrzymane sesje: {n}. Ruszą same, gdy go podłączysz.").replace("{n}", String(n))}</div>
          <div style={{ marginTop: 6 }}>{later(key)}</div>
        </Card>
      ))}
      {!!low.length && (
        <Card title={low.map((l) => l.text).join(" ")}>
          <div className="row" style={{ gap: 6, marginTop: 6 }}>
            {chosen && <button type="button" className="btn-primary btn-sm" onClick={() => { setPut([...put, ...low.map((l) => l.key)]); onOptions(); }}>{tr("Zobacz, co przenieść")}</button>}
            <button type="button" className="btn-ghost btn-sm" onClick={() => setPut([...put, ...low.map((l) => l.key)])}>{tr("Później")}</button>
          </div>
        </Card>
      )}
    </>
  );
}
