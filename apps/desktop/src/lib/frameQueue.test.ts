import { describe, expect, it } from "vitest";
import { FrameQueue } from "./frameQueue";

describe("FrameQueue", () => {
  const setup = (cost: number) => {
    const frames: (() => void)[] = [];
    const done: string[] = [];
    let time = 0;
    const queue = new FrameQueue((run) => void frames.push(run), () => time);
    const add = (key: string) => queue.add(key, () => { time += cost; done.push(key); });
    return { queue, done, add, frame: () => frames.shift()?.(), waiting: () => frames.length };
  };

  it("runs a single job at once and spreads a burst over frames", () => {
    const { done, add, frame } = setup(5);
    ["a", "b", "c", "d"].forEach(add);
    expect(done).toEqual(["a"]);
    frame();
    expect(done).toEqual(["a", "b", "c"]);
    frame();
    expect(done).toEqual(["a", "b", "c", "d"]);
  });

  it("puts one key first, forgets a dropped one and stops when there is nothing to do", () => {
    const { queue, done, add, frame, waiting } = setup(20);
    ["a", "b", "c", "d"].forEach(add);
    queue.hurry("d");
    queue.drop("b");
    frame();
    frame();
    expect(done).toEqual(["a", "d", "c"]);
    frame();
    expect(waiting()).toBe(0);
  });
});
