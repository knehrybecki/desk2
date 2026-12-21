import type { MessageKey } from "@/i18n";

export type GreetingKey = Extract<MessageKey, `start.greeting.${string}`>;

export function greetingKey(now: Date): GreetingKey {
  const hour = now.getHours();
  if (hour >= 5 && hour < 11) return "start.greeting.morning";
  if (hour >= 11 && hour < 18) return "start.greeting.day";
  return "start.greeting.evening";
}

/** The name comes only from the first-run wizard; without it the greeting has no name at all. */
export function startGreeting(t: (key: GreetingKey) => string, ownerName: string | undefined, now = new Date()): string {
  const base = t(greetingKey(now));
  const name = ownerName?.trim();
  return name ? `${base}, ${name}` : base;
}
