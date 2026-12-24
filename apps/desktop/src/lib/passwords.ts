// Desk never writes into a password field. The Mac refuses that for other applications (screen/input.rs); here are
// the same rule for Desk's own fields and how the refusal is recognized.

/** The Mac refused to type, because the text would have gone into a password field. */
export const isPasswordRefusal = (error: unknown): boolean => /pole hasła|password field/i.test(String(error instanceof Error ? error.message : error));

export const isPasswordInput = (el: Element | null): boolean => el instanceof HTMLInputElement && el.type === "password";
