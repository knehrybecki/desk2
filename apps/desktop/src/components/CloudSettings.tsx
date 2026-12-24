import { useState } from "react";
import { createPortal } from "react-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { Project } from "@desk2/protocol";
import { Dialog } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/components/ui/toast";
import { useTr } from "@/dc/useTr";
import { CLOUD_KEY, CLOUD_SERVICES, MOST_IN_CLOUD, RESERVE, cloudApi, type CloudRules, type CloudService } from "@/lib/cloud";
import { fill } from "@/lib/work";
import { useDesk } from "@/state/deskContext";
import "./cloud.css";

/** Options → Płynna praca → Chmura: the rule for picking the cloud and the consent of every project. */
export function CloudSettings() {
  const tr = useTr();
  const toast = useToast();
  const qc = useQueryClient();
  const { projects: all } = useDesk();
  // A worktree works under the consent of its project.
  const projects = all.filter((p) => !p.worktreeOf);
  const paths = projects.map((p) => p.path);
  const { data } = useQuery({ queryKey: [...CLOUD_KEY, ...paths], queryFn: () => cloudApi.status(paths), retry: false });
  const [asked, setAsked] = useState<Project | null>(null);
  // Nothing about the cloud until a service really works on this computer.
  const ready = data?.available ?? [];
  if (!data || !ready.length) return null;

  const change = async (work: Promise<void>) => {
    try {
      await work;
    } catch (e) {
      toast(String(e));
    }
    await qc.invalidateQueries({ queryKey: CLOUD_KEY });
  };
  const rules = (next: Partial<CloudRules>) => void change(cloudApi.rules({ ...data, ...next }));
  const stepper = (name: string, value: string, less: Partial<CloudRules> | null, more: Partial<CloudRules> | null) => (
    <div className="opt-stepper" role="group" aria-label={tr(name)}>
      <button type="button" className="icon-btn" aria-label={`${tr(name)}: ${tr("mniej")}`} disabled={!less} onClick={() => less && rules(less)}>−</button>
      <input readOnly aria-label={tr(name)} value={value} />
      <button type="button" className="icon-btn" aria-label={`${tr(name)}: ${tr("więcej")}`} disabled={!more} onClick={() => more && rules(more)}>+</button>
    </div>
  );
  const row = (name: string, hint: string, control: React.ReactNode) => (
    <div className="between pp-line">
      <div className="grow"><span>{name}</span><span className="opt-hint">{tr(hint)}</span></div>
      {control}
    </div>
  );
  const { reserve, atOnce } = data;

  return (
    <>
      <section className="stack">
        <h2 className="section">{tr("Chmura")}</h2>
        <div className="surface opt-list pp-list">
          {row(tr("Wysyłaj, gdy Mac jest zajęty"), "Bez tego wszystko zostaje na Macu. Desk wybiera chmurę tylko dla zadań, które się do niej nadają. Miejsce zawsze zmienisz dla jednej sesji.",
            <Switch label={tr("Wysyłaj, gdy Mac jest zajęty")} checked={data.auto} onChange={(auto) => rules({ auto })} />)}
          {row(tr("Zostaw zapas limitu"), "Gdy po zadaniu zostałoby mniej, Desk nie wysyła go do chmury. Praca zostaje na Macu albo czeka w kolejce.",
            stepper("Zostaw zapas limitu", `${reserve}%`, reserve > RESERVE.least ? { reserve: reserve - RESERVE.step } : null, reserve < RESERVE.most ? { reserve: reserve + RESERVE.step } : null))}
          {row(tr("Zadania w chmurze naraz"), "Każde zużywa limit tego samego konta co praca na Macu.",
            stepper("Zadania w chmurze naraz", String(atOnce), atOnce > 1 ? { atOnce: atOnce - 1 } : null, atOnce < MOST_IN_CLOUD ? { atOnce: atOnce + 1 } : null))}
        </div>
        <p className="opt-hint">{tr("Chmura zastępuje pracę na Macu, nie dokłada jej. Jedno zadanie to jeden agent w jednym miejscu, a po błędzie Desk próbuje najwyżej raz.")}</p>
      </section>

      {projects.length > 0 && (
        <section className="stack">
          <h2 className="section">{tr("Zgoda na chmurę")}</h2>
          <div className="surface opt-list pp-list">
            {projects.map((p, i) => {
              const given = data.projects[i] ?? [];
              const on = given.length > 0;
              return (
                <div key={p.path} className="cl-project" title={p.path}>
                  {row(p.name, on ? "Desk może wysyłać zatwierdzony kod tego projektu do zaznaczonych usług." : "Kod nie wychodzi z tego Maca.",
                    <Switch label={fill(tr("Zgoda na chmurę: {name}"), { name: p.name })} checked={on} onChange={(yes) => (yes ? setAsked(p) : void change(cloudApi.consent(p.path, [])))} />)}
                  {on && <Services name={p.name} ready={ready} given={given} onChange={(next) => void change(cloudApi.consent(p.path, next))} />}
                </div>
              );
            })}
          </div>
          <p className="opt-hint">{tr("Nowe projekty, także firmowe, zaczynają bez zgody. Włączasz ją tylko Ty: Kierownik i agenci nie mogą.")}</p>
        </section>
      )}
      {asked && (
        <ConsentDialog
          name={asked.name}
          ready={ready}
          onClose={() => setAsked(null)}
          onAgree={(services) => {
            setAsked(null);
            void change(cloudApi.consent(asked.path, services));
          }}
        />
      )}
    </>
  );
}

