import { QueryClient } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { awaitsDot, dotHistoryKey, dotOutgoingKey, readDotPage, sendToDot, withNewest, withOlder, type DotMessage, type DotPage } from "./dotChat";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const msg = (n: number, role = "user"): DotMessage => ({ id: `m${n}`, role, text: `t${n}`, createdAtMs: n });
const page = (from: number, to: number, older: string | null = null): DotPage =>
  ({ messages: Array.from({ length: to - from + 1 }, (_, i) => msg(from + i)), older });
const ids = (p: DotPage) => p.messages.map((m) => m.id).join(" ");

beforeEach(() => invoke.mockReset());

describe("strony rozmowy z Dotem", () => {
  it("nowa strona nie kasuje wczytanych starszych wiadomości", () => {
    const known = withOlder(page(5, 8, "m5"), page(1, 4, "c0"), "m5");
    expect(ids(known)).toBe("m1 m2 m3 m4 m5 m6 m7 m8");
    const next = withNewest(known, page(6, 9, "m6"));
    expect(ids(next)).toBe("m1 m2 m3 m4 m5 m6 m7 m8 m9");
    expect(next.older).toBe("c0");
  });

  it("wiadomość usunięta w ChatGPT znika", () => {
    const next = withNewest(page(1, 5), { messages: [msg(2), msg(3), msg(5)], older: "m2" });
    expect(ids(next)).toBe("m1 m2 m3 m5");
  });

  it("po dłuższej przerwie zaczyna od najnowszej strony zamiast zostawić dziurę", () => {
    expect(withNewest(page(1, 5), page(30, 49, "m30"))).toEqual(page(30, 49, "m30"));
    expect(withNewest(undefined, page(1, 2))).toEqual(page(1, 2));
    expect(withNewest(page(3, 4), page(3, 5, "m3")).older).toBe("m3");
  });

  it("nie krąży w kółko, gdy usługa powtórzy ten sam kursor", () => {
    expect(withOlder(page(5, 6, "m5"), page(5, 6, "m5"), "m5")).toEqual({ ...page(5, 6), older: null });
  });

  it("przyjmuje też samą listę ze starszej aplikacji", async () => {
    invoke.mockResolvedValueOnce([msg(1)]);
    expect(await readDotPage("d", "m9")).toEqual(page(1, 1));
    expect(invoke).toHaveBeenCalledWith("chatgpt_dot_history", { dotId: "d", before: "m9", limit: 20 });
  });

  it("czeka na odpowiedź tylko po świeżej wiadomości człowieka", () => {
    const now = 1_000_000;
    const last = (role: string, ago: number): DotPage => ({ messages: [{ ...msg(1, role), createdAtMs: now - ago }], older: null });
    expect(awaitsDot(last("user", 1_000), now)).toBe(true);
    expect(awaitsDot(last("user", 600_000), now)).toBe(false);
    expect(awaitsDot(last("assistant", 1_000), now)).toBe(false);
    expect(awaitsDot(undefined, now)).toBe(false);
  });
});

describe("wysyłanie do Dota", () => {
  const out = (n: number) => ({ requestId: `r${n}`, text: `t${n}`, createdAtMs: n });

  it("wysyła po kolei, a nieudaną zostawia do ponowienia z tym samym numerem", async () => {
    const qc = new QueryClient();
    const waiting = () => qc.getQueryData<{ requestId: string; error?: string }[]>(dotOutgoingKey("d"))!;
    qc.setQueryData(dotHistoryKey("d"), page(1, 1, "c"));
    invoke.mockRejectedValueOnce("Brak połączenia").mockResolvedValueOnce({ sent: msg(3) });

    const first = sendToDot(qc, "d", out(2));
    const second = sendToDot(qc, "d", out(3));
    expect(waiting().map((m) => m.requestId)).toEqual(["r2", "r3"]);
    await Promise.all([first, second]);
    expect(waiting()).toEqual([{ ...out(2), error: "Brak połączenia" }]);
    expect(ids(qc.getQueryData<DotPage>(dotHistoryKey("d"))!)).toBe("m1 m3");

    invoke.mockResolvedValueOnce({ sent: msg(2) });
    const again = sendToDot(qc, "d", waiting()[0] as ReturnType<typeof out>);
    expect(waiting()).toEqual([{ ...out(2), error: undefined }]);
    await again;
    expect(waiting()).toEqual([]);
    expect(qc.getQueryData<DotPage>(dotHistoryKey("d"))).toEqual({ messages: [msg(1), msg(3), msg(2)], older: "c" });
    expect(invoke.mock.calls.map(([, args]) => args.requestId)).toEqual(["r2", "r3", "r2"]);
  });
});
