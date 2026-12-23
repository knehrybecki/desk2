let wanted: string | null = null;

/** Brings up a bot on the Boty screen, also when that screen only opens now. */
export function showBot(id: string) {
  wanted = id;
  window.dispatchEvent(new Event(SHOW_BOT));
}
export const SHOW_BOT = "desk2:show-bot";
export function takeBot(): string | null {
  const id = wanted;
  wanted = null;
  return id;
}
