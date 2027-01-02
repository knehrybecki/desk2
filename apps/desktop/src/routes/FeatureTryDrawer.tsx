import { useEffect, useRef, useState } from "react";
import { Kbd } from "@/components/ui/kbd";
import { Seg } from "@/components/ui/seg";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/components/ui/toast";
import { evaluateBrakeDemo, type FeatureEntry, type FeatureSandboxId } from "@/lib/featureCatalog";
import { usePrefs, useT } from "@/state/prefs";

interface Props {
  feature: FeatureEntry;
  sandboxId: FeatureSandboxId;
  onClose: () => void;
}

export function FeatureTryDrawer({ feature, sandboxId, onClose }: Props) {
  const t = useT();
  const { lang } = usePrefs();
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <>
      <div className="fc-scrim" onClick={onClose} aria-hidden="true" />
      <aside className="fc-drawer" aria-label={t("feat.drawerAria")}>
        <div className="fc-drawer-head">
          <div>
            <div className="fc-kicker">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
              </svg>
              {t("feat.drawerKicker")}
            </div>
            <h2 className="fc-drawer-title">{feature.title[lang]}</h2>
          </div>
          <button
            ref={closeRef}
            type="button"
            className="btn-quiet btn-sm"
            aria-label={t("feat.drawerClose")}
            onClick={onClose}
          >
            ✕
          </button>
        </div>
        <div className="fc-drawer-body">
          {sandboxId === "secret" && <SecretSandbox />}
          {sandboxId === "brake" && <BrakeSandbox />}
          {sandboxId === "plan" && <PlanSandbox />}
          {sandboxId === "dictation" && <DictationSandbox />}
          {sandboxId === "cleanup" && <CleanupSandbox />}
          {sandboxId === "conflict" && <ConflictSandbox />}
        </div>
        <div className="fc-drawer-foot">
          <span>{t("feat.drawerFooter")}</span>
          <button type="button" className="btn-ghost btn-sm" onClick={onClose}>
            {t("feat.drawerDone")}
          </button>
        </div>
      </aside>
    </>
  );
}

function SecretSandbox() {
  const t = useT();
  const toast = useToast();
  const [name, setName] = useState("DEMO_STRIPE_KEY");
  const [val, setVal] = useState("sk_test_demo_9f8a7b6c5d4e");
  const [savedName, setSavedName] = useState<string | null>(null);
  const [revoked, setRevoked] = useState(false);

  const save = () => {
    setSavedName(name.trim() || "DEMO_KEY");
    setRevoked(false);
  };

  return (
    <>
      <p className="fc-sb-note">{t("feat.sb.secret.intro")}</p>
      <div className="fc-sb-card">
        <div>
          <label className="fc-sb-label" htmlFor="fc-sb-sec-name">{t("feat.sb.secret.name")}</label>
          <input
            id="fc-sb-sec-name"
            className="fc-sb-input mono"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <div>
          <label className="fc-sb-label" htmlFor="fc-sb-sec-val">{t("feat.sb.secret.value")}</label>
          <input
            id="fc-sb-sec-val"
            className="fc-sb-input mono"
            type="password"
            value={val}
            onChange={(e) => setVal(e.target.value)}
          />
        </div>
        <button type="button" className="btn-primary btn-sm" onClick={save}>
          {t("feat.sb.secret.save")}
        </button>
      </div>

      {savedName && !revoked && (
        <div className="fc-sb-card">
          <div className="between" style={{ gap: 8 }}>
            <strong style={{ fontSize: 12 }}>{t("feat.sb.secret.chatHead")}</strong>
            <span className="fc-status" data-tone="enabled">{t("feat.sb.secret.valid24h")}</span>
          </div>
          <div className="fc-cmd">{t("feat.sb.secret.chatSample", { name: savedName })}</div>
          <p className="fc-sb-note">{t("feat.sb.secret.isolated")}</p>
          <div>
            <button
              type="button"
              className="btn-ghost btn-sm"
              onClick={() => {
                setRevoked(true);
                toast(t("feat.sb.secret.revoked"));
              }}
            >
              {t("feat.sb.secret.revoke")}
            </button>
          </div>
        </div>
      )}

      {savedName && revoked && (
        <div className="fc-sb-card">
          <span className="fc-status" data-tone="disabled">{t("feat.sb.secret.revoked")}</span>
          <p className="fc-sb-note">{t("feat.sb.secret.revokedNote", { name: savedName })}</p>
        </div>
      )}
    </>
  );
}

const BRAKE_SAMPLES = [
  "rm -rf ~/projekty/sklep",
  "git push --force origin main",
  "pnpm exec vitest run src/lib/nav.test.ts",
] as const;

