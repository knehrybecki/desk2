import { expect, it } from "vitest";
import type { SharedLink, SharedOverview } from "@/lib/skillsShareApi";
import { choices, firstPicks, gets, heldBack, keepOf, lacksLinks, possibleLinks, withKeep } from "./skillsShare";

const link = (id: string, more: Partial<SharedLink>): SharedLink =>
  ({ id, name: id, kind: "claude", project: null, program: false, place: id, key: false, claude: true, on: [], conflicts: [], cannot: [], onlyClaude: false, ...more });
const all: SharedOverview = {
  agents: ["codex", "agy"], missing: [], skills: [], damaged: [], connectors: [], plugins: [], undo: null, keep: false, keys: false, asked: false, deed: null, trouble: [], waiting: [],
  links: [link("crm", { key: true, on: ["codex"], conflicts: [{ agent: "codex", theirs: "old", key: false }] }), link("docs", {}), link("mine", { onlyClaude: true })],
};
const picks = { agents: ["codex", "agy"], skipped: [], keep: false, keys: false, replace: [] as string[] };

it("a connection with a key goes out only with the consent, and theirs gives way only when the person chose so", () => {
  expect(choices(all, picks)).toEqual([{ id: "docs", place: "docs", key: false, replace: [] }]);
  expect(choices(all, { ...picks, keys: true })[0]).toEqual({ id: "crm", place: "crm", key: true, replace: [] });
  expect(gets(all, { ...picks, keys: true }, "codex").links).toBe(1);
  // A choice for an agent that is not ticked says nothing.
  const chosen = { ...picks, keys: true, replace: ["crm|codex"] };
  expect(choices(all, chosen)[0].replace).toEqual(["codex"]);
  expect(choices(all, { ...chosen, agents: ["agy"] })[0].replace).toEqual([]);
});

it("what an agent cannot have does not count, and a key without consent is not „has everything”", () => {
  const vibe = { ...all, links: [link("crm", { key: true }), link("old", { cannot: [{ agent: "agy", why: "sse" }] })] };
  expect([possibleLinks(vibe, "agy").length, lacksLinks(vibe, "agy").length]).toEqual([1, 1]);
  expect(gets(vibe, picks, "agy")).toEqual({ skills: 0, links: 0 });
  expect(heldBack(vibe, picks, "agy").map((l) => l.id)).toEqual(["crm"]);
  expect(heldBack(vibe, { ...picks, keys: true }, "agy")).toEqual([]);
});

it("a consent to the keys of today is not one to later keys, and an agent with a damaged file was not left out", () => {
  const first = firstPicks({ ...all, damaged: [{ agent: "agy", why: "", file: "" }] });
  expect([first.keep, first.keys, first.agents]).toEqual([true, false, ["codex"]]);
  expect(keepOf({ ...all, damaged: [{ agent: "agy", why: "", file: "" }] }, first).left).toEqual([]);
  const today = { ...first, keep: false, keys: true };
  expect(keepOf(all, today)).toMatchObject({ on: false, keys: false, left: ["agy"] });
  expect(keepOf(all, withKeep(today, true))).toMatchObject({ on: true, keys: false });
  // Whoever turned it off does not turn it on again by giving something once.
  expect(firstPicks({ ...all, asked: true }).keep).toBe(false);
});
