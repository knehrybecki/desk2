import { describe, expect, it } from "vitest";
import { EarlyInput } from "./earlyInput";

describe("keystrokes typed before the shell starts", () => {
  it("holds input until the terminal attaches, then sends it in order, once", () => {
    const sent: string[] = [];
    const q = new EarlyInput((d) => sent.push(d));
    q.write("l");
    q.write("s\r");
    expect(sent).toEqual([]);
    q.ready();
    expect(sent).toEqual(["ls\r"]);
    q.write("x");
    expect(sent).toEqual(["ls\r", "x"]);
    q.ready();
    expect(sent).toEqual(["ls\r", "x"]);
  });
  it("sends straight away when already attached", () => {
    const sent: string[] = [];
    const q = new EarlyInput((d) => sent.push(d));
    q.ready();
    q.write("a");
    expect(sent).toEqual(["a"]);
  });
  it("caps what it keeps and drops the oldest", () => {
    const sent: string[] = [];
    const q = new EarlyInput((d) => sent.push(d), 4);
    q.write("abc");
    q.write("def");
    q.ready();
    expect(sent).toEqual(["cdef"]);
  });
  it("forgets held input when discarded", () => {
    const sent: string[] = [];
    const q = new EarlyInput((d) => sent.push(d));
    q.write("a");
    q.discard();
    q.ready();
    expect(sent).toEqual([]);
  });
});
