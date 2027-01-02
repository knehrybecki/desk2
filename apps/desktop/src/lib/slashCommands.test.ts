import type { SlashCommand } from "@desk2/protocol";
import { describe, expect, it } from "vitest";
import { commandRows, deskCommands, findCommand, matching, parseCommand, typedAlias, typedCommand } from "./slashCommands";

const pl = (text: string) => text;
const all = { history: true, clear: true, compact: "hint", rename: true, model: true } as const;
const own = deskCommands(all, pl);
const cli = (name: string, more: Partial<SlashCommand> = {}): SlashCommand => ({ name, aliases: [], text: `About ${name}`, hint: "", builtin: true, ...more });
const agent = [
  cli("order-rules", { builtin: false, text: "Rules of the orders" }),
  cli("usage", { aliases: ["cost", "stats"] }),
  cli("reload-skills"),
  cli("recap"),
  cli("code-review", { aliases: ["review"], hint: "[low|high] [--fix]" }),
  cli("shop:brand-check", { builtin: false }),
];
const names = (rows: { name: string }[]) => rows.map((r) => r.name);

describe("a command in a message", () => {
  it("is a name at the start, with what follows it", () => {
    expect(parseCommand("/recap")).toEqual({ name: "recap", args: "" });
    expect(parseCommand("/shop:brand-check  the footer\nand more ")).toEqual({ name: "shop:brand-check", args: "the footer\nand more" });
  });

  it("is not a path, a slash alone or a slash later in the text", () => {
    for (const text of ["/etc/hosts", "/etc/hosts look here", "/", "/ x", "see /recap", " /recap", "a/b", ""]) expect(parseCommand(text), text).toBeNull();
  });

  it("opens the list while only its name is being typed", () => {
    expect(["/", "/re", "/shop:br"].map(typedCommand)).toEqual(["", "re", "shop:br"]);
    for (const draft of ["", "re", "/recap ", "/etc/", "hi /re", "/re\n"]) expect(typedCommand(draft), draft).toBeNull();
  });
});

describe("the list of commands", () => {
  it("has Desk's own first, then the agent's, then the skills", () => {
    expect(names(commandRows(own, agent, ["order-rules"], "pl"))).toEqual([
      "resume", "clear", "compact", "rename", "model", "secret", "code-review", "recap", "reload-skills", "usage", "order-rules", "shop:brand-check",
    ]);
  });

  it("has only what this conversation can do", () => {
    expect(names(deskCommands({ history: false, clear: true, compact: false, rename: false, model: true }, pl))).toEqual(["clear", "model", "secret"]);
    expect(deskCommands({ ...all, compact: "plain" }, pl).find((c) => c.name === "compact")?.hint).toBe("");
  });

  it("says in Polish what the agent's own commands do, and in the agent's words what it cannot translate", () => {
    const [polish, english] = (["pl", "en"] as const).map((lang) => commandRows([], [...agent, cli("brand-new", { hint: "[x]" })], [], lang));
    expect(findCommand(polish, "code-review")).toMatchObject({ text: "Znajdź błędy w bieżących zmianach", hint: "[poziom]", from: "" });
    expect(findCommand(english, "code-review")).toMatchObject({ text: "About code-review", hint: "[low|high] [--fix]" });
    expect(findCommand(polish, "brand-new")).toMatchObject({ text: "About brand-new", hint: "[x]" });
    expect(findCommand(polish, "order-rules")).toMatchObject({ text: "Rules of the orders", from: "skill" });
  });

  it("does not put a Polish text on somebody's own command with the name of a built-in one", () => {
    expect(commandRows([], [cli("init", { builtin: false, text: "Our own start" })], [], "pl")[0]).toMatchObject({ text: "Our own start", from: "skill" });
  });

  it("shows the installed skills until the agent has told its commands", () => {
    expect(commandRows([], null, ["order-rules", "order-rules"], "pl")).toEqual([{ name: "order-rules", aliases: [], text: "", hint: "", from: "skill" }]);
  });

  it("keeps Desk's own command when the agent has one with that name", () => {
    const rows = commandRows(own, [cli("rename"), cli("reset")], [], "pl");
    expect(rows).toHaveLength(own.length);
    expect(findCommand(rows, "rename")?.text).toBe("Zmień nazwę tej rozmowy");
  });
});

describe("finding a command", () => {
  const rows = commandRows(own, agent, [], "pl");

  it("puts names that start with the text first, then other names of a command, then the rest", () => {
    expect(names(matching(rows, "re"))).toEqual(["resume", "rename", "recap", "reload-skills", "clear", "code-review", "secret"]);
    expect(names(matching(rows, "BRAND"))).toEqual(["shop:brand-check"]);
    expect(names(matching(rows, "zzz"))).toEqual([]);
    expect(matching(rows, "")).toBe(rows);
  });

  it("tells which other name brought it", () => {
    const usage = findCommand(rows, "cost")!;
    expect(usage.name).toBe("usage");
    expect([typedAlias(usage, "co"), typedAlias(usage, "us"), typedAlias(usage, "")]).toEqual(["cost", "", ""]);
  });
});
