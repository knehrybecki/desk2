// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { attachFiles, imageExt, insertMark, pastedFiles, preparePicked, previewOf, renumberMarks } from "./attachments";

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0];
const png = (name = "image.png", size = PNG.length) => new File([Uint8Array.from(PNG), new Uint8Array(size - PNG.length)], name, { type: "image/png" });
const clipboard = (files: File[], text = "") => ({ files: files as unknown as FileList, getData: () => text });
const context = (patch = {}) => ({ cwd: "/work/app", keep: vi.fn(async () => "/desk/pasted/1.png"), terminal: false, ...patch });

/** The size the browser says the image has, and the encodings it was asked for. */
let size = { width: 800, height: 600 };
let encoded: { type: string; width: number }[] = [];
let encodedBytes = 1000;

beforeEach(() => {
  size = { width: 800, height: 600 };
  encoded = [];
  encodedBytes = 1000;
  vi.stubGlobal("createImageBitmap", async (blob: Blob) => {
    if (!imageExt(new Uint8Array(await blob.slice(0, 12).arrayBuffer()))) throw new Error("not an image");
    return { ...size, close: () => {} };
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ fillRect() {}, drawImage() {} } as never);
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/jpeg;base64,small");
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (this: HTMLCanvasElement, done, type) {
    encoded.push({ type: type!, width: this.width });
    done(new Blob([new Uint8Array(encodedBytes)], { type }));
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("what a paste means", () => {
  it("attaches a screenshot, a copied image and copied files", () => {
    const shot = png();
    expect(pastedFiles(clipboard([shot]))).toEqual([shot]);
    expect(pastedFiles(clipboard([shot], "https://example.com/a.png"))).toEqual([shot]);
    const doc = new File(["x"], "umowa.pdf");
    expect(pastedFiles(clipboard([doc], "umowa.pdf"))).toEqual([doc]);
  });
  it("leaves text alone, also when Office adds its picture", () => {
    expect(pastedFiles(clipboard([], "tekst"))).toEqual([]);
    expect(pastedFiles(clipboard([png()], "Kwota\t120\nRazem\t240"))).toEqual([]);
    expect(pastedFiles(null)).toEqual([]);
  });
});

describe("attaching files", () => {
  it("saves a pasted screenshot and sends its bytes with a small picture", async () => {
    const ctx = context();
    const { attachments, refused } = await attachFiles([png()], [], ctx);
    expect(attachments).toEqual([{ path: "/desk/pasted/1.png", external: true, image: btoa(String.fromCharCode(...PNG)) }]);
    expect(ctx.keep).toHaveBeenCalledOnce();
    expect(previewOf("/desk/pasted/1.png")).toBe("data:image/jpeg;base64,small");
    expect(refused).toEqual([]);
    expect(encoded).toEqual([]);
  });
  it("keeps a screenshot working in an app that cannot save it, except in a terminal chat", async () => {
    const keep = vi.fn(async () => { throw new Error("command not found"); });
    const first = await attachFiles([png()], [], context({ keep }));
    const second = await attachFiles([png()], [], context({ keep }));
    expect(first.attachments[0].path).toMatch(/\.png$/);
    expect(first.attachments[0].path).not.toBe(second.attachments[0].path);
    expect(await attachFiles([png()], [], context({ keep, terminal: true }))).toEqual({ attachments: [], refused: ["image.png"] });
  });
  it("uses the path from the system and says which files lie outside the project", async () => {
    const files = [png("a.png"), new File(["x"], "b.pdf")];
    const { attachments } = await attachFiles(files, ["/work/app/a.png", "/work/app-old/b.pdf"], context());
    expect(attachments.map((a) => [a.path, a.external, a.image !== null])).toEqual([["/work/app/a.png", false, true], ["/work/app-old/b.pdf", true, false]]);
  });
  it("attaches folders by path and refuses a file nobody can point at", async () => {
    const { attachments, refused } = await attachFiles([new File(["x"], "notatki.txt")], ["/x/zdjecia", "/x/faktury"], context());
    expect(attachments.map((a) => a.path)).toEqual(["/x/zdjecia", "/x/faktury"]);
    expect(refused).toEqual(["notatki.txt"]);
  });
  it("makes a large screenshot smaller", async () => {
    size = { width: 3456, height: 2234 };
    const { attachments } = await attachFiles([png()], [], context());
    expect(encoded).toEqual([{ type: "image/png", width: 2000 }]);
    expect(atob(attachments[0].image!)).toHaveLength(1000);
  });
  it("gives up on an image that stays too large, but keeps a file that has a path", async () => {
    encodedBytes = 5 * 1024 * 1024;
    size = { width: 9000, height: 9000 };
    expect(await attachFiles([png()], [], context())).toEqual({ attachments: [], refused: ["image.png"] });
    expect((await attachFiles([png("plan.png")], ["/work/app/plan.png"], context())).attachments).toEqual([{ path: "/work/app/plan.png", external: false, image: null }]);
  });
  it("shows images chosen in the file dialog too", async () => {
    const image = btoa(String.fromCharCode(...PNG));
    const picked = [{ path: "/x/logo.png", external: true, image }, { path: "/x/a.txt", external: true, image: null }];
    expect(await preparePicked(picked)).toEqual(picked);
    expect(previewOf("/x/logo.png")).toBeTruthy();
    expect(await preparePicked([{ path: "/x/uszkodzony.png", external: true, image: btoa("nic") }])).toEqual([{ path: "/x/uszkodzony.png", external: true, image: null }]);
  });
});

describe("image marks in the text", () => {
  it("stands as a word of its own at the cursor", () => {
    expect(insertMark("", 0, 0, "[Obraz #1]")).toEqual({ text: "[Obraz #1] ", caret: 11 });
    expect(insertMark("popraw to", 6, 6, "[Obraz #1]")).toEqual({ text: "popraw [Obraz #1] to", caret: 17 });
    expect(insertMark("popraw TO", 7, 9, "[Obraz #1]")).toEqual({ text: "popraw [Obraz #1] ", caret: 18 });
  });
  it("keeps the numbers right when an image goes away or others come first", () => {
    const text = "[Obraz #1] jak [Obraz #2], nie [Image #3]";
    expect(renumberMarks(text, (n) => (n === 1 ? null : n - 1))).toBe("jak [Obraz #1], nie [Image #2]");
    expect(renumberMarks(text, (n) => n + 2)).toBe("[Obraz #3] jak [Obraz #4], nie [Image #5]");
  });
});
