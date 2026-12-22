import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { open } from "@tauri-apps/plugin-dialog";
import { api } from "@/lib/api";
import { useTr } from "@/dc/useTr";
import { remoteNative } from "./remoteNativeApi";

const KEYS_PAGE = "https://developer.apple.com/account/resources/authkeys/list";
export const useAppleKey = () => useQuery({ queryKey: ["apple-key"], queryFn: remoteNative.appleKey });

/** Notifications for the iPhone: one key file from Apple. With the shared server it is only an option. */
export function ApplePush({ phones, run }: { phones: number; run: (action: () => Promise<unknown>) => Promise<void> }) {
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
        {!ready && (
          <button type="button" className="btn-ghost btn-sm" onClick={() => void run(() => api.openExternal(KEYS_PAGE))}>
            {tr("Utwórz klucz na stronie Apple")}
          </button>
        )}
      </div>
    </div>
  );
}
