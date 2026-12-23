// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { takeLoose } from "@/lib/keptChats";
import { takeBot } from "@/lib/showBot";
import { onScreenChange, visibleChats, visibleTerminals, watchVisibleTerminal } from "@/lib/visibleChats";

const openArtifact = vi.hoisted(() => vi.fn());
vi.mock("@/routes/artifacts/artifactData", () => ({ openArtifact }));
import { openChat } from "./useOwnerEvents";

describe("a click on a system notification", () => {
  beforeEach(() => { window.location.hash = "#/settings"; openArtifact.mockClear(); });
  const show = vi.fn();

  it("opens the conversation it is about", () => {
    openChat("app-1", show);
    expect(show).toHaveBeenCalledWith("app-1");
    openChat("talk:c-9", show);
    expect([window.location.hash, takeLoose()]).toEqual(["#/rozmowa", "c-9"]);
    openChat("bot:b:1", show);
    expect([window.location.hash, takeBot()]).toEqual(["#/bots", "b:1"]);
    openChat("flow:", show);
    expect(window.location.hash).toBe("#/workflow");
    expect(show).toHaveBeenCalledTimes(1);
  });

  it("opens a mockup beside a conversation", () => {
    openChat("mockup:m1", show);
    expect([window.location.hash, openArtifact.mock.calls]).toEqual(["#/sessions", [["m1"]]]);
    window.location.hash = "#/rozmowa";
    openChat("mockup:m1", show);
    expect(window.location.hash).toBe("#/rozmowa");
  });
});

it("a terminal on screen counts as seen, and still has the card with its question", () => {
  vi.stubGlobal("IntersectionObserver", undefined);
  const change = vi.fn();
  const off = onScreenChange(change);
  const leave = watchVisibleTerminal(document.createElement("div"), "app-1");
  expect([[...visibleTerminals()], [...visibleChats()]]).toEqual([["app-1"], []]);
  leave();
  expect([visibleTerminals().size, change.mock.calls.length]).toEqual([0, 2]);
  off();
});
