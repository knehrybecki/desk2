import { useState, type FormEvent } from "react";
import { Globe, Search } from "lucide-react";
import { useBrowserProfiles } from "@/lib/browserProfile";
import { useT } from "@/state/prefs";
import { ProfileStart } from "./BrowserProfiles";
import "@/styles/browser.css";

export const QUICK_BOOKMARKS: { label: string; url: string }[] = [
  { label: "Google", url: "https://www.google.com/" },
  { label: "GitHub", url: "https://github.com/" },
  { label: "X", url: "https://x.com/" },
  { label: "YouTube", url: "https://www.youtube.com/" },
  { label: "ChatGPT", url: "https://chatgpt.com/" },
  { label: "localhost:3000", url: "http://localhost:3000" },
  { label: "localhost:5173", url: "http://localhost:5173" },
  { label: "localhost:1420", url: "http://localhost:1420" },
];

/** What a browser without tabs shows: on the Przeglądarka screen, beside a session and beside a bot. */
export function BrowserStart({ onOpen, session }: { onOpen: (addressOrQuery: string) => void; session: string }) {
  const t = useT();
  const { data, error } = useBrowserProfiles(session);
  const profiles = !!data?.profiles.length;
  /** No browser with profiles on this computer. Until that is known neither shows, so nothing jumps. */
  const plain = !profiles && !!(data || error);
  const [query, setQuery] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const target = query.trim();
    if (!target) return;
    setQuery("");
    onOpen(target);
  };
  return (
    <div className="br-start">
      <div className="br-start-card">
        <div className="br-start-icon">
          <Globe size={26} />
        </div>
        <h2>{t("link.startTitle")}</h2>
        {plain && <p className="muted">{t("link.startHint")}</p>}
        <form className="br-start-search" onSubmit={submit}>
          <Search size={15} />
          <input type="text" value={query} onChange={(e) => setQuery(e.target.value)} aria-label={t("link.startSearch")} placeholder={t("link.startSearch")} />
          <button type="submit" className="btn-primary btn-sm">{t("link.startOpen")}</button>
        </form>
        {profiles && <ProfileStart session={session} />}
        {plain && (
          <div className="br-start-grid">
            {QUICK_BOOKMARKS.map((bm) => (
              <button key={bm.url} type="button" className="br-start-tile" onClick={() => onOpen(bm.url)}>
                <Globe size={14} />
                <span>{bm.label}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
