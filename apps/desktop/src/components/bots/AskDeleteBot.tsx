import { useRef, useState } from "react";
import { AskFirst } from "@/components/AskFirst";
import { useTr } from "@/dc/useTr";

/** Asked every time before a bot goes, also with full access. Stays open with the reason when the bot could not be removed. */
export function AskDeleteBot({ name, onDelete, onClose }: { name: string; /** Rejects when the bot stays. */ onDelete: () => Promise<void>; onClose: () => void }) {
  const tr = useTr();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  /** The second click of a double click comes before the button is off. */
  const running = useRef(false);

  const remove = async () => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError("");
    try {
      await onDelete();
      onClose();
    } catch (e) {
      setError(tr(String(e)));
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  return (
    <div className="bots-ask">
      <AskFirst
        label={tr("Usuń bota")}
        question={<>
          <strong>{tr("Na pewno usunąć bota {name}?").replace("{name}", () => name)}</strong>{" "}
          {tr("Z Deska znikną jego rozmowa, pamięć, rutyny i historia uruchomień, a tego nie da się cofnąć.")}
        </>}
        yes={tr("Tak, usuń")}
        busy={busy}
        onYes={() => void remove()}
        // Too late for a no: the bot is going already.
        onNo={() => { if (!running.current) onClose(); }}
      >
        {error && <p className="caption t-rose" role="alert" style={{ margin: 0 }}>{error}</p>}
      </AskFirst>
    </div>
  );
}
