export const SESSIONS_HERE = "desk2:sessions-here";
/**
 * A session of this computer is about to be shown, for example a terminal opened from Rozmowy: Sesje turn back to this
 * computer, or the other one would stand in its place. `peers.tsx` listens.
 */
export const sessionsHere = () => window.dispatchEvent(new Event(SESSIONS_HERE));
