// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { holdStage, pageArea } from "./pageStage";
import { layersOver, visibleBox } from "./floaters";

const invoke = vi.hoisted(() => vi.fn(async (_command: string, _args: any) => undefined));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

/** happy-dom lays nothing out: `data-box="left top right bottom"` is the place of an element. */
const rect = (el: Element) => {
  const [left = 0, top = 0, right = 0, bottom = 0] = (el.getAttribute("data-box") ?? "").split(" ").filter(Boolean).map(Number);
  return { left, top, right, bottom, x: left, y: top, width: right - left, height: bottom - top } as DOMRect;
};
const PAGE = { x: 700, y: 90, width: 500, height: 700 };
const desk = (over: string, stage = "") => {
  document.body.innerHTML = `<div id="screen"><main data-box="0 0 700 800">chat</main>
    <aside data-box="700 0 1200 800"><header data-box="700 0 1200 90"><button>✕</button></header>
    <div id="stage" data-box="700 90 1200 790" style="${stage}"></div></aside></div>${over}`;
};
const stage = () => document.getElementById("stage")!;
const area = () => {
  const box = visibleBox(stage());
  return box && pageArea(box, layersOver(stage(), box, document.querySelectorAll("*")));
};
/** Everything a designer may call a layer, without any class or role. */
const layer = (box: string, style = "position:fixed;z-index:50;background:#222", inside = "") => `<div data-box="${box}" style="${style}">${inside}</div>`;

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000 });
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) { return rect(this); });
  Object.assign(window, { innerWidth: 1200, innerHeight: 800 });
  invoke.mockClear();
});
afterEach(() => {
  Object.defineProperty(document, "hidden", { value: false, configurable: true });
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("the place of a native page", () => {
  it("is the stage while nothing is over it", () => {
    desk(layer("100 100 400 300"));
    expect(area()).toEqual(PAGE);
  });

  it("goes under a layer nobody told it about", () => {
    desk(layer("600 200 1100 600"));
    expect(area()).toBeNull();
  });

  it("makes room for an unknown card at the edge", () => {
    desk(layer("740 16 1184 190"));
    expect(area()).toEqual({ x: 700, y: 198, width: 500, height: 592 });
  });

  it("always makes room for cards and toasts, also for many of them", () => {
    desk(`<div data-top-right-stack style="position:fixed;z-index:80">${layer("740 16 1184 190", "background:#222")}${layer("740 200 1184 520", "background:#222")}</div>`);
    expect(area()).toEqual({ x: 700, y: 528, width: 500, height: 262 });
    desk(`<div class="toast-stack" style="position:fixed">${layer("900 720 1184 760", "background:#222")}</div>`);
    expect(area()).toEqual({ x: 700, y: 90, width: 500, height: 622 });
  });

  it("goes under every menu and dialog, however small", () => {
    for (const role of ["dialog", "alertdialog", "menu", "listbox"]) {
      desk(`<div role="${role}" data-box="1000 80 1190 200" style="position:absolute;background:#222"></div>`);
      expect(area(), role).toBeNull();
    }
  });

  it("sees a layer by what it paints", () => {
    const over = "600 200 1100 600";
    const seen = ["background:rgba(0,0,0,0.5)", "background-image:url(a.png)", "border:1px solid #fff", "box-shadow:0 2px 9px #000"];
    for (const paint of seen) {
      desk(layer(over, `position:fixed;${paint}`));
      expect(area(), paint).toBeNull();
    }
    desk(layer(over, "position:fixed", "text only"));
    expect(area(), "text").toBeNull();
    desk(layer("0 0 1200 800", "position:fixed", `<div data-box="${over}" style="background:#222"></div>`));
    expect(area(), "inside an invisible wrapper").toBeNull();
    desk(`<div style="position:fixed"><div data-box="${over}" style="background:#222"></div></div>`);
    expect(area(), "inside a wrapper without a size").toBeNull();
    for (const unseen of ["", "visibility:hidden;background:#222", "opacity:0;background:#222", "display:none;background:#222"]) {
      desk(layer(over, `position:fixed;${unseen}`));
      expect(area(), unseen || "nothing painted").toEqual(PAGE);
    }
  });

  it("does not mind what lies under the pane", () => {
    const over = "600 200 1100 600";
    desk(layer(over, "position:absolute;z-index:-1;background:#222"));
    expect(area()).toEqual(PAGE);
    desk("");
    document.getElementById("screen")!.insertAdjacentHTML("afterbegin", layer(over, "position:absolute;background:#222"));
    document.querySelector("aside")!.setAttribute("style", "position:relative");
    expect(area(), "before the pane").toEqual(PAGE);
    document.querySelector<HTMLElement>("#screen > div")!.style.zIndex = "1";
    expect(area(), "raised over the pane").toBeNull();
    document.querySelector("aside")!.setAttribute("style", "position:relative;z-index:2");
    expect(area(), "the pane is raised higher").toEqual(PAGE);
  });

  it("compares the layers inside a stacking context only with one another", () => {
    desk("");
    const screen = document.getElementById("screen")!;
    screen.setAttribute("style", "position:relative;z-index:1");
    screen.insertAdjacentHTML("beforebegin", `<div style="position:relative;z-index:0">${layer("600 200 1100 600", "position:absolute;z-index:999;background:#222")}</div>`);
    expect(area()).toEqual(PAGE);
  });

  it("takes a layer only as far as it is seen", () => {
    const row = `<div data-box="600 200 1100 600" style="position:relative;background:#222"></div>`;
    desk(`<div data-box="0 0 700 800" style="overflow:auto;position:relative;z-index:3">${row}</div>`);
    expect(area(), "a row cut by its list").toEqual(PAGE);
    desk(`<div data-box="0 0 700 800" style="overflow:auto">${row.replace("relative", "fixed")}</div>`);
    expect(area(), "a fixed layer leaves the list").toBeNull();
  });

  it("lets a resizer touch the page", () => {
    desk(layer("696 0 704 800"));
    expect(area()).toEqual(PAGE);
  });

  it("is never outside the window or the pane, and nowhere without room", () => {
    desk("");
    stage().setAttribute("data-box", "700 90 1500 1400");
    expect(area()).toEqual({ x: 700, y: 90, width: 500, height: 710 });
    document.querySelector("aside")!.setAttribute("style", "overflow:hidden");
    document.querySelector("aside")!.setAttribute("data-box", "700 0 1000 500");
    expect(area()).toEqual({ x: 700, y: 90, width: 300, height: 410 });
    for (const small of ["700 90 760 790", "700 90 1200 150", "0 0 0 0"]) {
      desk("");
      stage().setAttribute("data-box", small);
      expect(area(), small).toBeNull();
    }
    desk("", "visibility:hidden");
    expect(area()).toBeNull();
  });
});

describe("speaking for a native page", () => {
  /** How often a style or a box was read. A spy would keep every answer. */
  const countReads = () => {
    const reads = { n: 0 };
    const style = globalThis.getComputedStyle;
    vi.stubGlobal("getComputedStyle", (el: Element) => {
      reads.n += 1;
      return style(el);
    });
    vi.mocked(Element.prototype.getBoundingClientRect).mockRestore();
    const box = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function (this: Element) {
      reads.n += 1;
      return rect(this);
    };
    return { reads, stop: () => { Element.prototype.getBoundingClientRect = box; vi.unstubAllGlobals(); } };
  };
  const words = () => invoke.mock.calls.filter(([command]) => command === "native_place").map(([, args]) => args.word);
  const last = () => words().at(-1);
  const frames = () => vi.advanceTimersByTimeAsync(60);

  it("says the place at once and repeats it every second", async () => {
    desk("");
    const stop = holdStage("browser", stage);
    expect(words()).toEqual([{ surface: "browser", owner: expect.any(Number), turn: 1, area: PAGE, view: [1200, 800], last: false }]);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(words().map((w) => w.turn)).toEqual([1, 2, 3, 4]);
    stop();
  });

  it("hides the page as soon as a layer opens and brings it back after", async () => {
    desk("");
    const stop = holdStage("browser", stage);
    document.body.insertAdjacentHTML("beforeend", layer("600 200 1100 600"));
    await frames();
    expect(last().area).toBeNull();
    document.body.lastElementChild!.remove();
    await frames();
    expect(last().area).toEqual(PAGE);
    stop();
  });

  it("notices an element that becomes a layer without a new node", async () => {
    desk(`<div id="late" data-box="600 200 1100 600" style="background:#222"></div>`);
    const stop = holdStage("browser", stage);
    expect(last().area).toEqual(PAGE);
    document.getElementById("late")!.style.position = "fixed";
    await frames();
    expect(last().area).toBeNull();
    stop();
  });

  it("ends with a last word, and a later pane has a greater number", async () => {
    desk("");
    const first = holdStage("browser", stage);
    first();
    expect(last()).toMatchObject({ area: null, last: true });
    const { owner, turn } = last();
    expect(turn).toBe(2);
    const count = words().length;
    document.body.insertAdjacentHTML("beforeend", layer("600 200 1100 600"));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(words()).toHaveLength(count);
    const second = holdStage("browser", stage);
    expect(last().owner).toBeGreaterThan(owner);
    second();
  });

  it("gives no place when the pane is gone or cannot be measured", async () => {
    desk("");
    let find: () => Element | null = stage;
    const stop = holdStage("preview", () => find());
    find = () => null;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(last().area).toBeNull();
    const quiet = words().length;
    await vi.advanceTimersByTimeAsync(3_000);
    expect(words(), "nothing to repeat").toHaveLength(quiet);
    find = stage;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(last().area).toEqual(PAGE);
    vi.spyOn(console, "error").mockImplementation(() => {});
    find = () => { throw new Error("broken"); };
    await vi.advanceTimersByTimeAsync(1_000);
    expect(last().area).toBeNull();
    stop();
  });

  it("follows the window at once, also when it draws no frames", () => {
    desk("");
    const stop = holdStage("browser", stage);
    vi.stubGlobal("requestAnimationFrame", () => 1);
    Object.assign(window, { innerWidth: 1000 });
    window.dispatchEvent(new Event("resize"));
    expect(last()).toMatchObject({ area: { x: 700, y: 90, width: 300, height: 700 }, view: [1000, 800] });
    stop();
    vi.unstubAllGlobals();
  });

  it("does not measure on every frame when chat text streams and spinners turn", async () => {
    desk("");
    const main = document.querySelector("main")!;
    main.setAttribute("style", "overflow:auto");
    main.innerHTML = `<div class="cx-talk" data-box="0 0 700 800" style="position:relative">
      <div id="stream" data-box="10 20 680 700"></div>
      <span id="spinner" data-box="10 720 26 736" style="display:inline-block;animation:spin 0.9s linear infinite"></span>
      <button id="btn" data-box="40 720 120 736" style="transition:background-color 0.15s ease">ok</button>
    </div>`;
    let measures = 0;
    const stop = holdStage("browser", () => {
      measures += 1;
      return stage();
    });
    await vi.advanceTimersByTimeAsync(100);
    measures = 0;
    const beforeWords = words().length;

    const stream = document.getElementById("stream")!;
    const spinner = document.getElementById("spinner")!;
    const btn = document.getElementById("btn")!;
    for (let t = 0; t < 3_000; t += 32) {
      const span = document.createElement("span");
      span.textContent = `word ${t} `;
      stream.appendChild(span);
      main.dispatchEvent(new Event("scroll"));
      if (t % 192 === 0) {
        spinner.dispatchEvent(new Event("animationstart", { bubbles: true }));
        btn.dispatchEvent(new Event("transitionrun", { bubbles: true }));
      }
      await vi.advanceTimersByTimeAsync(32);
    }

    // Only the 1 s beat measures while nothing touches the stage; visible page still speaks every second.
    expect(measures).toBeLessThanOrEqual(4);
    expect(words().length - beforeWords).toBeGreaterThanOrEqual(3);
    stop();
  });

  it("rests while nothing changes, and still speaks for the page", async () => {
    desk(`<span class="face" data-box="10 720 26 736" style="position:relative;animation:look 5s ease infinite"></span>${layer("100 100 400 300")}`);
    const stop = holdStage("browser", stage);
    await vi.advanceTimersByTimeAsync(2_000);
    const { reads, stop: stopCounting } = countReads();
    const before = words().length;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(reads.n, "only the box of the stage, once a second").toBeLessThanOrEqual(30);
    expect(words().length - before).toBe(30);
    // A change wakes it.
    document.body.insertAdjacentHTML("beforeend", layer("600 200 1100 600"));
    await frames();
    expect(last().area).toBeNull();
    stop();
    stopCounting();
  });

  it("reads no style inside an event, and judges each element once in a frame", async () => {
    const faces = Array.from({ length: 10 }, () => `<i data-box="10 20 30 40" style="position:relative;animation:look 5s infinite"><b data-box="10 20 30 40"></b></i>`).join("");
    desk(`<section data-box="0 0 700 800" style="position:relative">${faces}</section>`);
    let measures = 0;
    const stop = holdStage("browser", () => {
      measures += 1;
      return stage();
    });
    await vi.advanceTimersByTimeAsync(1_100);
    measures = 0;
    const { reads, stop: stopCounting } = countReads();
    for (let i = 0; i < 5; i += 1) {
      for (const el of document.querySelectorAll("section i, section b")) {
        for (const type of ["animationstart", "transitionrun", "transitionend", "scroll"]) el.dispatchEvent(new Event(type, { bubbles: true }));
      }
    }
    expect(reads.n).toBe(0);
    await vi.advanceTimersByTimeAsync(20);
    expect(reads.n, "400 events, 20 elements").toBeLessThan(120);
    expect(measures, "none of them is near the page").toBe(0);

    // The mouse on its way over the window.
    for (let t = 0; t < 960; t += 16) {
      document.querySelector("section i")!.dispatchEvent(new Event("pointerover", { bubbles: true }));
      await vi.advanceTimersByTimeAsync(16);
    }
    expect(measures).toBeLessThanOrEqual(10);
    stop();
    stopCounting();
  });

  it("stops measuring while Desk's window is hidden and catches up as soon as it is shown", async () => {
    desk("");
    let measures = 0;
    const stop = holdStage("browser", () => {
      measures += 1;
      return stage();
    });
    await frames();
    Object.defineProperty(document, "hidden", { value: true, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    measures = 0;

    // Stream text, animate, and let several beats pass while hidden.
    const main = document.querySelector("main")!;
    const beforeWords = words().length;
    for (let i = 0; i < 5; i += 1) {
      const span = document.createElement("span");
      span.textContent = `hidden ${i}`;
      main.appendChild(span);
      await vi.advanceTimersByTimeAsync(1_000);
    }
    expect(measures).toBe(0);
    // stage.rs hides, and so stops, a page nobody speaks for in 4 s.
    expect(words().length - beforeWords).toBeGreaterThanOrEqual(4);
    expect(last().area).toEqual(PAGE);

    // A dialog opened while hidden must hide the page the moment the window becomes visible.
    document.body.insertAdjacentHTML("beforeend", layer("600 200 1100 600"));
    expect(measures).toBe(0);

    Object.defineProperty(document, "hidden", { value: false, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(measures).toBeGreaterThanOrEqual(1);
    expect(last().area).toBeNull();
    stop();
  });

  it("still reacts at once to a card added inside an empty notice stack or a revealed dialog wrapper", async () => {
    desk(`<div id="stack" data-top-right-stack style="position:fixed;z-index:80"></div>
      <div id="wrap" style="display:none"><div role="dialog" data-box="600 200 1100 600" style="position:fixed;z-index:90;background:#222"></div></div>`);
    const stop = holdStage("browser", stage);
    expect(last().area).toEqual(PAGE);

    document.getElementById("stack")!.insertAdjacentHTML("beforeend", layer("740 16 1184 190", "background:#222"));
    await frames();
    expect(last().area).toEqual({ x: 700, y: 198, width: 500, height: 592 });

    document.getElementById("wrap")!.style.display = "block";
    await frames();
    expect(last().area).toBeNull();

    document.getElementById("wrap")!.style.display = "none";
    await frames();
    expect(last().area).toEqual({ x: 700, y: 198, width: 500, height: 592 });
    stop();
  });

  it("still follows a finite animation on a layer over the stage, but ignores endless animations", async () => {
    desk(`<div id="drawer" data-box="1200 90 1600 790" style="position:fixed;z-index:80;background:#222;animation:slide 0.2s ease-out"></div>
      <div id="pulse" data-box="740 16 1184 190" style="position:fixed;z-index:80;animation:pulse 1.5s ease-in-out infinite"></div>`);
    let measures = 0;
    const stop = holdStage("browser", () => {
      measures += 1;
      return stage();
    });
    await frames();
    measures = 0;

    // Endless animation on a fixed element does not trigger per-frame measuring.
    document.getElementById("pulse")!.dispatchEvent(new Event("animationstart", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(300);
    expect(measures).toBe(0);

    // Finite animation on a sliding layer keeps following it across frames until it settles.
    const drawer = document.getElementById("drawer")!;
    drawer.dispatchEvent(new Event("animationstart", { bubbles: true }));
    await frames();
    drawer.setAttribute("data-box", "800 90 1200 790");
    await frames();
    expect(last().area).toBeNull();
    expect(measures).toBeGreaterThanOrEqual(2);
    stop();
  });
});