function BrakeSandbox() {
  const t = useT();
  const { lang } = usePrefs();
  const toast = useToast();
  const [command, setCommand] = useState<string>(BRAKE_SAMPLES[1]);
  const [checkedCommand, setCheckedCommand] = useState<string>(BRAKE_SAMPLES[1]);
  const result = evaluateBrakeDemo(checkedCommand, lang);

  return (
    <>
      <p className="fc-sb-note">{t("feat.sb.brake.intro")}</p>
      <div className="fc-cats">
        {BRAKE_SAMPLES.map((sample) => (
          <button
            key={sample}
            type="button"
            className="fc-chip mono"
            aria-pressed={checkedCommand === sample}
            onClick={() => {
              setCommand(sample);
              setCheckedCommand(sample);
            }}
          >
            {sample}
          </button>
        ))}
      </div>
      <div className="fc-sb-card">
        <div>
          <label className="fc-sb-label" htmlFor="fc-sb-brake-cmd">{t("feat.sb.brake.label")}</label>
          <input
            id="fc-sb-brake-cmd"
            className="fc-sb-input mono"
            value={command}
            onChange={(e) => setCommand(e.target.value)}
          />
        </div>
        <button
          type="button"
          className="btn-primary btn-sm"
          onClick={() => setCheckedCommand(command)}
        >
          {t("feat.sb.brake.check")}
        </button>
      </div>

      {result.blocked ? (
        <div className="fc-latarnia" role="status">
          <div className="fc-latarnia-head">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d="M12 9v4m0 4h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" />
            </svg>
            <div>
              <strong style={{ fontSize: 13 }}>{t("feat.sb.brake.stopped")}</strong>
              <p className="fc-sb-note" style={{ marginTop: 2 }}>{result.reason}</p>
            </div>
          </div>
          <div className="fc-cmd">{checkedCommand}</div>
          <div className="row" style={{ gap: 8 }}>
            <button type="button" className="btn-ghost btn-sm" onClick={() => toast(t("feat.sb.brake.rejectedToast"))}>
              {t("feat.sb.brake.reject")}
            </button>
            <button type="button" className="btn-primary btn-sm" onClick={() => toast(t("feat.sb.brake.allowedToast"))}>
              {t("feat.sb.brake.allowOnce")}
            </button>
          </div>
        </div>
      ) : (
        <div className="fc-latarnia-ok" role="status">
          <strong style={{ fontSize: 13 }}>{t("feat.sb.brake.passed")}</strong>
          <p className="fc-sb-note">{result.reason}</p>
        </div>
      )}
    </>
  );
}

interface PlanNodeDemo {
  id: string;
  title: { pl: string; en: string };
  file: string;
  diff?: "add" | "mod";
}

const PLAN_NODES: Record<"v1" | "v2", PlanNodeDemo[]> = {
  v1: [
    { id: "n1", title: { pl: "1. Rejestr funkcji", en: "1. Feature registry" }, file: "lib/featureCatalog.ts" },
    { id: "n2", title: { pl: "2. Zakładka w Ustawieniach", en: "2. Settings tab" }, file: "routes/settings.tsx" },
    { id: "n3", title: { pl: "3. Podgląd próby", en: "3. Try-it preview" }, file: "routes/FeatureTryDrawer.tsx" },
  ],
  v2: [
    { id: "n1", title: { pl: "1. Rejestr funkcji", en: "1. Feature registry" }, file: "lib/featureCatalog.ts" },
    { id: "n2", title: { pl: "2. Zakładka w Ustawieniach + indeks", en: "2. Settings tab + search index" }, file: "lib/settingsIndex.ts", diff: "mod" },
    { id: "n3", title: { pl: "3. Bezpieczne piaskownice „Wypróbuj”", en: "3. Safe “Try it” sandboxes" }, file: "routes/FeatureTryDrawer.tsx", diff: "mod" },
    { id: "n4", title: { pl: "4. Test spójności katalogu", en: "4. Catalog contract test" }, file: "lib/featureCatalog.test.ts", diff: "add" },
  ],
};

