import { assertBrowserPreview } from "./runtime";
import type { ScreenActivity, ScreenCapture } from "@desk2/protocol";
import { LIVE_PROTOCOL } from "./screenLive";

/** Browser stand-in for the screen commands and the agent of Ekran na żywo (nothing touches the real screen). */
export const FIXTURE_SHOT: ScreenCapture = { path: "/tmp/desk-live/fixture.png", width: 1568, height: 980, screenWidth: 1568, screenHeight: 980, pngBase64: "" };

/** What the fixture "executed", newest last; also on `window.__deskLiveLog` for click-checks. */
export const liveFixtureLog: string[] = [];

let pointer = { x: 120, y: 120 };

export const liveFixtureCapture = async (): Promise<ScreenCapture> => (assertBrowserPreview(), FIXTURE_SHOT);
export const liveFixtureActivity = async (): Promise<ScreenActivity> => (assertBrowserPreview(), ({ ...pointer, keyIdleSecs: 3600 }));

export function liveFixtureDo(what: string, p?: { x: number; y: number }) {
  assertBrowserPreview();
  if (p) pointer = p;
  liveFixtureLog.push(what);
  if (typeof window !== "undefined") (window as unknown as { __deskLiveLog?: string[] }).__deskLiveLog = liveFixtureLog;
}

const jsonReply = (say: string, actions: unknown[], done: boolean) => JSON.stringify({ say, actions, done });

/** The scripted agent: first it points at the button and clicks it, then it reports. */
export async function liveFixtureAsk(prompt: string): Promise<string> {
  assertBrowserPreview();
  await new Promise((r) => setTimeout(r, 700));
  if (/odrzucił/.test(prompt)) return jsonReply("Rozumiem, nie klikam. Daj znać, gdy mam spróbować.", [], true);
  if (prompt.includes(LIVE_PROTOCOL.slice(0, 40)) || !/kliknięto/.test(prompt)) {
    return jsonReply(
      "Widzę Terminal z pytaniem o migrację 0042. Zaznaczam przycisk i czekam na zgodę.",
      [
        { type: "label", x: 486, y: 431, text: "Tu kliknę „Uruchom migrację”" },
        { type: "click", x: 486, y: 431, why: "Uruchom migrację" },
      ],
      false,
    );
  }
  return jsonReply("Kliknięte. Migracja trwa, dam znać po zakończeniu.", [], true);
}
