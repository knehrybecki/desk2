import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { AgentAvatar, Badge, Button } from "@desk2/ui";
import { CircleAlert } from "lucide-react";
import { NAV } from "@/components/Rail";
import { IconPhone } from "@/components/icons";
import type { MessageKey } from "@/i18n";
import { api } from "@/lib/api";
import { parseChangelog, saveSeenRelease } from "@/lib/changelog";
import { SCREEN_ROUTE } from "@/lib/nav";
import { OPTION_GROUPS } from "@/lib/optionTabs";
import { isBrowserPreview } from "@/lib/runtime";
import { DESCRIBED, loadNotes, mixTops, newsDate, newsTarget, shownVersion, unseenVersions, type Dated, type NewsItem, type VersionNotes } from "@/lib/whatsNew";
import { useDesk } from "@/state/deskContext";
import { usePrefs, useT } from "@/state/prefs";
import "./whatsNew.css";

/** „Nowe dla Ciebie”, one version, or its technical list with the view to go back to. */
type View = { kind: "new" } | { kind: "version"; version: string } | { kind: "technical"; version: string; back: View };

const MOST = 5;
/** The version read before this start of Desk: „Pokaż” and back must not empty the list. */
let readBefore: string | null = null;

const OPTION_ICONS = new Map<string, string>(OPTION_GROUPS.flatMap((g) => g.items));

function NewsIcon({ item }: { item: NewsItem }) {
  const id = item.icon ?? item.show?.split("/").at(-1);
  const Screen = id && Object.hasOwn(NAV, id) ? NAV[id as keyof typeof NAV].icon : undefined;
  if (Screen) return <Screen />;
  const path = OPTION_ICONS.get(id === "shield" ? "privacy" : id ?? "");
  return path
    ? <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={path} /></svg>
    : <IconPhone />;
}

