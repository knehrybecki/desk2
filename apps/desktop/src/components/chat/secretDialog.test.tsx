import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { SecretDetectBar, SecretDialog, SecretPill } from "./SecretDialog";

describe("SecretDialog & SecretPill", () => {
  it("validates empty fields and submits trimmed label and value", () => {
    const onSubmit = vi.fn();
    render(<SecretDialog open onClose={() => {}} onSubmit={onSubmit} />);

    fireEvent.click(screen.getByRole("button", { name: "Dodaj sekret" }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getAllByRole("alert").length).toBeGreaterThanOrEqual(2);

    fireEvent.change(screen.getByPlaceholderText("np. STRIPE_TEST_KEY"), {
      target: { value: "  STRIPE_KEY  " },
    });
    fireEvent.change(screen.getByPlaceholderText("Wklej hasło lub klucz API"), {
      target: { value: "  secret_val_123  " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Dodaj sekret" }));
    expect(onSubmit).toHaveBeenCalledWith("STRIPE_KEY", "secret_val_123");
  });

  it("shows revoked/expired states and calls onRemove for active sent pill", () => {
    const onRemove = vi.fn();
    const { rerender } = render(
      <SecretPill
        secret={{ id: "s1", label: "API_KEY", expiresAtMs: Date.now() + 3_600_000, revoked: false }}
        mode="sent"
        state="active"
        onRemove={onRemove}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Usuń teraz" }));
    expect(onRemove).toHaveBeenCalledWith("s1");

    rerender(
      <SecretPill
        secret={{ id: "s1", label: "API_KEY", expiresAtMs: Date.now() - 1_000, revoked: false }}
        mode="sent"
        state="expired"
        onRemove={onRemove}
      />,
    );
    expect(screen.getByText(/Wygasł \(24h\)/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Usuń teraz" })).toBeNull();
  });

  it("offers saving a pasted key privately without blocking", () => {
    const onSave = vi.fn();
    const onDismiss = vi.fn();
    const detected = { raw: "sk-proj-1234567890abcdef", suggestedName: "OPENAI_API_KEY" };
    render(<SecretDetectBar detected={detected} onSavePrivately={onSave} onDismiss={onDismiss} />);

    fireEvent.click(screen.getByRole("button", { name: "Zapisz prywatnie" }));
    expect(onSave).toHaveBeenCalledWith(detected);
  });
});
