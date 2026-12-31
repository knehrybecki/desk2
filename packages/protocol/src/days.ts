// The days that a list of conversations is divided into, the same on the computer and on the phone.

export type DayGroup = "today" | "yesterday" | "week" | "older";

/** The calendar day of the local zone as a number, so a day of 23 or 25 hours counts as one. */
const dayOf = (ms: number) => {
  const d = new Date(ms);
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000;
};

/** `week`: the last 7 days with today, without today and yesterday. */
export function dayGroup(at: number, now: number): DayGroup {
  const days = dayOf(now) - dayOf(at);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  return days < 7 ? "week" : "older";
}

/** The hour of today and yesterday, else the date. */
export function conversationTime(at: number, now: number): string {
  const d = new Date(at);
  if (dayOf(now) - dayOf(at) <= 1) return d.toTimeString().slice(0, 5);
  return `${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")}`;
}
