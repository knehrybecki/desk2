import { beforeEach, expect, it, vi } from "vitest";
import { Dictation, type Dictated, type HoldState } from "./dictation";

let shown: HoldState | null;
let insert: ReturnType<typeof vi.fn<(text: string, enter: boolean) => Promise<Dictated>>>;
let copied: string[];
let options: { enter: boolean; copy: boolean };
let held: boolean;
let field: "typed" | "password" | "none";
let d: Dictation;
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
  shown = null;
  copied = [];
  options = { enter: true, copy: false };
  held = true;
  field = "none";
  insert = vi.fn(async (_text: string, enter: boolean) => (enter ? "entered" : "typed"));
  d = new Dictation({
    insert: (text, enter) => insert(text, enter),
    deskField: () => field,
    deskEnter: () => {},
    copy: async (text) => void copied.push(text),
    options: () => options,
    typesWhileHeld: () => held,
    show: (state) => (shown = state),
    now: Date.now,
    setTimer: setTimeout,
    clearTimer: (timer) => clearTimeout(timer as number),
  });
});

const speak = () => {
  d.begin("Fn", false, 1);
  d.listening("Fn", false, 1);
};

it("keeps listening through a pause, puts a space between the sentences, and presses Enter once, at the end", async () => {
  speak();
  d.final("Pierwsze zdanie.", false, 1);
  await settle();
  expect(shown).toMatchObject({ phase: "listening", typed: "Pierwsze zdanie." });
  d.release(1);
  d.final("Drugie zdanie.", true, 1);
  await settle();
  expect(insert.mock.calls).toEqual([["Pierwsze zdanie.", false], [" Drugie zdanie.", true]]);
  expect(shown).toMatchObject({ phase: "typed", enter: true });
});

it("presses the missing Enter when nothing was said after the pause", async () => {
  speak();
  d.final("Tylko to.", false, 1);
  d.release(1);
  d.final("", true, 1);
  await settle();
  expect(insert.mock.calls).toEqual([["Tylko to.", false], ["", true]]);
});

it("waits for the end of a held Ctrl, which would turn the letters into shortcuts", async () => {
  held = false;
  speak();
  d.final("Jeden.", false, 1);
  await settle();
  expect(insert).not.toHaveBeenCalled();
  d.release(1);
  d.final("Dwa.", true, 1);
  await settle();
  expect(insert.mock.calls).toEqual([["Jeden. Dwa.", true]]);
});

it("leaves a password alone: nothing in the clipboard and no Enter", async () => {
  options = { enter: true, copy: true };
  insert.mockRejectedValue(new Error("To pole hasła. Desk nic w nim nie wpisuje."));
  speak();
  d.final("tajne", false, 1);
  d.release(1);
  d.final("", true, 1);
  await settle();
  expect(insert).toHaveBeenCalledOnce();
  expect(copied).toEqual([]);
  expect(shown?.phase).toBe("password");
});

it("keeps words that no window took, and then presses no Enter", async () => {
  insert.mockRejectedValueOnce(new Error("Aktywne okno się zmieniło."));
  speak();
  d.final("Ważne zdanie.", false, 1);
  d.release(1);
  d.final("", true, 1);
  await settle();
  expect(insert).toHaveBeenCalledOnce();
  expect(copied).toEqual(["Ważne zdanie."]);
  expect(shown?.phase).toBe("copied");
});

it("does not say that the text is in the clipboard when it is not", async () => {
  field = "none";
  insert.mockResolvedValue("desk");
  const broken = new Dictation({ ...(d as unknown as { deps: ConstructorParameters<typeof Dictation>[0] }).deps, copy: () => Promise.reject(new Error("brak")) });
  broken.final("Ważne zdanie.", true, 1);
  await settle();
  expect(shown?.phase).toBe("failed");
});

it("shows nothing for a key let go before the microphone was on, and types nothing after Desk was locked", async () => {
  d.begin("Fn", false, 1);
  d.release(1);
  await vi.advanceTimersByTimeAsync(1000);
  expect(shown).toBeNull();
  speak();
  d.drop();
  d.final("po blokadzie", true, 1);
  await settle();
  expect(shown).toBeNull();
});

it("keeps the offer to recognize again when the empty end of the recording comes", async () => {
  speak();
  d.release(1);
  d.error("Nie dosłyszałem", { id: 1, retryable: true });
  d.final("", true, 1);
  await settle();
  expect(shown?.phase).toBe("unheard");
  d.retry();
  d.final("Teraz słychać.", true, 1);
  await settle();
  expect(shown).toMatchObject({ phase: "typed", typed: "Teraz słychać." });
});