/** `code` of the changelog, the only Markdown its entries use a lot. */
const withCode = (text: string) => text.split(/`([^`]+)`/).map((part, i) => (i % 2 ? <code key={i}>{part}</code> : part));

export function WhatsNewView() {
  const t = useT();
  const { lang } = usePrefs();
  const navigate = useNavigate();
  const { layout, version, updateLayout } = useDesk();
  const preview = isBrowserPreview();
  const ready = Boolean(layout && version);
  if (ready && readBefore === null) readBefore = layout?.lastSeenVersion ?? "";

  const current = shownVersion(version, preview);
  const unseen = ready ? unseenVersions(current, readBefore ?? "") : [];
  const latest = DESCRIBED.find((v) => unseenVersions(current, "").includes(v));

  const [view, setView] = useState<View>({ kind: "new" });
  const [saveError, setSaveError] = useState("");
  const panel = useRef<HTMLDivElement>(null);
  const moved = useRef(false);

  // Opening the screen is reading it: the dot in the rail goes out.
  useEffect(() => {
    if (ready) saveSeenRelease(current, layout?.lastSeenVersion ?? "", (v) => updateLayout({ lastSeenVersion: v })).catch((e) => setSaveError(String(e)));
    // Once: a write that failed is shown, not repeated.
  }, [ready]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!moved.current) return;
    panel.current?.scrollTo?.({ top: 0 });
    panel.current?.querySelector("h1")?.focus({ preventScroll: true });
  }, [view]);
  const open = (next: View) => { moved.current = true; setView(next); };

  const changelog = useQuery({ queryKey: ["changelog-text"], queryFn: () => api.changelogText(), staleTime: Infinity });
  const releases = useMemo(() => parseChangelog(changelog.data ?? ""), [changelog.data]);

  const wanted = view.kind === "new" ? unseen : view.kind === "version" && DESCRIBED.includes(view.version) ? [view.version] : [];
  const notes = useQuery({
    queryKey: ["whats-new", ...wanted],
    queryFn: () => Promise.all(wanted.map(async (v): Promise<Dated<VersionNotes>> => ({ version: v, item: await loadNotes(v) }))),
    enabled: wanted.length > 0,
    staleTime: Infinity,
  });

  const items = (list: Dated<NewsItem>[], tagged: boolean, card = false) => (
    <ul className={card ? "wn-list surface opt-list" : "wn-list"}>
      {list.map(({ version: from, item }) => {
        const { title, text, limit } = item[lang];
        const target = newsTarget(item.show);
        return (
          <li key={`${from}:${title}`} className="wn-item">
            <span className="wn-icon"><NewsIcon item={item} /></span>
            <div className="wn-text">
              <h3>{title}{tagged && <Badge className="wn-version">{from}</Badge>}</h3>
              <p>{text}</p>
              {limit && <p className="wn-limit">{limit}</p>}
            </div>
            {target && (
              <Button
                size="sm" aria-label={t("news.showOf", { title })}
                onClick={() => void navigate({ to: SCREEN_ROUTE[target.screen], ...(target.tab && { search: { tab: target.tab } as never }) })}
              >{t("common.show")}</Button>
            )}
          </li>
        );
      })}
    </ul>
  );
  const fold = (name: MessageKey, count: number, body: ReactNode) => count > 0 && (
    <details className="wn-fold">
      <summary>
        <svg className="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
        <span className="wn-name">{t(name)}</span>
        <Badge className="wn-count">{count}</Badge>
      </summary>
      {body}
    </details>
  );
  const described = (all: Dated<VersionNotes>[], merged: boolean) => {
    const tops = mixTops(all);
    const tagged = merged && all.length > 1;
    const group = (key: "faster" | "phone") => all.flatMap(({ version: v, item }) => (item[key] ?? []).map((x) => ({ version: v, item: x })));
    const [rest, faster, phone] = [merged ? tops.slice(MOST) : [], group("faster"), group("phone")];
    const fixes = all.flatMap(({ item }) => item.fixes ?? []);
    return <>
      {tops.length > 0 && items(merged ? tops.slice(0, MOST) : tops, tagged, true)}
      {rest.length + faster.length + phone.length + fixes.length > 0 && (
        <div className="wn-groups surface opt-list">
          {fold("news.rest", rest.length, items(rest, tagged))}
          {fold("news.faster", faster.length, items(faster, tagged))}
          {fold("news.phone", phone.length, items(phone, tagged))}
          {fold("news.fixes", fixes.length, <ul className="wn-points">{fixes.map((f) => <li key={f[lang]}>{f[lang]}</li>)}</ul>)}
        </div>
      )}
    </>;
  };
  const head = (title: string, sub: string) => <header className="wn-head"><h1 className="title" tabIndex={-1}>{title}</h1><p>{sub}</p></header>;
  const loading = <p className="muted" role="status">{t("news.loading")}</p>;
  const trouble = (text: string) => <p className="wn-error" role="alert"><CircleAlert size={16} aria-hidden="true" /><span>{text}</span></p>;
  const failed = (error: unknown) => trouble(t("news.error", { error: String(error) }));
  const openFeatures = () => void navigate({ to: SCREEN_ROUTE.opcje, search: { tab: "features", filter: "new" } as never });
  const technical = (v: string) => (
    <div className="wn-actions">
      <Button size="sm" onClick={() => open({ kind: "technical", version: v, back: view })}>{t("news.technical")}</Button>
      <Button size="sm" variant="quiet" onClick={openFeatures}>{t("news.allFeatures")}</Button>
    </div>
  );
  const body = (merged: boolean) => (notes.error ? failed(notes.error) : notes.data ? described(notes.data, merged) : loading);

  const content = () => {
    if (view.kind === "technical") {
      const sections = releases.find((r) => r.version === view.version)?.sections ?? [];
      return <>
        <Button size="sm" className="wn-back" onClick={() => open(view.back)}>{t("news.back")}</Button>
        {head(`Desk ${view.version}`, t("news.technicalFrom"))}
        {changelog.error ? failed(changelog.error) : changelog.isPending ? loading : (
          <div className="wn-technical" lang="en">
            {sections.map((s) => <section key={s.title}><h2>{s.title}</h2><ul className="wn-points">{s.items.map((x) => <li key={x}>{withCode(x)}</li>)}</ul></section>)}
          </div>
        )}
      </>;
    }
    if (view.kind === "version") {
      return <>
        {head(`Desk ${view.version}`, newsDate(releases.find((r) => r.version === view.version)?.date ?? null, lang, true))}
        {wanted.length ? body(false) : <p>{t("news.noNotes")}</p>}
        {technical(view.version)}
      </>;
    }
    if (!ready) return loading;
    if (!unseen.length) {
      return <div className="wn-none">
        <AgentAvatar id="bot-blob-blue" size={80} state="asleep" />
        <div>
          {head(t("news.nothing"), t("news.nothingText", { version: current }))}
          <div className="wn-actions">
            {latest && <Button size="sm" onClick={() => open({ kind: "version", version: latest })}>{t("news.see", { version: latest })}</Button>}
            <Button size="sm" onClick={() => void navigate({ to: SCREEN_ROUTE.opcje, search: { tab: "updates" } as never })}>{t("news.check")}</Button>
            <Button size="sm" variant="quiet" onClick={openFeatures}>{t("news.allFeatures")}</Button>
          </div>
        </div>
      </div>;
    }
    const list = new Intl.ListFormat(lang).format(unseen);
    return <>
      {head(t("news.forYou"), t(unseen.length === 1 ? "news.since.one" : unseen.length === 2 ? "news.since.two" : "news.since.more", { list }))}
      {body(true)}
      {technical(unseen[0])}
    </>;
  };

  const chosen = view.kind === "new" ? null : view.version;
  const row = (key: string, on: boolean, next: View, label: ReactNode, side?: string) => (
    <button key={key} type="button" className="nav-btn" data-active={on} aria-current={on ? "page" : undefined} onClick={() => open(next)}>
      <span>{label}</span>
      {side && <span className="wn-date">{side}</span>}
    </button>
  );

  return (
    <div className="scr stage-bg desk-options wn" style={{ flexDirection: "row", overflow: "hidden" }}>
      <aside className="opt-rail glass stack">
        <div className="between" style={{ padding: "0 var(--space-2)" }}><span className="title">{t("news.title")}</span></div>
        <nav aria-label={t("news.versions")}>
          {row("new", !chosen, { kind: "new" }, t("news.forYou"))}
          {releases.length > 0 && <div className="overline">{t("news.versions")}</div>}
          {releases.map(({ version: v, date }) => row(v, v === chosen, { kind: "version", version: v }, <>
            <span>{v}</span>
            {unseen.includes(v) && <span className="dot wn-dot" role="img" aria-label={t("news.unseen")} />}
          </>, newsDate(date, lang)))}
        </nav>
      </aside>
      <div className="opt-panel wn-panel" ref={panel}>
        <div className="page" key={`${view.kind}:${chosen}`}>
          {saveError && trouble(t("news.saveError", { error: saveError }))}
          {changelog.error && view.kind !== "technical" ? failed(changelog.error) : null}
          {content()}
        </div>
      </div>
    </div>
  );
}
