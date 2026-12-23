import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTr } from "@/dc/useTr";
import { useToast } from "@/components/ui/toast";
import { isLinux, isMac } from "@/lib/platform";
import { DISK_KEY, diskSize, worktreeDisk, type DiskSpace, type DiskVolume, type MovableWorktree } from "@/lib/worktreeDisk";
import { usePrefs } from "@/state/prefs";

/** Options → Projects: the disk on which Desk makes new worktrees. */
export function WorktreeDiskSection() {
  const tr = useTr();
  const toast = useToast();
  const qc = useQueryClient();
  const { lang } = usePrefs();
  const { data: view } = useQuery({ queryKey: DISK_KEY, queryFn: worktreeDisk.state, refetchInterval: 5000 });
  // A disk that is plugged in while this is open appears by itself.
  const { data: volumes } = useQuery({ queryKey: ["worktree-disk-volumes"], queryFn: worktreeDisk.volumes, refetchInterval: 4000 });
  const choose = useMutation({
    mutationFn: (id: string | null) => worktreeDisk.choose(id),
    onSuccess: (now) => {
      qc.setQueryData(DISK_KEY, now);
      toast(now.chosen ? tr("Nowe worktree będą na dysku „{disk}”.").replace("{disk}", now.chosen.name) : tr("Nowe worktree będą na tym komputerze."));
    },
    onError: (e) => toast(String(e)),
  });
  if (!view) return null;
  const { chosen, mac } = view;
  const windows = !isMac() && !isLinux();
  const space = (s: DiskSpace | DiskVolume) => tr("{free} wolne z {total}").replace("{free}", diskSize(s.free, lang)).replace("{total}", diskSize(s.total, lang));
  const listed = volumes ?? [];
  const missing = chosen && !listed.some((v) => v.id === chosen.id);
  const row = (id: string | null, name: string, about: string, problem?: string | null) => (
    <label key={id ?? "here"} className="check between" style={{ gap: 12, padding: "12px 0", opacity: problem ? 0.7 : 1 }}>
      <input type="radio" name="worktree-disk" checked={(chosen?.id ?? null) === id} disabled={!!problem || choose.isPending} onChange={() => choose.mutate(id)} />
      <span className="grow">
        <span className="ui-strong">{name}</span>
        <span className="opt-hint">{about}</span>
        {problem && <span className="opt-hint t-rose">{problem}</span>}
      </span>
    </label>
  );
  return (
    <section className="surface card stack" style={{ gap: 12 }} aria-label={tr("Dysk zewnętrzny na worktree")}>
      <div>
        <h2 className="section">{tr("Dysk zewnętrzny na worktree")}</h2>
        <span className="opt-hint">{tr("Nowe worktree i pliki z ich budowania będą na wybranym dysku, w folderze <projekt>-worktrees. Te, które już są, zostają tam, gdzie były. Gdy dysk jest odłączony, nowe zadania czekają na niego.")}</span>
      </div>
      <div className="list" role="radiogroup" aria-label={tr("Dysk zewnętrzny na worktree")}>
        {row(null, tr("Ten komputer"), space(mac))}
        {missing && row(chosen.id, chosen.name, chosen.present ? space(chosen.space) : tr("nie jest podłączony"))}
        {listed.map((v) => row(v.id, v.name, `${space(v)} · ${v.kind} · ${v.format}`, v.problem))}
      </div>
      {volumes && !listed.length && !missing && <span className="muted">{tr("Nie widać innego dysku. Podłącz go, a pojawi się na liście.")}</span>}
      {chosen?.encrypted === false && (
        <p className="t-amber" role="note" style={{ margin: 0 }}>
          {isMac()
            ? tr("Dysk nie jest zaszyfrowany, a leży na nim kod. Kto go zabierze, przeczyta wszystko. Zaszyfrujesz go w Finderze: prawy przycisk na dysku → Zaszyfruj.")
            : tr("Dysk nie jest zaszyfrowany, a leży na nim kod. Kto go zabierze, przeczyta wszystko.")}
        </p>
      )}
      {mac.low && <p className="t-amber" role="status" style={{ margin: 0 }}>{tr("Na tym komputerze zostało mało miejsca: {free}.").replace("{free}", diskSize(mac.free, lang))}</p>}
      {chosen?.space.low && (
        <p className="t-amber" role="status" style={{ margin: 0 }}>
          {tr("Na dysku „{disk}” zostało mało miejsca: {free}.").replace("{disk}", chosen.name).replace("{free}", diskSize(chosen.space.free, lang))}
        </p>
      )}
      {chosen && windows && <span className="muted">{tr("W Windows Desk nie wysuwa dysku, nie przenosi worktree i nie wstrzymuje terminali. Dysk wysuń w systemie, gdy sesje na nim skończą.")}</span>}
      {chosen?.present && !windows && (
        <>
          <Move toDisk />
          {chosen.space.low && !mac.low && <Move toDisk={false} />}
          <Eject name={chosen.name} />
        </>
      )}
    </section>
  );
}

