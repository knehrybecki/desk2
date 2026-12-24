// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { isPasswordInput, isPasswordRefusal } from "./passwords";

describe("password fields", () => {
  it("knows the Mac's refusal in both languages", () => {
    expect(isPasswordRefusal("To pole hasła. Desk nic w nim nie wpisuje.")).toBe(true);
    expect(isPasswordRefusal(new Error("This is a password field. Desk types nothing into it."))).toBe(true);
    expect(isPasswordRefusal("Włącz Dostępność dla Desk")).toBe(false);
  });

  it("knows Desk's own password fields", () => {
    const input = document.createElement("input");
    expect(isPasswordInput(input)).toBe(false);
    input.type = "password";
    expect(isPasswordInput(input)).toBe(true);
    expect(isPasswordInput(document.createElement("textarea"))).toBe(false);
    expect(isPasswordInput(null)).toBe(false);
  });
});