function PlanSandbox() {
  const t = useT();
  const { lang } = usePrefs();
  const toast = useToast();
  const [ver, setVer] = useState<"v1" | "v2">("v2");
  const [activeId, setActiveId] = useState("n3");
  const [comments, setComments] = useState<Record<string, string>>({
    n2: lang === "pl" ? "Upewnij się, że działa szukanie bez polskich znaków." : "Make sure diacritic-free search works.",
  });
  const list = PLAN_NODES[ver];
  const current = list.find((n) => n.id === activeId) ?? list[0];
  const [draft, setDraft] = useState(comments[current.id] ?? "");

  const selectNode = (node: PlanNodeDemo) => {
    setActiveId(node.id);
    setDraft(comments[node.id] ?? "");
  };

  return (
    <>
      <div className="between" style={{ gap: 8, flexWrap: "wrap" }}>
        <p className="fc-sb-note">{t("feat.sb.plan.intro")}</p>
        <Seg
          label={t("feat.sb.plan.verAria")}
          value={ver}
          onChange={(v) => setVer(v as "v1" | "v2")}
          options={[
            { id: "v1", label: t("feat.sb.plan.v1") },
            { id: "v2", label: t("feat.sb.plan.v2") },
          ]}
        />
      </div>

      <div className="stack" style={{ gap: 8 }}>
        {list.map((node) => (
          <button
            key={node.id}
            type="button"
            className="fc-plan-node"
            data-active={current.id === node.id}
            onClick={() => selectNode(node)}
          >
            <div className="fc-plan-top">
              <span>{node.title[lang]}</span>
              {node.diff === "add" && <span className="fc-diff-add">{t("feat.sb.plan.diffAdd")}</span>}
              {node.diff === "mod" && <span className="fc-diff-mod">{t("feat.sb.plan.diffMod")}</span>}
            </div>
            <span className="mono muted" style={{ fontSize: 11 }}>{node.file}</span>
            {comments[node.id] && (
              <span className="fc-comment-pill">{t("feat.sb.plan.commentPrefix", { text: comments[node.id] })}</span>
            )}
          </button>
        ))}
      </div>

      <div className="fc-sb-card">
        <div>
          <label className="fc-sb-label" htmlFor="fc-sb-plan-c">
            {t("feat.sb.plan.commentLabel", { step: current.title[lang] })}
          </label>
          <input
            id="fc-sb-plan-c"
            className="fc-sb-input"
            placeholder={t("feat.sb.plan.commentPlaceholder")}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
        </div>
        <button
          type="button"
          className="btn-primary btn-sm"
          onClick={() => {
            const next = draft.trim();
            setComments((prev) => {
              const copy = { ...prev };
              if (next) copy[current.id] = next;
              else delete copy[current.id];
              return copy;
            });
            toast(t("feat.sb.plan.commentSaved"));
          }}
        >
          {t("feat.sb.plan.commentSave")}
        </button>
      </div>
    </>
  );
}

function DictationSandbox() {
  const t = useT();
  const [phase, setPhase] = useState<"idle" | "mic" | "listening" | "done">("idle");
  const [pressEnter, setPressEnter] = useState(false);
  const [keepClip, setKeepClip] = useState(true);
  const timers = useRef<number[]>([]);

  const clearTimers = () => {
    for (const id of timers.current) window.clearTimeout(id);
    timers.current = [];
  };

  useEffect(() => clearTimers, []);

  const runPreview = () => {
    clearTimers();
    setPhase("mic");
    timers.current.push(window.setTimeout(() => setPhase("listening"), 450));
    timers.current.push(window.setTimeout(() => setPhase("done"), 1850));
  };

  const statusLine =
    phase === "idle"
      ? t("feat.sb.dict.idle")
      : phase === "mic"
        ? t("feat.sb.dict.mic")
        : phase === "listening"
          ? t("feat.sb.dict.listening")
          : t("feat.sb.dict.done", {
              enter: pressEnter ? t("feat.sb.dict.doneEnter") : "",
              clip: keepClip ? t("feat.sb.dict.doneClip") : "",
            });

  return (
    <>
      <p className="fc-sb-note">{t("feat.sb.dict.intro")}</p>
      <div className="fc-dict-bar" data-listening={phase === "listening"}>
        <div className="fc-dict-top">
          <span className="row" style={{ gap: 8 }}>
            <span className="fc-dict-wave" aria-hidden="true">
              <i /><i /><i /><i /><i />
            </span>
            <strong>{statusLine}</strong>
          </span>
          <Kbd chord="Fn" />
        </div>
        <span className="fc-sb-note">
          {phase === "done" ? t("feat.sb.dict.sampleQuote") : t("feat.sb.dict.targetHint")}
        </span>
      </div>

      <div>
        <button type="button" className="btn-primary btn-sm" onClick={runPreview}>
          {t("feat.sb.dict.run")}
        </button>
      </div>

      <div className="fc-sb-card">
        <div className="between" style={{ gap: 8 }}>
          <span style={{ fontSize: 12 }}>{t("feat.sb.dict.enter")}</span>
          <Switch label={t("feat.sb.dict.enter")} checked={pressEnter} onChange={setPressEnter} />
        </div>
        <div className="between" style={{ gap: 8 }}>
          <span style={{ fontSize: 12 }}>{t("feat.sb.dict.clipboard")}</span>
          <Switch label={t("feat.sb.dict.clipboard")} checked={keepClip} onChange={setKeepClip} />
        </div>
      </div>
    </>
  );
}