/** The services that work here, and one with a consent that does not work now, to take it back. */
function Services({ name, ready, given, onChange }: { name: string; ready: CloudService[]; given: CloudService[]; onChange: (next: CloudService[]) => void }) {
  const tr = useTr();
  return (
    <div className="cl-services" role="group" aria-label={fill(tr("Zgoda na chmurę: {name}"), { name })}>
      {CLOUD_SERVICES.filter((s) => ready.includes(s.id) || given.includes(s.id)).map((s) => (
        <label key={s.id} title={s.company}>
          <input type="checkbox" checked={given.includes(s.id)} onChange={(e) => onChange(e.target.checked ? [...given, s.id] : given.filter((g) => g !== s.id))} />
          {tr(s.name)}
        </label>
      ))}
    </div>
  );
}

/** Says what leaves the computer. The owner picks the services here: nothing is chosen for them. */
function ConsentDialog({ name, ready, onClose, onAgree }: { name: string; ready: CloudService[]; onClose: () => void; onAgree: (services: CloudService[]) => void }) {
  const tr = useTr();
  const [services, setServices] = useState<CloudService[]>([]);
  const title = fill(tr("Wysyłać „{name}” do chmury?"), { name });
  const list = (head: string, items: string[]) => (
    <div>
      <span className="ui-strong">{tr(head)}</span>
      <ul className="muted">{items.map((item) => <li key={item}>{tr(item)}</li>)}</ul>
    </div>
  );
  return createPortal(
    <Dialog onClose={onClose} label={title} className="stack cl-consent">
      <div className="subheading">{title}</div>
      <Services name={name} ready={ready} given={services} onChange={setServices} />
      {list("Wychodzi z Maca", ["pliki z ostatniego commita gałęzi, na której pracuje agent", "treść zadania i odpowiedzi agenta"])}
      {list("Zostaje na Macu", ["niezatwierdzone zmiany i pliki ignorowane przez git", "pliki .env i pliki z kluczami, także zatwierdzone", "historia commitów i inne gałęzie", "pamięć i ustawienia Deska"])}
      {ready.includes("claude") && (
        <div>
          <span className="ui-strong">{tr("Dwa pytania Claude’a")}</span>
          <p className="muted cl-ask">{tr("Przed każdą wysyłką Claude pyta, czy ufasz folderowi z kopią kodu i czy wysłać ją do Anthropic. Tą zgodą pozwalasz Deskowi odpowiadać „tak” na te dwa pytania w tym projekcie. Przy każdym innym pytaniu Desk przerywa i pokazuje je Tobie.")}</p>
        </div>
      )}
      <p className="opt-hint">{tr("Usługa może przechować kod i rozmowę według własnych zasad. Cofnięcie zgody zatrzymuje następne wysyłki, ale nie kasuje tego, co już wysłano.")}</p>
      <div className="row cl-end">
        <button type="button" className="btn-ghost" onClick={onClose}>{tr("Anuluj")}</button>
        <button type="button" className="btn-primary" disabled={!services.length} onClick={() => onAgree(services)}>{tr("Zgadzam się")}</button>
      </div>
    </Dialog>,
    document.querySelector(".app2") ?? document.body,
  );
}
