// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SecretDetectBar, SecretDialog, SecretPill } from "./SecretDialog";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const button = (name: string) =>
  [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.getAttribute("aria-label") === name || b.textContent?.trim() === name,
  );

const setInput = (input: HTMLInputElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
};

describe("SecretDialog & SecretPill", () => {
  it("validates empty fields and submits trimmed label and value", async () => {
    const onSubmit = vi.fn();
    await act(async () => {
      root.render(<SecretDialog open onClose={() => {}} onSubmit={onSubmit} />);
    });

    await act(async () => {
      button("Dodaj sekret")!.click();
    });
    expect(onSubmit).not.toHaveBeenCalled();
    expect(document.body.querySelectorAll("[role='alert']").length).toBeGreaterThanOrEqual(2);

    const nameInput = document.body.querySelector<HTMLInputElement>("input[placeholder='np. STRIPE_TEST_KEY']")!;
    const valInput = document.body.querySelector<HTMLInputElement>("input[placeholder='Wklej hasło lub klucz API']")!;
    await act(async () => {
      setInput(nameInput, "  STRIPE_KEY  ");
      setInput(valInput, "  secret_val_123  ");
    });
    await act(async () => {
      button("Dodaj sekret")!.click();
    });
    expect(onSubmit).toHaveBeenCalledWith("STRIPE_KEY", "secret_val_123");
  });

  it("shows revoked/expired states and calls onRemove for active sent pill", async () => {
    const onRemove = vi.fn();
    await act(async () => {
      root.render(
        <SecretPill
          secret={{ id: "s1", label: "API_KEY", expiresAtMs: Date.now() + 3_600_000, revoked: false }}
          mode="sent"
          state="active"
          onRemove={onRemove}
        />,
      );
    });
    await act(async () => {
      button("Usuń teraz")!.click();
    });
    expect(onRemove).toHaveBeenCalledWith("s1");

    await act(async () => {
      root.render(
        <SecretPill
          secret={{ id: "s1", label: "API_KEY", expiresAtMs: Date.now() - 1_000, revoked: false }}
          mode="sent"
          state="expired"
          onRemove={onRemove}
        />,
      );
    });
    expect(document.body.textContent).toContain("Wygasł (24h)");
    expect(button("Usuń teraz")).toBeUndefined();
  });

  it("offers saving a pasted key privately without blocking", async () => {
    const onSave = vi.fn();
    const onDismiss = vi.fn();
    const detected = { raw: "sk-proj-1234567890abcdef", suggestedName: "OPENAI_API_KEY" };
    await act(async () => {
      root.render(<SecretDetectBar detected={detected} onSavePrivately={onSave} onDismiss={onDismiss} />);
    });

    await act(async () => {
      button("Zapisz prywatnie")!.click();
    });
    expect(onSave).toHaveBeenCalledWith(detected);
  });
});
