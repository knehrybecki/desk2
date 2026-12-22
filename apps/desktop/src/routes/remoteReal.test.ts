import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { PHONE_APPS } from "./remoteModel";

const read = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");
describe("real remote screen contract", () => {
  it("routes native controls through the native remote implementation", () => {
    expect(read("./remote.tsx")).toContain("NativeRemoteView");
    expect(read("./remote.tsx")).toContain("if (isTauriRuntime())");
  });
  it("does not invent a private relay host or owner in the shared template", () => {
    const template = read("./dc/remote.tpl.html");
    expect(template).not.toContain("Własny przekaźnik na vps-app");
    expect(template).not.toContain("np. adam");
  });
  it("drops Slack and Telegram from the remote screen and keeps mail", () => {
    const native = read("./remoteNative.tsx");
    const logic = read("./dc/remote.logic.ts");
    const template = read("./dc/remote.tpl.html");
    for (const source of [native, logic, template]) {
      expect(source).not.toMatch(/slack|telegram/i);
    }
    expect(native).toContain("E-mail (bramka HTTP)");
    expect(native).toContain("ntfy");
    expect(logic).toContain("kind: 'mail'");
  });
  it("links to the phone apps next to the pairing code", () => {
    expect(PHONE_APPS.android).toBe("https://github.com/knehrybecki/desk2/releases?q=mobile-v&expanded=true");
    expect(PHONE_APPS.iphone).toBe("https://apps.apple.com/app/testflight/id899247664");
    expect(read("./remoteNative.tsx")).toContain("<PhoneApps />");
    // The first start pairs a phone too.
    expect(read("./onboarding.tsx")).toContain("<PhoneApps />");
  });
  it("shows an empty host list instead of fake SSH placeholders", () => {
    const native = read("./remoteNative.tsx");
    const logic = read("./dc/remote.logic.ts");
    const template = read("./dc/remote.tpl.html");
    expect(native).toContain("Nie ma zapisanych hostów.");
    expect(template).toContain("Nie ma zapisanych hostów.");
    expect(template).toContain("machinesEmpty");
    for (const source of [native, logic, template]) {
      expect(source).not.toMatch(/gpu-box|desk\.mm\.local|render\.example\.com|render\.mm\.local|np\. adam|Nazwa konta na serwerze|id_ed25519|desk-work/);
    }
  });
});
