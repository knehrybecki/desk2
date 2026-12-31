import { useState } from "react";
import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFoot, DialogHead } from "@/components/ui/dialog";
import type { AddMcpInput } from "@/lib/skillsDataApi";
import { useT } from "@/state/prefs";
import { nameOf } from "./skillsParts";

const PLAIN = { autoCorrect: "off", autoCapitalize: "none", autoComplete: "off", spellCheck: false } as const;

export function AddDialog({ taken, agents, onAdd, onClose }: { taken: string[]; agents: string[]; onAdd: (input: AddMcpInput) => Promise<void>; onClose: () => void }) {
  const t = useT();
  const [form, setForm] = useState({ name: "", command: "", agent: "claude", keys: [""] });
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<typeof form>) => { setForm({ ...form, ...patch }); setError(""); };
  const add = async () => {
    const name = form.name.trim(), command = form.command.trim(), envNames = form.keys.map((k) => k.trim()).filter(Boolean);
    if (!name || !command) return setError(t("sks.addNeeds"));
    if (taken.some((x) => x.toLowerCase() === name.toLowerCase())) return setError(t("sks.addSame"));
    if (new Set(envNames).size !== envNames.length) return setError(t("sks.addSameKeys"));
    setSaving(true);
    try { await onAdd({ name, command, envNames, agent: form.agent }); }
    catch (e) { setError(String(e)); setSaving(false); }
  };
  return (
    <Dialog modal className="sk-dialog is-small" label={t("sks.add")} onClose={onClose}>
      <DialogHead title={t("sks.add")} />
      <div className="sk-body">
        <label className="lbl">{t("sks.addName")}<input className="field" autoFocus {...PLAIN} placeholder="crm" value={form.name} onChange={(e) => set({ name: e.target.value })} /></label>
        <label className="lbl">{t("sks.addCommand")}<input className="field mono" {...PLAIN} placeholder="https://crm.example.com/mcp" value={form.command} onChange={(e) => set({ command: e.target.value })} /></label>
        <label className="lbl">{t("sks.addAgent")}<select className="field" value={form.agent} onChange={(e) => set({ agent: e.target.value })}>{["claude", ...agents].map((a) => <option key={a} value={a}>{nameOf(a)}</option>)}</select></label>
        <section>
          <div className="between"><h3>{t("sks.addKeys")}</h3><button type="button" className="btn-ghost btn-sm" onClick={() => set({ keys: [...form.keys, ""] })}><Plus size={12} aria-hidden />{t("sks.addKey")}</button></div>
          {form.keys.map((key, i) => (
            <div className="row" key={i}>
              <input className="field mono" {...PLAIN} aria-label={t("sks.addKeyName", { n: i + 1 })} placeholder="API_KEY" value={key} onChange={(e) => set({ keys: form.keys.map((k, j) => (j === i ? e.target.value : k)) })} />
              <button type="button" className="icon-btn" aria-label={t("sks.addKeyRemove", { n: i + 1 })} title={t("sks.addKeyRemove", { n: i + 1 })} onClick={() => set({ keys: form.keys.filter((_, j) => j !== i) })}><X size={14} aria-hidden /></button>
            </div>
          ))}
          <p>{t("sks.addKeysHint")}</p>
        </section>
        {error && <div className="field-err" role="alert">{error}</div>}
      </div>
      <DialogFoot><Button variant="quiet" onClick={onClose}>{t("sks.cancel")}</Button><Button variant="primary" busy={saving} onClick={() => void add()}>{t("sks.add")}</Button></DialogFoot>
    </Dialog>
  );
}
