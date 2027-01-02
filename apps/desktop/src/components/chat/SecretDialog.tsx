import { useState } from "react";
import { Eye, EyeOff, KeyRound, LockKeyhole, LockOpen, ShieldCheck, TriangleAlert, X } from "lucide-react";
import { Button, Dialog, DialogFoot, DialogHead, Input } from "@desk2/ui";
import {
  formatSecretRemaining,
  type ChatSecretMeta,
  type ChatSecretState,
  type DetectedSecret,
} from "@desk2/protocol";

export interface SecretDialogProps {
  open: boolean;
  initialName?: string;
  initialValue?: string;
  busy?: boolean;
  saveError?: string;
  tr?: (text: string) => string;
  onClose: () => void;
  onSubmit: (label: string, value: string) => void | Promise<void>;
}

const idTr = (s: string) => s;

export function SecretDialog({
  open,
  initialName = "",
  initialValue = "",
  busy = false,
  saveError = "",
  tr = idTr,
  onClose,
  onSubmit,
}: SecretDialogProps) {
  const [name, setName] = useState(initialName);
  const [value, setValue] = useState(initialValue);
  const [showValue, setShowValue] = useState(false);
  const [nameErr, setNameErr] = useState("");
  const [valueErr, setValueErr] = useState("");

  if (!open) return null;

  const submit = () => {
    const cleanName = name.trim();
    const cleanVal = value.trim();
    setNameErr(cleanName ? "" : tr("Podaj nazwę sekretu (np. STRIPE_TEST_KEY)."));
    setValueErr(cleanVal ? "" : tr("Wklej wartość sekretu."));
    if (!cleanName || !cleanVal) return;
    void onSubmit(cleanName, cleanVal);
  };

  return (
    <Dialog open={open} onClose={onClose} small>
      <DialogHead
        title={tr("Dodaj sekret dla agenta")}
        icon={<LockKeyhole size={18} strokeWidth={1.8} aria-hidden="true" />}
        onClose={onClose}
      />
      <div className="stack" style={{ gap: "var(--space-3)", padding: "var(--space-4) var(--space-5)" }}>
        {saveError ? (
          <div className="secret-alert" role="alert">
            <TriangleAlert size={15} strokeWidth={1.8} aria-hidden="true" />
            <div>
              <strong>{tr("Nie udało się zapisać pliku sekretu.")}</strong>
              <div>{saveError}</div>
            </div>
          </div>
        ) : null}
        <label className="stack" style={{ gap: "var(--space-1)" }}>
          <span className="muted" style={{ fontSize: "var(--text-ui)" }}>
            {tr("Nazwa (widoczna w czacie)")}
          </span>
          <Input
            className="mono"
            value={name}
            placeholder={tr("np. STRIPE_TEST_KEY")}
            aria-invalid={nameErr ? "true" : "false"}
            onChange={(e) => {
              setName(e.target.value);
              if (nameErr) setNameErr("");
            }}
          />
          {nameErr ? (
            <span className="field-err" role="alert">
              {nameErr}
            </span>
          ) : null}
        </label>
        <label className="stack" style={{ gap: "var(--space-1)" }}>
          <span className="muted" style={{ fontSize: "var(--text-ui)" }}>
            {tr("Wartość (zasłonięta, nigdy nie trafia do czatu)")}
          </span>
          <div className="secret-field-wrap">
            <Input
              className="mono"
              type={showValue ? "text" : "password"}
              value={value}
              placeholder={tr("Wklej hasło lub klucz API")}
              aria-invalid={valueErr ? "true" : "false"}
              onChange={(e) => {
                setValue(e.target.value);
                if (valueErr) setValueErr("");
              }}
            />
            <button
              type="button"
              className="secret-eye-btn"
              aria-label={showValue ? tr("Ukryj wartość") : tr("Pokaż wartość")}
              onClick={() => setShowValue((v) => !v)}
            >
              {showValue ? <EyeOff size={15} aria-hidden="true" /> : <Eye size={15} aria-hidden="true" />}
            </button>
          </div>
          {valueErr ? (
            <span className="field-err" role="alert">
              {valueErr}
            </span>
          ) : null}
        </label>
        <div className="secret-info-box">
          <ShieldCheck size={15} strokeWidth={1.8} aria-hidden="true" />
          <span>
            {tr(
              "Wartość zostanie zapisana w prywatnym pliku poza folderem projektu (0600 / ACL właściciela). Nie trafi do historii rozmowy ani chmury modelu. Plik zniknie sam po 24 godzinach albo po usunięciu znaczka.",
            )}
          </span>
        </div>
      </div>
      <DialogFoot>
        <Button variant="quiet" onClick={onClose} disabled={busy}>
          {tr("Anuluj")}
        </Button>
        <Button variant="primary" onClick={submit} disabled={busy} data-busy={busy ? "true" : undefined}>
          {tr("Dodaj sekret")}
        </Button>
      </DialogFoot>
    </Dialog>
  );
}

