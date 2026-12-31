import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { open } from "@tauri-apps/plugin-dialog";
import { Badge, Button, Input, Label } from "@desk2/ui";
import { api } from "@/lib/api";
import { AskFirst } from "@/components/AskFirst";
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
    <div className="stack">
      <div className="between wrap">
        <span className="ui-strong">{key.data?.server ? tr("Własny klucz Apple") : "iPhone"}</span>
        {ready && <Badge>{tr("Klucz")} <span className="mono">{key.data?.keyId}</span></Badge>}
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
          onSubmit={(e) => {
            e.preventDefault();
            void add(unnamed, keyId);
          }}
        >
          <Label>
            {tr("Key ID (10 znaków, na stronie klucza w Apple)")}
            <Input className="mono" value={keyId} maxLength={10} autoFocus onChange={(e) => setKeyId(e.target.value)} />
          </Label>
          <div>
            <Button type="submit" variant="primary" size="sm" disabled={keyId.trim().length !== 10}>
              {tr("Zapisz klucz")}
            </Button>
          </div>
        </form>
      )}
      <div className="row wrap">
        <Button variant={ready || key.data?.server ? "ghost" : "primary"} size="sm" onClick={() => void pick()}>
          {tr(ready ? "Zmień klucz" : "Dodaj klucz Apple")}
        </Button>
        {ready && key.data?.server && !asking && (
          <Button variant="destructive" size="sm" onClick={() => setAsking(true)}>
            {tr("Usuń klucz")}
          </Button>
        )}
        {!ready && (
          <Button size="sm" onClick={() => void run(() => api.openExternal(KEYS_PAGE))}>
            {tr("Utwórz klucz na stronie Apple")}
          </Button>
        )}
      </div>
      {asking && ready && key.data?.server && (
        <AskFirst
          label={tr("Usuń klucz")}
          question={tr("Usunąć klucz Apple z Deska? Powiadomienia na iPhone’a pójdą dalej przez serwer Deska. Klucz na koncie Apple zostaje.")}
          yes={tr("Tak, usuń")}
          onYes={remove}
          onNo={() => setAsking(false)}
        />
      )}
    </div>
  );
}
