/** What Desk writes to the conversations that an update interrupted (`updateResume.ts`). */
const HEADER = "[Desk: automatyczna wiadomość po aktualizacji, nie od właściciela]";

/** Written by Desk after an update, not by the owner. */
export const isUpdateNote = (text: string) => text.startsWith(HEADER);

/** For leads and the sessions that write to them. */
export const NEW_ADDRESSES = "Po aktualizacji sesje mają nowe adresy (uds:…), więc zapisane wcześniej już nie działają. Aktualny adres weź z ListAgents albo z ostatniej wiadomości tej sesji. Slugi sesji się nie zmieniły: send_task, read_conversation i list_sessions działają jak dotąd.";

export interface Interrupted {
  version: string;
  /** What it waited for the owner with: a question or a request. */
  asked?: string | null;
  /** The last message, when the agent had said nothing about it yet. */
  unread?: { text: string; attachments: string[] } | null;
  /** A lead: how its sessions came through the update, one line each. */
  children?: string[];
}

export function updateNote({ version, asked, unread, children }: Interrupted): string {
  return [
    HEADER,
    `Aktualizacja Deska do ${version} przerwała Twoją odpowiedź. To ta sama rozmowa, z tymi samymi ustawieniami. Dokończ to, nad czym pracowałeś.`,
    "Najpierw sprawdź stan: ostatnia komenda albo zmiana pliku mogła się nie skończyć (git status, git diff), a Twoje procesy w tle mogły zginąć. Nie powtarzaj tego, co już zrobione.",
    asked
      ? `Czekałeś na odpowiedź właściciela: ${JSON.stringify(asked)}. Nie dostałeś jej. Zapytaj jeszcze raz i niczego nie uznawaj za zatwierdzone.`
      : "Jeśli czekałeś na zgodę albo odpowiedź, nie dostałeś jej: zapytaj jeszcze raz i niczego nie uznawaj za zatwierdzone.",
    NEW_ADDRESSES,
    ...(children?.length ? ["Twoje podsesje, które ta aktualizacja przerwała:", ...children.map((c) => `- ${c}`), "O końcu ich pracy Desk napisze Ci jak zwykle."] : []),
    ...(unread ? ["Ostatnia wiadomość, na którą jeszcze nie odpowiedziałeś:", unread.text, ...(unread.attachments.length ? [`Załączniki: ${unread.attachments.join(", ")}`] : [])] : []),
  ].join("\n");
}
