import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { open } from "@tauri-apps/plugin-dialog";
import { api } from "@/lib/api";
import { useTr } from "@/dc/useTr";
import { remoteNative } from "./remoteNativeApi";

const KEYS_PAGE = "https://developer.apple.com/account/resources/authkeys/list";
export const useAppleKey = () => useQuery({ queryKey: ["apple-key"], queryFn: remoteNative.appleKey });

interface Props { phones: number; run: (action: () => Promise<unknown>) => Promise<void> }

/** The iPhone among the phones. With the shared server there is nothing to set, so an own key is not even mentioned here. */
export function AppleMain(props: Props) {
  const tr = useTr();
  const key = useAppleKey().data;
  if (!key?.server) return <ApplePush {...props} />;
  return (
    <p className="caption muted">
      <span className="ui-strong">iPhone</span> ·{" "}
      {tr(
        key.configured
          ? "Powiadomienia idą prosto przez Apple, także poza domem."
          : "Dostaje powiadomienia przez serwer Deska i Apple, także poza domem. Nic nie ustawiasz.",
      )}
    </p>
  );
}

/** The own key under "Advanced", also when it is already added. Without a shared server it stands in the main part. */
export function AppleAdvanced(props: Props) {
  if (!useAppleKey().data?.server) return null;
  return (
    <>
      <ApplePush {...props} />
      <hr className="hr" />
    </>
  );
}

/** Notifications for the iPhone: one key file from Apple. With the shared server it is only an option. */
function ApplePush({ phones, run }: Props) {
  const tr = useTr();
  const qc = useQueryClient();
  const key = useAppleKey();
  // The file was renamed, so its name no longer has the id.
  const [unnamed, setUnnamed] = useState("");
  const [keyId, setKeyId] = useState("");
  const ready = !!key.data?.configured;

  const add = (path: string, id?: string) =>
    run(async () => {
      try {
        await remoteNative.addAppleKey(path, id);
      } catch (e) {
        if (String(e) !== "KEY_ID") throw e;
        setUnnamed(path);
        return;
      }
      setUnnamed("");
      setKeyId("");
      await qc.invalidateQueries({ queryKey: ["apple-key"] });
    });
  // Asked on the page: in Tauri `window.confirm` gives a promise, so a check of it always passes.
  const [asking, setAsking] = useState(false);
  const remove = () => {
    setAsking(false);
    void run(async () => {
      await remoteNative.removeAppleKey();
      await qc.invalidateQueries({ queryKey: ["apple-key"] });
    });
  };
  const pick = async () => {
    const path = await open({ multiple: false, filters: [{ name: "Apple .p8", extensions: ["p8"] }] });
    if (typeof path === "string") await add(path);
  };

  return (
    <div className="stack" style={{ gap: 8 }}>
      <div className="between wrap">
        <span className="ui-strong">{key.data?.server ? tr("Własny klucz Apple") : "iPhone"}</span>
        {ready && <span className="mono-caption muted">{tr("Klucz")} {key.data?.keyId}</span>}
      </div>
      <p className="caption muted">
        {tr(
          !ready && key.data?.server
            ? "Z własnym kluczem Desk wysyła prosto przez Apple, bez serwera Deska. Klucz musi być z zespołu, który podpisał aplikację."
            : !ready
            ? "Dodaj raz klucz Apple (plik .p8). Potem Desk wysyła powiadomienia prosto przez Apple, także poza domem."
            : phones
              ? "Powiadomienia idą prosto przez Apple, także poza domem."
              : "Klucz jest dodany. Otwórz Desk na iPhonie i zezwól na powiadomienia, a telefon zgłosi się sam.",
        )}
      </p>
      {unnamed && (
        <form
          className="stack"
          style={{ gap: 8 }}
          onSubmit={(e) => {
            e.preventDefault();
            void add(unnamed, keyId);
          }}
        >
          <label className="lbl">
            {tr("Key ID (10 znaków, na stronie klucza w Apple)")}
            <input className="field mono" value={keyId} maxLength={10} autoFocus onChange={(e) => setKeyId(e.target.value)} />
          </label>
          <div>
            <button type="submit" className="btn-primary btn-sm" disabled={keyId.trim().length !== 10}>
              {tr("Zapisz klucz")}
            </button>
          </div>
        </form>
      )}
      <div className="row wrap" style={{ gap: 8 }}>
        <button type="button" className={ready || key.data?.server ? "btn-ghost btn-sm" : "btn-primary btn-sm"} onClick={() => void pick()}>
          {tr(ready ? "Zmień klucz" : "Dodaj klucz Apple")}
        </button>
        {ready && key.data?.server && !asking && (
          <button type="button" className="btn-ghost btn-sm" onClick={() => setAsking(true)}>
            {tr("Usuń klucz")}
          </button>
        )}
        {!ready && (
          <button type="button" className="btn-ghost btn-sm" onClick={() => void run(() => api.openExternal(KEYS_PAGE))}>
            {tr("Utwórz klucz na stronie Apple")}
          </button>
        )}
      </div>
      {asking && ready && key.data?.server && (
        <div role="alertdialog" aria-label={tr("Usuń klucz")} className="stack" style={{ gap: 8 }}>
          <p className="caption">
            {tr("Usunąć klucz Apple z Deska? Powiadomienia na iPhone’a pójdą dalej przez serwer Deska. Klucz na koncie Apple zostaje.")}
          </p>
          <div className="row wrap" style={{ gap: 8 }}>
            <button type="button" className="btn-primary btn-sm" onClick={remove}>
              {tr("Tak, usuń")}
            </button>
            <button type="button" className="btn-ghost btn-sm" autoFocus onClick={() => setAsking(false)}>
              {tr("Anuluj")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
