import { useState } from "react";
import { api } from "@/lib/api";
import { useTr } from "@/dc/useTr";
import { PHONE_APPS, qrFor } from "@/routes/remoteModel";

type Phone = keyof typeof PHONE_APPS;
const NAMES: Record<Phone, string> = { iphone: "iPhone", android: "Android" };
const HINTS: Record<Phone, string> = {
  iphone: "Zeskanuj aparatem iPhone’a i zainstaluj TestFlight. Desk pojawi się w nim po przyjęciu zaproszenia.",
  android: "Zeskanuj aparatem telefonu i pobierz najnowszy plik APK.",
};

/** Links to the phone apps, as codes: the app is needed on the phone, not on this computer. */
export function PhoneApps() {
  const tr = useTr();
  const [phone, setPhone] = useState<Phone | null>(null);
  const [error, setError] = useState("");
  const qr = phone && qrFor(PHONE_APPS[phone]);
  return (
    <div className="stack" style={{ gap: 10 }}>
      <div className="row wrap" style={{ gap: 6 }}>
        <span className="muted caption">{tr("Nie masz aplikacji?")}</span>
        {(Object.keys(NAMES) as Phone[]).map((id) => (
          <button
            key={id}
            type="button"
            className="btn-ghost btn-sm"
            aria-expanded={phone === id}
            aria-label={`${tr("Pobierz aplikację")}: ${NAMES[id]}`}
            onClick={() => { setError(""); setPhone(phone === id ? null : id); }}
          >
            {NAMES[id]}
          </button>
        ))}
      </div>
      {phone && qr && (
        <div className="row wrap" style={{ gap: 12 }}>
          <svg
            viewBox={qr.view}
            width="110"
            height="110"
            shapeRendering="crispEdges"
            role="img"
            aria-label={`${tr("Kod QR do pobrania aplikacji")}: ${NAMES[phone]}`}
            style={{ borderRadius: 8, flex: "0 0 auto" }}
          >
            <rect width="100%" height="100%" fill="white" />
            <path d={qr.path} fill="black" />
          </svg>
          <div className="stack" style={{ gap: 8, flex: "1 1 140px" }}>
            <p className="muted caption">{tr(HINTS[phone])}</p>
            <div>
              <button
                type="button"
                className="btn-ghost btn-sm"
                onClick={() => void api.openExternal(PHONE_APPS[phone]).catch((e) => setError(String(e)))}
              >
                {tr("Otwórz stronę")}
              </button>
            </div>
            {error && <p role="alert" className="caption t-rose">{error}</p>}
          </div>
        </div>
      )}
    </div>
  );
}
