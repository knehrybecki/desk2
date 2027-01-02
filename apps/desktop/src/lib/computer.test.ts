import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { computerGesture, computerVoiceAction, ComputerVoice, type ComputerAction } from "./computer";

describe("computer consent boundary", () => {
  it("rejects renderer-generated clicks and distinguishes local pointer and keyboard gestures", () => {
    expect(computerGesture({ isTrusted: false, detail: 1 })).toBeNull();
    expect(computerGesture({ isTrusted: true, detail: 1 })).toBe("pointer");
    expect(computerGesture({ isTrusted: true, detail: 0 })).toBe("keyboard");
  });
  it("routes an explicit voice request, not arbitrary terminal input", () => {
    expect(computerVoiceAction("hej desk, otwórz aplikację com.apple.TextEdit")).toEqual({ action: "open", app: "com.apple.TextEdit" });
    expect(computerVoiceAction("kliknij tak w prośbie o zgodę")).toBeNull();
    expect(computerVoiceAction("otwórz aplikację /tmp/a; rm" )).toBeNull();
  });
  it("binds voice clicks and typing to one approved app and one current AX element", async () => {
    const calls: ComputerAction[] = [];
    const voice = new ComputerVoice(async action => {
      calls.push(action);
      return { observation: "read-1", elements: [{ id: "0.1", role: "AXButton", title: "Nowa notatka" }] };
    });
    expect(voice.accepts("kliknij Nowa notatka")).toBe(false);
    await expect(voice.run("hej desk, kliknij Nowa notatka")).rejects.toThrow("Najpierw");
    await voice.run("hej desk, otwórz Notatki");
    await voice.run("hej desk, kliknij Nowa notatka");
    expect(calls).toEqual([
      { action: "open", app: "com.apple.Notes" },
      { action: "observe", app: "com.apple.Notes" },
      { action: "click", observation: "read-1", element: "0.1" },
    ]);
    await expect(voice.run("hej desk, kliknij Zezwól raz")).rejects.toThrow("jednego pasującego");
    const scrollCalls: ComputerAction[] = [];
    const webVoice = new ComputerVoice(async action => {
      scrollCalls.push(action);
      return {
        observation: "read-web",
        elements: [
          { id: "0.0", role: "AXScrollArea", title: "" },
          { id: "0.1", role: "AXWebArea", title: "Główna / X" },
        ],
      };
    });
    await webVoice.run("hej desk, otwórz aplikację com.brave.Browser");
    await webVoice.run("hej desk, przewiń w dół");
    expect(scrollCalls).toEqual([
      { action: "open", app: "com.brave.Browser" },
      { action: "observe", app: "com.brave.Browser" },
      { action: "scroll", observation: "read-web", element: "0.1", direction: "down" },
    ]);
  });
  it("gives only the trusted main view the human approval endpoints", () => {
    const root = new URL("../../src-tauri/", import.meta.url);
    const acl = JSON.parse(readFileSync(new URL("capabilities/default.json", root), "utf8"));
    expect(acl.webviews).toEqual(["main"]);
    expect(acl.permissions).toContain("allow-computer-answer");
    const sessionAcl = JSON.parse(readFileSync(new URL("capabilities/session.json", root), "utf8"));
    expect(sessionAcl.webviews).toEqual(["session-*"]);
    expect(sessionAcl.permissions).not.toContain("allow-computer-answer");
    const freefallAcl = JSON.parse(readFileSync(new URL("capabilities/freefall.json", root), "utf8"));
    expect(freefallAcl.webviews).toEqual(["freefall"]);
    // The bar only shows and passes on: Desk's window acts on the screen, never the bar itself.
    expect(freefallAcl.permissions.filter((p: string) => p.startsWith("allow-"))).toEqual(["allow-freefall-fit", "allow-freefall-order", "allow-freefall-view"]);
    const mcp = readFileSync(new URL("src/mcp.rs", root), "utf8");
    expect(mcp).toContain('tool == "computer_control"');
    expect(mcp).not.toContain('"computer_answer"');
    const ui = readFileSync(new URL("../src/components/ComputerControl.tsx", root), "utf8");
    expect(ui).toContain("computerGesture(event.nativeEvent)");
    expect(ui).toContain("computer.answer(p.id, allow, remember, gesture)");
    // Hidden while locked or off. A dismissed notice stays away, a pending approval never does.
    expect(ui).toMatch(/if \(locked \|\| .*isDevPassiveGuard \|\| \(!p .*dismissedKey === stateKey\)\) return null/);
    expect(ui).toContain("isDevPassiveGuard = Boolean(import.meta.env.DEV && !p &&");
    expect(ui).toContain("Zatrzymaj wszystko");
    expect(ui).not.toContain("dangerouslySetInnerHTML");
  });
});