interface CleanDemoItem {
  id: string;
  name: string;
  meta: { pl: string; en: string };
  locked?: boolean;
}

const CLEANUP_ITEMS: readonly CleanDemoItem[] = [
  { id: "c1", name: "wyglad/spis-funkcji", meta: { pl: "Bezczynna 3 h · czyste worktree", en: "Idle 3 h · clean worktree" } },
  { id: "c2", name: "fix/dictation-pause", meta: { pl: "Zakończony rój · bez zmian lokalnych", en: "Finished swarm · no local edits" } },
  { id: "c3", name: "feat/mobile-bg", meta: { pl: "Bezczynna 5 h · czyste worktree", en: "Idle 5 h · clean worktree" } },
  { id: "c4", name: "wip/auth-refactor", meta: { pl: "Zostaje — 2 niezapisane pliki", en: "Kept — 2 unsaved files" }, locked: true },
];

function CleanupSandbox() {
  const t = useT();
  const { lang } = usePrefs();
  const [checked, setChecked] = useState<Record<string, boolean>>({ c1: true, c2: true, c3: true });
  const [cleaned, setCleaned] = useState(false);
  const count = CLEANUP_ITEMS.filter((i) => !i.locked && checked[i.id]).length;

  return (
    <>
      <p className="fc-sb-note">{t("feat.sb.cleanup.intro")}</p>
      {cleaned ? (
        <div className="fc-latarnia-ok" role="status">
          <strong style={{ fontSize: 13 }}>{t("feat.sb.cleanup.done", { n: count })}</strong>
          <p className="fc-sb-note">{t("feat.sb.cleanup.doneNote")}</p>
          <div>
            <button type="button" className="btn-ghost btn-sm" onClick={() => setCleaned(false)}>
              {t("feat.sb.cleanup.undo")}
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="stack" style={{ gap: 8 }}>
            {CLEANUP_ITEMS.map((item) => (
              <div key={item.id} className="fc-clean-item" data-locked={Boolean(item.locked)}>
                <label>
                  <input
                    type="checkbox"
                    checked={Boolean(!item.locked && checked[item.id])}
                    disabled={Boolean(item.locked)}
                    onChange={(e) => setChecked((prev) => ({ ...prev, [item.id]: e.target.checked }))}
                  />
                  <span>
                    <strong className="mono" style={{ display: "block", fontSize: 12 }}>{item.name}</strong>
                    <span className="fc-sb-note" style={{ fontSize: 11 }}>{item.meta[lang]}</span>
                  </span>
                </label>
                {item.locked && (
                  <span className="fc-status" data-tone="needs-permission">{t("feat.sb.cleanup.protected")}</span>
                )}
              </div>
            ))}
          </div>
          <div>
            <button
              type="button"
              className="btn-primary btn-sm"
              disabled={count === 0}
              onClick={() => setCleaned(true)}
            >
              {t("feat.sb.cleanup.run", { n: count })}
            </button>
          </div>
        </>
      )}
    </>
  );
}

function ConflictSandbox() {
  const t = useT();
  const toast = useToast();

  return (
    <>
      <p className="fc-sb-note">{t("feat.sb.conflict.intro")}</p>
      <div className="fc-latarnia" role="status">
        <div className="fc-latarnia-head">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <path d="M12 9v4m0 4h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" />
          </svg>
          <div>
            <strong style={{ fontSize: 13 }}>{t("feat.sb.conflict.title")}</strong>
            <p className="fc-sb-note" style={{ marginTop: 2 }}>{t("feat.sb.conflict.body")}</p>
          </div>
        </div>
        <div className="fc-cmd">apps/desktop/src/routes/settings.tsx</div>
        <div className="row" style={{ gap: 8 }}>
          <button type="button" className="btn-ghost btn-sm" onClick={() => toast(t("feat.sb.conflict.toast"))}>
            {t("feat.sb.conflict.openOther")}
          </button>
          <button type="button" className="btn-primary btn-sm" onClick={() => toast(t("feat.sb.conflict.toast"))}>
            {t("feat.sb.conflict.useWorktree")}
          </button>
        </div>
      </div>
    </>
  );
}
