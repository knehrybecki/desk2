import { describe, expect, it } from "vitest";
import { tplEn } from "@/i18n/tpl.en";
import { makeTr } from "@/i18n/tpl";
import { answerParts } from "./answerParts";
import { browserStep, isBrowserRule } from "./browserSteps";
import { alwaysText, approvalText, describeTool, type Block } from "./chatModel";

const step = (args: object) => browserStep(JSON.stringify(args));
const tr = (text: string) => text;

describe("steps of the browser beside the chat", () => {
  it("says what was done in words", () => {
    expect(step({ action: "open", url: "https://www.allegro.pl/kategoria/meble?x=1" })).toMatchObject({ verb: "Otworzył", target: "allegro.pl/kategoria/meble", site: "allegro.pl" });
    expect(step({ action: "open", url: "allegro.pl" })).toMatchObject({ target: "allegro.pl", site: "allegro.pl" });
    expect(step({ action: "open", url: "kanapa narożna" })).toMatchObject({ target: "„kanapa narożna”", site: "" });
    expect(step({ action: "click", ref: "3-12", desk: { name: "Do koszyka", site: "allegro.pl" } })).toMatchObject({ verb: "Kliknął", target: "„Do koszyka”" });
    expect(step({ action: "snapshot", desk: { name: null, site: "allegro.pl" } })).toMatchObject({ verb: "Obejrzał stronę", target: "allegro.pl" });
    expect(step({ action: "press", key: "Enter" })).toMatchObject({ verb: "Nacisnął", target: "Enter" });
    expect(step({})).toMatchObject({ verb: "Przeglądarka", target: "" });
  });

  it("asks the person a question they can answer", () => {
    expect(step({ action: "click", ref: "3-12", desk: { name: "Kup teraz", site: "allegro.pl" } })).toMatchObject({ ask: "Kliknąć „Kup teraz”?", details: "allegro.pl" });
    // The button has no name: the number of a ref would mean nothing.
    expect(step({ action: "click", ref: "3-12", desk: { name: null, site: "allegro.pl" } }).ask).toBe("Kliknąć element strony?");
    const typed = step({ action: "type", ref: "1-2", text: "mysz", submit: true, desk: { name: "Szukaj", site: "allegro.pl" } });
    expect(typed).toMatchObject({ ask: "Wpisać „mysz” w polu „Szukaj”?", details: "allegro.pl\nPotem naciśnie Enter." });
    const long = "a".repeat(80);
    expect(step({ action: "type", text: long }).details).toBe(long);
    expect(step({ action: "open", url: "https://allegro.pl/koszyk?id=7" })).toMatchObject({ ask: "Otworzyć allegro.pl/koszyk?", details: "https://allegro.pl/koszyk?id=7" });
    expect(step({ action: "switch", tab: "t2", desk: { name: null, site: "poczta.pl" } }).ask).toBe("Przejść na kartę poczta.pl?");
  });

  it("shows the name of a button as the page wrote it", () => {
    expect(step({ action: "click", ref: "1-1", desk: { name: "Zgoda $& $'", site: "a.pl" } }).ask).toBe("Kliknąć „Zgoda $& $'”?");
  });

  it("reads input that was cut off", () => {
    expect(browserStep('{"action":"type","ref":"1-2","text":"bardzo długi tek')).toMatchObject({ verb: "Wpisał", target: "„bardzo długi tek”" });
  });

  it("is translated whole", () => {
    const known = new Set(Object.values(tplEn));
    const en = makeTr("en");
    for (const action of ["open", "click", "type", "press", "select", "back", "forward", "reload", "close", "switch", "snapshot", "screenshot", "read", "find", "scroll", "wait", "tabs", ""]) {
      const { verb } = browserStep(JSON.stringify({ action }), en);
      expect(known.has(verb as never), `${action}: ${verb}`).toBe(true);
    }
    const { ask, details } = browserStep(JSON.stringify({ action: "type", text: "a", submit: true, desk: { name: "b" } }), en);
    expect(ask + details).not.toMatch(/[ąćęłńóśźż]|Wpisa|polu/);
  });
});

describe("where the steps show", () => {
  const input = JSON.stringify({ action: "click", ref: "1-1", desk: { name: "Kup", site: "allegro.pl" } });

  it("in one line of the answer, which names each site and tool once", () => {
    expect(describeTool("mcp__desk__browser", input)).toMatchObject({ kind: "browser", verb: "Kliknął", target: "„Kup”" });
    const tool = (id: string, args: string, name = "mcp__desk__browser"): Block => ({ kind: "tool", id, name, input: args, status: "ok" });
    const [part, ...rest] = answerParts([
      tool("1", '{"action":"open","url":"https://allegro.pl/"}'), tool("2", input), tool("3", input),
      tool("4", "{}", "mcp__crm__get_task"), tool("5", "{}", "mcp__crm__get_task"),
    ], { view: "normal", root: "/p", running: false, tr });
    expect(rest).toEqual([]);
    expect(part).toMatchObject({ kind: "quiet", line: "Użył przeglądarki: allegro.pl, użył crm · get_task", steps: [{ verb: "Otworzył", what: "allegro.pl" }, { verb: "Kliknął" }, {}, {}, {}] });
  });

  it("in the question and in the offer of Always", () => {
    expect(approvalText("mcp__desk__browser", input, tr)).toEqual({ title: "Kliknąć „Kup”?", text: "allegro.pl" });
    expect(approvalText("mcp__files__write", '{"path":"a"}', tr)).toEqual({ title: "Zezwolić: files · write?", text: '{"path":"a"}' });
    expect(approvalText("Bash", '{"command":"ls"}', tr)).toEqual({ title: "Zezwolić: Bash?", text: "ls" });

    const rule = '[{"toolName":"mcp__desk__browser"}]';
    expect(isBrowserRule(rule)).toBe(true);
    expect(isBrowserRule('[{"toolName":"mcp__desk__browser"},{"toolName":"Bash","ruleContent":"rm"}]')).toBe(false);
    expect(isBrowserRule("Read(a.ts)")).toBe(false);
    expect(alwaysText(rule, tr)).toBe("„Zawsze” zezwoli w tej sesji na wszystkie kroki w przeglądarce obok.");
    expect(alwaysText("Read(a.ts)", tr)).toBe("„Zawsze” zezwoli w tej sesji: Read(a.ts)");
  });
});