export function SecretPill({
  secret,
  mode,
  state = "active",
  tr = idTr,
  onRemove,
}: {
  secret: Pick<ChatSecretMeta, "id" | "label" | "expiresAtMs" | "revoked">;
  mode: "draft" | "sent";
  state?: ChatSecretState;
  tr?: (text: string) => string;
  onRemove?: (id: string) => void;
}) {
  const effective: ChatSecretState = secret.revoked ? "revoked" : state;
  const inactive = effective !== "active";
  const statusLabel =
    mode === "draft"
      ? tr("tylko lokalnie · 24h")
      : effective === "revoked"
        ? tr("Usunięto")
        : effective === "expired"
          ? tr("Wygasł (24h)")
          : effective === "missing"
            ? tr("Niedostępny na tym komputerze")
            : `${tr("wygasa za")} ${formatSecretRemaining(secret.expiresAtMs)}`;

  return (
    <span className={`secret-pill${inactive ? ` is-${effective}` : ""}`}>
      {inactive ? (
        <LockOpen size={14} strokeWidth={1.8} aria-hidden="true" />
      ) : (
        <LockKeyhole size={14} strokeWidth={1.8} aria-hidden="true" />
      )}
      <span className="secret-pill-name mono">{secret.label}</span>
      <span className="secret-pill-meta">· {statusLabel}</span>
      {mode === "draft" && onRemove ? (
        <button
          type="button"
          className="secret-pill-act"
          aria-label={`${tr("Usuń")} ${secret.label}`}
          title={tr("Usuń sekret i plik z dysku")}
          onClick={() => onRemove(secret.id)}
        >
          <X size={13} aria-hidden="true" />
        </button>
      ) : null}
      {mode === "sent" && !inactive && onRemove ? (
        <button
          type="button"
          className="secret-pill-act"
          title={tr("Usuń plik sekretu natychmiast")}
          onClick={() => onRemove(secret.id)}
        >
          {tr("Usuń teraz")}
        </button>
      ) : null}
    </span>
  );
}

export function SecretDetectBar({
  detected,
  tr = idTr,
  onSavePrivately,
  onDismiss,
}: {
  detected: DetectedSecret | null;
  tr?: (text: string) => string;
  onSavePrivately: (detected: DetectedSecret) => void;
  onDismiss: () => void;
}) {
  if (!detected) return null;
  return (
    <div className="secret-detect-bar" role="status">
      <div className="secret-detect-left">
        <KeyRound size={15} strokeWidth={1.8} aria-hidden="true" />
        <div className="stack" style={{ gap: "var(--space-0.5)" }}>
          <strong>{tr("Wykryto klucz — zapisać prywatnie?")}</strong>
          <span className="muted" style={{ fontSize: "var(--text-caption)" }}>
            {tr("Wklejona wartość wygląda na klucz")} (<span className="mono">{detected.suggestedName}</span>).
          </span>
        </div>
      </div>
      <div className="row" style={{ gap: "var(--space-2)" }}>
        <Button variant="primary" onClick={() => onSavePrivately(detected)}>
          {tr("Zapisz prywatnie")}
        </Button>
        <Button variant="quiet" onClick={onDismiss}>
          {tr("Zostaw w tekście")}
        </Button>
      </div>
    </div>
  );
}
