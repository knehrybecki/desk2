import { useCallback, useRef } from "react";
import { useTr } from "@/dc/useTr";
import { api } from "@/lib/api";
import { sayEvening, type EveningWords } from "@/lib/eveningWords";
import { resolveTtsEngineForAgent } from "@/lib/voiceDefaults";
import { useChatsCore } from "./chats";
import { useEvening } from "./evening";

/** The same function for as long as the component lives. */
export function useEveningWords(): EveningWords {
  const evening = useEvening();
  const { phone } = useChatsCore();
  const tr = useTr();
  const desk = useRef<Parameters<typeof sayEvening>[1] | null>(null);
  desk.current = evening ? { ...evening, works: () => phone.working(), tr } : null;
  return useCallback((text) => desk.current && sayEvening(text, desk.current), []);
}

/** For an answer outside of the bar and of a conversation. */
export async function speakAnswer(text: string): Promise<void> {
  const engine = resolveTtsEngineForAgent("claude");
  if (engine) await api.voiceSpeak(text, engine);
}
