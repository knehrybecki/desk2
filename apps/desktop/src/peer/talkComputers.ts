import { useMemo } from "react";
import type { ComputerChoice } from "@/components/chat/chat.logic";
import { useTr } from "@/dc/useTr";
import { moveDraft } from "./peerCards";
import { usePeers } from "./peers";
import { HERE, OS_NAMES } from "./peerWords";

/**
 * The computers under the message field of Rozmowy. A conversation stays where it is: in an empty one the choice begins
 * it on the other computer, with what was already written, and from one with messages it goes to the Rozmowy there.
 * Undefined: there is only this computer.
 */
export function useTalkComputers(untouched: boolean): ComputerChoice[] | undefined {
  const tr = useTr();
  const { computers, news, talks: { on, link, choose } } = usePeers();
  return useMemo(() => {
    if (!computers.length) return undefined;
    const go = tr(untouched ? "zacznij tę rozmowę tam" : "przejdź do rozmów tam");
    const one = (id: string | null, name: string, own: string, off = false): ComputerChoice => {
      const here = (on?.id ?? null) === id;
      return {
        name, on: here, note: here ? own : off ? tr("Nie odpowiada") : go,
        pick: (draft) => {
          // A path of the other computer must not name a file of this one.
          if (untouched) moveDraft(link ? { ...draft, attachments: link.own(draft.attachments) } : draft);
          choose(id);
        },
      };
    };
    return [one(null, tr(HERE()), tr("lokalnie")), ...computers.map((c) => one(c.id, c.name, OS_NAMES[c.os], news.get(c.id)?.on === false))];
  }, [computers, on, link, news, choose, untouched, tr]);
}
