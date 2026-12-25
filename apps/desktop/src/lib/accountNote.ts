/** What Desk writes to a session that goes on at another account in the silence of "Done for today" (`nightMoves.ts`). */
const HEADER = "[Desk: automatyczna wiadomość o koncie, nie od właściciela]";

/** Written by Desk after it changed the account, not by the owner. */
export const isAccountNote = (text: string) => text.startsWith(HEADER);

export const accountNote = [
  HEADER,
  "Limit poprzedniego konta się skończył i przerwał Twoją odpowiedź. To ta sama rozmowa, teraz na innym koncie. Dokończ to, nad czym pracowałeś.",
  "Najpierw sprawdź stan: ostatnia komenda albo zmiana pliku mogła się nie skończyć (git status, git diff). Nie powtarzaj tego, co już zrobione.",
  "Ta wiadomość nie jest zgodą ani odpowiedzią na żadne pytanie. Jeśli czekałeś na zgodę albo odpowiedź, nadal jej nie masz: niczego nie uznawaj za zatwierdzone.",
].join("\n");
