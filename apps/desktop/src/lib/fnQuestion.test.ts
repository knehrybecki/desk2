import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScreenCapture } from "@desk2/protocol";
import { FN_FINAL_WAIT_MS, FN_GRACE_MS, FnQuestion } from "./fnQuestion";

const shot = { path: "/tmp/s.png" } as ScreenCapture;

function make() {
  const sent: { text: string; shot: ScreenCapture | null }[] = [];
  const q = new FnQuestion({
    send: (text, s) => void sent.push({ text, shot: s }),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
  });
  return { q, sent };
}

describe("FnQuestion", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("keeps a question split by a pause while the key is held", () => {
    const { q, sent } = make();
    q.setShot(q.press(), shot);
    q.final("Co to jest"); // vad closed the segment during the pause, key still down
    q.final("ten błąd na ekranie?");
    q.release();
    vi.advanceTimersByTime(FN_GRACE_MS);
    expect(sent).toEqual([{ text: "Co to jest ten błąd na ekranie?", shot }]);
    expect(q.pending).toBe(false);
  });

  it("collects a final that arrives after the key went up and still joins the earlier ones", () => {
    const { q, sent } = make();
    q.press();
    q.final("Pierwsza część");
    q.release();
    vi.advanceTimersByTime(FN_GRACE_MS - 100);
    q.final("druga część");
    vi.advanceTimersByTime(FN_GRACE_MS - 100);
    expect(sent).toHaveLength(0);
    vi.advanceTimersByTime(200);
    expect(sent.map((s) => s.text)).toEqual(["Pierwsza część druga część"]);
  });

  it("waits for a transcript after release and sends it", () => {
    const { q, sent } = make();
    q.press();
    q.release();
    vi.advanceTimersByTime(5000);
    q.final("późny tekst");
    vi.advanceTimersByTime(FN_GRACE_MS);
    expect(sent.map((s) => s.text)).toEqual(["późny tekst"]);
  });

  it("drops the question when nothing was said", () => {
    const { q, sent } = make();
    q.press();
    q.release();
    vi.advanceTimersByTime(FN_FINAL_WAIT_MS);
    expect(sent).toHaveLength(0);
    expect(q.pending).toBe(false);
    expect(q.final("x")).toBe(false);
  });

  it("ignores a screenshot from an earlier press", () => {
    const { q, sent } = make();
    const old = q.press();
    q.press();
    q.setShot(old, shot);
    q.final("tekst");
    q.release();
    vi.advanceTimersByTime(FN_GRACE_MS);
    expect(sent[0].shot).toBeNull();
  });

  it("drops an untagged late final when a newer hold started while the previous awaited speech (D12)", () => {
    const { q, sent } = make();
    const a = q.press();
    q.setShot(a, { ...shot, path: "/tmp/A.png" });
    q.release();
    const b = q.press();
    q.setShot(b, { ...shot, path: "/tmp/B.png" });
    expect(q.final("late transcript A")).toBe(true);
    q.release();
    vi.advanceTimersByTime(FN_FINAL_WAIT_MS);
    expect(sent).toEqual([]);
  });

  it("routes tagged finals and releases strictly by holdId", () => {
    const { q, sent } = make();
    const shotA = { ...shot, path: "/tmp/A.png" };
    const shotB = { ...shot, path: "/tmp/B.png" };
    q.setShot(q.press(10), shotA);
    expect(q.release(10)).toBe(true);
    q.setShot(q.press(11), shotB);
    expect(q.release(10)).toBe(false); // stale release does not end hold 11
    q.final("late A", 10);
    q.final("fresh B", 11);
    expect(q.release(11)).toBe(true);
    vi.advanceTimersByTime(FN_GRACE_MS);
    expect(sent).toEqual([{ text: "fresh B", shot: shotB }]);
  });

  it("finishes immediately on an empty final after release when nothing was spoken", () => {
    const done = vi.fn();
    const q = new FnQuestion({
      send: vi.fn(),
      onDone: done,
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
    });
    q.press(4);
    expect(q.release(4)).toBe(true);
    expect(q.final("", 4)).toBe(true);
    expect(q.pending).toBe(false);
    expect(done).toHaveBeenCalledOnce();
  });
});