/** Worktrees that nobody works in, each moved only after the owner says so. */
function Move({ toDisk }: { toDisk: boolean }) {
  const tr = useTr();
  const toast = useToast();
  const qc = useQueryClient();
  const { lang } = usePrefs();
  const [open, setOpen] = useState(false);
  const key = ["worktree-disk-movable", toDisk];
  const { data, error, isFetching } = useQuery({ queryKey: key, queryFn: () => worktreeDisk.movable(toDisk), enabled: open, staleTime: 0, retry: false });
  const move = useMutation({
    mutationFn: (w: MovableWorktree) => worktreeDisk.move(w.project, w.path, toDisk),
    onSuccess: (path) => toast(tr("Przeniesione do {path}.").replace("{path}", path)),
    onError: (e) => toast(String(e)),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: key });
      void qc.invalidateQueries({ queryKey: DISK_KEY });
      void qc.invalidateQueries({ queryKey: ["projects"] });
    },
  });
  return (
    <div className="stack" style={{ gap: 8 }}>
      <div>
        <button type="button" className="btn-ghost btn-sm" aria-expanded={open} onClick={() => setOpen(!open)}>
          {toDisk ? tr("Przenieś nieużywane worktree na dysk") : tr("Przenieś nieużywane worktree na ten komputer")}
        </button>
      </div>
      {open && error && <span className="t-rose">{String(error)}</span>}
      {open && !data && isFetching && <span className="muted" role="status">{tr("Liczę, ile zajmują…")}</span>}
      {open && data && !data.length && <span className="muted">{tr("Nie ma worktree do przeniesienia.")}</span>}
      {open && data?.map((w) => (
        <div key={w.path} className="between" style={{ gap: 12 }}>
          <span className="grow" style={{ minWidth: 0 }}>
            <span className="ui-strong">{w.branch || w.path.split(/[\\/]/).pop()}</span> <span className="mono muted">{diskSize(w.bytes, lang)}</span>
            <span className="opt-hint mono" style={{ overflowWrap: "anywhere" }}>{w.path}</span>
            {w.busy && <span className="opt-hint">{w.busy}</span>}
          </span>
          <button type="button" className="btn-ghost btn-sm" disabled={!!w.busy || move.isPending} onClick={() => move.mutate(w)}>
            {move.isPending && move.variables.path === w.path ? tr("Przenoszę…") : tr("Przenieś")}
          </button>
        </div>
      ))}
    </div>
  );
}

/** Says who uses the disk before anything stops. */
function Eject({ name }: { name: string }) {
  const tr = useTr();
  const toast = useToast();
  const qc = useQueryClient();
  const again = () => {
    void qc.invalidateQueries({ queryKey: DISK_KEY });
    void qc.invalidateQueries({ queryKey: ["worktree-disk-volumes"] });
  };
  const eject = useMutation({
    mutationFn: (stop: boolean) => worktreeDisk.eject(stop),
    onSuccess: () => { ask.reset(); toast(tr("Możesz odłączyć dysk „{disk}”.").replace("{disk}", name)); },
    onError: (e) => toast(String(e)),
    onSettled: again,
  });
  const ask = useMutation({
    mutationFn: worktreeDisk.users,
    onSuccess: (u) => { if (!u.sessions.length && !u.programs.length) eject.mutate(false); },
    onError: (e) => toast(String(e)),
  });
  const { sessions = [], programs = [] } = ask.data ?? {};
  if (!sessions.length && !programs.length) {
    return (
      <div>
        <button type="button" className="btn-ghost btn-sm" disabled={ask.isPending || eject.isPending} onClick={() => ask.mutate()}>
          {ask.isPending ? tr("Sprawdzam, co korzysta z dysku…") : tr("Wysuń bezpiecznie")}
        </button>
      </div>
    );
  }
  return (
    <div className="stack" role="group" aria-label={tr("Wysuń bezpiecznie")} style={{ gap: 8 }}>
      {!!sessions.length && <span>{tr("Z dysku korzystają teraz sesje: {list}. Desk wstrzyma je, a po podłączeniu dysku ruszą dalej w tych samych rozmowach.").replace("{list}", sessions.join(", "))}</span>}
      {!!programs.length && <span className="t-amber">{tr("Z dysku korzystają też programy: {list}. Zamknij je, bo inaczej system nie wysunie dysku.").replace("{list}", programs.join(", "))}</span>}
      <div className="row wrap" style={{ gap: 8 }}>
        {programs.length
          ? <button type="button" className="btn-primary btn-sm" disabled={ask.isPending} onClick={() => ask.mutate()}>{ask.isPending ? tr("Sprawdzam, co korzysta z dysku…") : tr("Sprawdź ponownie")}</button>
          : <button type="button" className="btn-primary btn-sm" disabled={eject.isPending} onClick={() => eject.mutate(true)}>{tr("Wstrzymaj sesje i wysuń")}</button>}
        <button type="button" className="btn-ghost btn-sm" disabled={eject.isPending} onClick={() => ask.reset()}>{tr("Zostaw")}</button>
      </div>
    </div>
  );
}
