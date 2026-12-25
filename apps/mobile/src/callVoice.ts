// The phone's voice for a call: the platform speech recognizer (expo-speech-recognition)
// and the platform voice for the reply (expo-speech), both in the language of the app. Kept behind a small
// interface so the call hook and its logic never touch the native modules directly.

export const CALL_LANG = 'pl-PL';
/** The language to hear and to speak for the language of the app. */
export const speechLang = (locale: string) => (locale === 'en' ? 'en-US' : CALL_LANG);

export interface ListenHandlers {
  onInterim(text: string): void;
  onFinal(text: string): void;
  /** `code` is the recognizer's error code (`no-speech`, `not-allowed`, ...). */
  onError(code: string, message: string): void;
  onEnd(): void;
  /** How loud the voice is now, 0 to 1. */
  onLevel?(level: number): void;
}

export interface CallVoice {
  requestPermissions(): Promise<boolean>;
  listen(handlers: ListenHandlers, opts: { speaker: boolean; lang?: string }): void;
  stopListening(): void;
  /** Speaks the pieces one after another; `onDone` fires after the last (or on an error), not after `stopSpeaking`. */
  speak(chunks: string[], onDone: () => void, lang: string): void;
  stopSpeaking(): void;
}

/** Null when the native modules are not in this build (the demo keeps working). */
export function loadCallVoice(): CallVoice | null {
  let Recognition: typeof import('expo-speech-recognition').ExpoSpeechRecognitionModule;
  let Speech: typeof import('expo-speech');
  try {
    // Loaded lazily so a build without the modules still starts.
    Recognition = require('expo-speech-recognition').ExpoSpeechRecognitionModule;
    Speech = require('expo-speech');
  } catch {
    return null;
  }
  if (!Recognition || !Speech) return null;

  let subs: { remove(): void }[] = [];
  const dropListeners = () => {
    subs.forEach((s) => s.remove());
    subs = [];
  };

  return {
    async requestPermissions() {
      try {
        const res = await Recognition.requestPermissionsAsync();
        return res.granted === true;
      } catch {
        return false;
      }
    },

    listen(h, opts) {
      dropListeners();
      subs = [
        Recognition.addListener('result', (e) => {
          const text = e.results[0]?.transcript ?? '';
          if (!text.trim()) return;
          if (e.isFinal) h.onFinal(text);
          else h.onInterim(text);
        }),
        // From -2 to 10; below 0 nothing can be heard.
        Recognition.addListener('volumechange', (e) => h.onLevel?.(Math.min(1, Math.max(0, e.value / 10)))),
        Recognition.addListener('error', (e) => h.onError(e.error, e.message)),
        Recognition.addListener('end', () => {
          dropListeners();
          h.onEnd();
        }),
      ];
      try {
        Recognition.start({
          lang: opts.lang ?? CALL_LANG,
          interimResults: true,
          volumeChangeEventOptions: { enabled: true, intervalMillis: 100 },
          continuous: false,
          addsPunctuation: true,
          // Cancels the agent's own voice picked up by the microphone (barge-in by speaking).
          iosVoiceProcessingEnabled: true,
          iosCategory: {
            category: 'playAndRecord',
            categoryOptions: opts.speaker ? ['defaultToSpeaker', 'allowBluetooth'] : ['allowBluetooth'],
            mode: 'voiceChat',
          },
        });
      } catch (e) {
        dropListeners();
        h.onError('unknown', e instanceof Error ? e.message : String(e));
        h.onEnd();
      }
    },

    stopListening() {
      dropListeners();
      try {
        Recognition.abort();
      } catch {
        // Already stopped.
      }
    },

    speak(chunks, onDone, lang) {
      if (chunks.length === 0) {
        onDone();
        return;
      }
      chunks.forEach((text, i) => {
        const last = i === chunks.length - 1;
        Speech.speak(text, {
          language: lang,
          ...(last ? { onDone, onError: onDone } : { onError: onDone }),
        });
      });
    },

    stopSpeaking() {
      Speech.stop().catch(() => {});
    },
  };
}
