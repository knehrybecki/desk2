/** Steps of the browser beside the chat (src-tauri/src/browser_tool.rs) in words a person understands. */
export const BROWSER_TOOL = "mcp__desk__browser";

type Tr = (text: string) => string;

/** What the agent did. Steps that change something also have a question for the person. */
const STEPS: Record<string, { done: string; ask?: string }> = {
  open: { done: "Otworzył", ask: "Otworzyć {what}?" },
  click: { done: "Kliknął", ask: "Kliknąć {what}?" },
  type: { done: "Wpisał", ask: "Wpisać {what}?" },
  press: { done: "Nacisnął", ask: "Nacisnąć {what}?" },
  select: { done: "Wybrał", ask: "Wybrać {what}?" },
  back: { done: "Cofnął stronę", ask: "Cofnąć stronę?" },
  forward: { done: "Przeszedł dalej", ask: "Przejść na następną stronę?" },
  reload: { done: "Odświeżył stronę", ask: "Odświeżyć stronę?" },
  close: { done: "Zamknął kartę", ask: "Zamknąć kartę?" },
  switch: { done: "Przeszedł na kartę", ask: "Przejść na kartę {what}?" },
  snapshot: { done: "Obejrzał stronę" },
  screenshot: { done: "Zrobił zdjęcie strony" },
  read: { done: "Przeczytał stronę" },
  find: { done: "Szukał na stronie" },
  scroll: { done: "Przewinął stronę" },
  wait: { done: "Poczekał na stronę" },
  tabs: { done: "Sprawdził karty" },
};

export interface BrowserStep {
  /** "Kliknął" */
  verb: string;
  /** "„Do koszyka”" or the site */
  target: string;
  /** "Kliknąć „Do koszyka”?" */
  ask: string;
  /** What else the person needs to decide: the site, the field, the whole address. */
  details: string;
  /** The site, for example "allegro.pl". */
  site: string;
}

/** Long input arrives cut off, so it is not always JSON. */
function read(input: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(input);
    if (value && typeof value === "object") return value as Record<string, unknown>;
  } catch {
    const cut = (key: string) => new RegExp(`"${key}":"((?:[^"\\\\]|\\\\.)*)`).exec(input)?.[1];
    return { action: cut("action"), url: cut("url"), text: cut("text") };
  }
  return {};
}

const str = (v: unknown) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");
const short = (text: string, max = 60) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const quoted = (text: string) => (text ? `„${short(text)}”` : "");

function address(url: string): { site: string; text: string } {
  try {
    const { hostname, pathname, protocol } = new URL(/^[a-z]+:\/\//i.test(url) || /\s/.test(url) || !url.includes(".") ? url : `https://${url}`);
    if (protocol !== "http:" && protocol !== "https:") throw new Error(url);
    const site = hostname.replace(/^www\./, "");
    return { site, text: short(site + (pathname === "/" ? "" : pathname)) };
  } catch {
    return { site: "", text: quoted(url) };
  }
}

export function browserStep(input: string, tr: Tr = (s) => s): BrowserStep {
  const i = read(input);
  const step = STEPS[str(i.action)] ?? { done: "Przeglądarka" };
  const desk = (i.desk && typeof i.desk === "object" ? i.desk : {}) as { name?: unknown; site?: unknown };
  const name = quoted(str(desk.name));
  let site = str(desk.site);
  let what = "";
  let details = "";
  switch (i.action) {
    case "open": {
      const to = address(str(i.url));
      site = to.site;
      what = to.text;
      details = str(i.url);
      break;
    }
    case "click":
      what = name || quoted(str(i.text)) || tr("element strony");
      break;
    case "type":
      what = (quoted(str(i.text)) || "„”") + (name ? ` ${tr("w polu")} ${name}` : "");
      details = str(i.text).length > 60 ? str(i.text) : "";
      if (i.submit) details = [details, tr("Potem naciśnie Enter.")].filter(Boolean).join("\n");
      break;
    case "press":
      what = str(i.key);
      break;
    case "select":
      what = quoted(str(i.value)) + (name ? ` ${tr("w polu")} ${name}` : "");
      break;
    case "find":
    case "wait":
      what = quoted(str(i.text));
      break;
  }
  return {
    verb: tr(step.done),
    target: what || site,
    // A function, because the page chooses the name: "$&" in it must stay plain text.
    ask: tr(step.ask ?? "Zezwolić na krok w przeglądarce?").replace("{what}", () => what || site),
    details: [i.action === "open" ? "" : site, details].filter(Boolean).join("\n"),
    site,
  };
}

/** The rule behind "Zawsze" for the whole browser. Every other rule is shown as it is. */
export function isBrowserRule(rule: string): boolean {
  try {
    const rules: unknown = JSON.parse(rule);
    return Array.isArray(rules) && rules.length > 0 && rules.every((r) => (r as { toolName?: unknown } | null)?.toolName === BROWSER_TOOL);
  } catch {
    return false;
  }
}
