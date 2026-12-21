import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement, ReactNode } from "react";
import type { AutomationChannelsStatus } from "@desk2/protocol";

const hooks = vi.hoisted(() => ({ values: [] as unknown[], cursor: 0 }));
vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  return { ...react, useState: (initial: unknown) => {
    const index = hooks.cursor++;
    if (!(index in hooks.values)) hooks.values[index] = typeof initial === "function" ? initial() : initial;
    return [hooks.values[index], (next: unknown) => {
      hooks.values[index] = typeof next === "function" ? next(hooks.values[index]) : next;
    }];
  } };
});
vi.mock("@/lib/api", () => ({ api: {}, isTauriRuntime: () => false }));
import { AutomationChannelsForm, channelsInput, EMPTY_CHANNELS } from "./automationChannels";
import { makeTr } from "@/i18n/tpl";

type Node = ReactElement<Record<string, unknown> & { children?: ReactNode }>;
function nodes(value: ReactNode): Node[] {
  if (Array.isArray(value)) return value.flatMap(nodes);
  if (!value || typeof value !== "object" || !("props" in value)) return [];
  const node = value as Node;
  return [node, ...nodes(node.props.children)];
}
function text(value: ReactNode): string {
  if (Array.isArray(value)) return value.map(text).join("");
  if (!value || typeof value === "boolean") return "";
  return typeof value === "object" && "props" in value ? text((value as Node).props.children) : String(value);
}
function harness(initial: AutomationChannelsStatus) {
  const save = vi.fn(async (input: ReturnType<typeof channelsInput>) => ({ ...initial, settings: input.settings }));
  const sendTest = vi.fn(async (_to: string) => {});
  const render = () => {
    hooks.cursor = 0;
    return AutomationChannelsForm({ initial, save, sendTest, tr: makeTr("pl") });
  };
  const button = (label: string) => nodes(render()).find((n) => text(n.props.children) === label && typeof n.props.onClick === "function")!;
  const field = (label: string) => {
    const parent = nodes(render()).find((n) => n.type === "label" && text(n.props.children) === label)!;
    return nodes(parent).find((n) => n.type === "input")!;
  };
  const change = (label: string, value: string) => (field(label).props.onChange as (e: unknown) => void)({ target: { value } });
  const click = async (label: string) => {
    (button(label).props.onClick as () => void)();
    await Promise.resolve(); await Promise.resolve();
  };
  return { render, save, sendTest, field, button, change, click };
}
const ready: AutomationChannelsStatus = {
  smtpReady: true, grokReady: true, hosts: [],
  settings: {
    smtp: { host: "smtp.example.test", port: 465, username: "bot@example.test", from: "bot@example.test", tls: "implicit" },
    grokModel: "grok-test",
  },
};
beforeEach(() => { hooks.values = []; hooks.cursor = 0; });

describe("explicit automation channels", () => {
  it("does not restore or send credentials on render; empty edits preserve the keychain", () => {
    const h = harness(ready);
    h.render();
    expect(h.save).not.toHaveBeenCalled(); expect(h.sendTest).not.toHaveBeenCalled();
    expect(h.field("Hasło SMTP").props.value).toBe("");
    expect(h.field("Klucz xAI").props.value).toBe("");
    expect(channelsInput(ready.settings, "", "")).toEqual({ settings: ready.settings });
  });
  it("saves write-only credentials, clears them, and never sends an email on save", async () => {
    const h = harness(ready);
    h.change("Hasło SMTP", "fixture-password"); h.change("Klucz xAI", "fixture-api-key");
    await h.click("Zapisz kanały");
    expect(h.save).toHaveBeenCalledWith({ settings: ready.settings, smtpPassword: "fixture-password", grokKey: "fixture-api-key" });
    expect(h.field("Hasło SMTP").props.value).toBe("");
    expect(h.field("Klucz xAI").props.value).toBe("");
    expect(h.sendTest).not.toHaveBeenCalled();
  });
  it("sends a single test only to the explicitly typed recipient after a click", async () => {
    const h = harness(ready);
    expect(h.button("Wyślij wiadomość testową").props.disabled).toBe(true);
    h.change("Odbiorca wiadomości testowej", "  owner@example.test  ");
    expect(h.sendTest).not.toHaveBeenCalled();
    await h.click("Wyślij wiadomość testową");
    expect(h.sendTest).toHaveBeenCalledExactlyOnceWith("owner@example.test");
    expect(text(h.render())).toContain("Wysłano wiadomość testową.");
  });
  it("keeps a failed save visible and does not report delivery success", async () => {
    const h = harness(ready);
    h.save.mockRejectedValueOnce("Pęk kluczy jest zablokowany.");
    h.change("Hasło SMTP", "fixture-password");
    await h.click("Zapisz kanały");
    expect(h.field("Hasło SMTP").props.value).toBe("fixture-password");
    expect(nodes(h.render()).some((n) => n.props.role === "alert")).toBe(true);
    expect(h.sendTest).not.toHaveBeenCalled();
    expect(EMPTY_CHANNELS).toEqual({ smtp: null, grokModel: "" });
  });
});
