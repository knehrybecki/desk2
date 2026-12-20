import { describe, expect, it } from "vitest";
import {
  defaultDropShell,
  formatDroppedPaths,
  hasFileDrag,
  isDropPathSupported,
  prepareDroppedPaths,
  quoteDroppedPath,
  resolveDroppedPaths,
} from "./dropPath";

describe("dropPath helpers", () => {
  it("quotes POSIX paths with single quotes and never appends a newline", () => {
    expect(quoteDroppedPath("/Users/adam/report.csv", "posix")).toBe("/Users/adam/report.csv");
    expect(quoteDroppedPath("/Users/adam/my file.png", "posix")).toBe("'/Users/adam/my file.png'");
    expect(quoteDroppedPath("/tmp/it's.txt", "posix")).toBe("'/tmp/it'\\''s.txt'");
    expect(quoteDroppedPath("/tmp/$(id);ls", "posix")).toBe("'/tmp/$(id);ls'");

    const formatted = formatDroppedPaths(["/a/one.ts", "/b/two files.ts"], false);
    expect(formatted).toBe("/a/one.ts '/b/two files.ts' ");
    expect(formatted).not.toMatch(/[\r\n]/);
  });

  it("rejects control characters including C0/DEL and C1 on every shell", () => {
    for (const shell of ["posix", "powershell", "cmd"] as const) {
      for (const bad of [
        "/tmp/a\nb",
        "/tmp/a\rb",
        "/tmp/a\r\nb",
        "/tmp/a\x00b",
        "/tmp/a\x03b",
        "/tmp/\x1b[200~rm -rf /",
        "/tmp/a\x7fb",
        "/tmp/a\tb",
        "/tmp/a\u0080b",
        "/tmp/a\u0085b",
        "/tmp/\u009b200~rm -rf /",
        "/tmp/\u009d52;c;ZXZpbA==\x07",
        "/tmp/a\u009fb",
        "leading\n/tmp/file",
        "/tmp/file\r",
      ]) {
        expect(() => quoteDroppedPath(bad, shell), `${shell}:${JSON.stringify(bad)}`).toThrow();
      }
      const res = prepareDroppedPaths(["/safe/ok.txt", "/bad\nfile.txt", "/also\x1b.txt", "/c1\u009b.txt"], shell);
      expect(res.quoted).toEqual(["/safe/ok.txt"]);
      expect(res.rejected).toEqual(["/bad\nfile.txt", "/also\x1b.txt", "/c1\u009b.txt"]);
      expect(res.text).toBe("/safe/ok.txt ");
    }
  });

  it("rejects PowerShell typographic single quotes that act as string delimiters", () => {
    const exact = "C:\\x\u2019 ; calc #.txt";
    expect(() => quoteDroppedPath(exact, "powershell")).toThrow();
    expect(prepareDroppedPaths([exact, "C:\\ok.txt"], "powershell")).toEqual({
      text: "C:\\ok.txt ",
      quoted: ["C:\\ok.txt"],
      rejected: [exact],
    });
    for (const ch of ["\u2018", "\u2019", "\u201a", "\u201b"]) {
      const bad = `C:\\x${ch} ; calc #.txt`;
      expect(() => quoteDroppedPath(bad, "powershell"), JSON.stringify(bad)).toThrow();
    }
  });

  it("quotes Windows PowerShell paths with single quotes and '' doubling", () => {
    expect(quoteDroppedPath("C:\\repo\\main.rs", true)).toBe("C:\\repo\\main.rs");
    expect(quoteDroppedPath("C:\\My Docs\\notes.md", true)).toBe("'C:\\My Docs\\notes.md'");
    expect(quoteDroppedPath("C:\\Users\\O'Neil\\file.txt", "powershell")).toBe("'C:\\Users\\O''Neil\\file.txt'");
    expect(quoteDroppedPath("C:\\dir\\$(whoami)`n$HOME.md", "powershell")).toBe("'C:\\dir\\$(whoami)`n$HOME.md'");
    expect(formatDroppedPaths(["C:\\My Docs\\a.md", "C:\\b.md"], true)).toBe("'C:\\My Docs\\a.md' C:\\b.md ");
  });

  it("refuses cmd.exe metacharacters and safely quotes spaces", () => {
    expect(quoteDroppedPath("C:\\repo\\main.rs", "cmd")).toBe("C:\\repo\\main.rs");
    expect(quoteDroppedPath("C:\\My Docs\\notes.md", "cmd")).toBe('"C:\\My Docs\\notes.md"');
    for (const ch of ["^", "&", "|", "<", ">", "%", '"']) {
      const bad = `C:\\repo\\a${ch}b.txt`;
      expect(() => quoteDroppedPath(bad, "cmd"), bad).toThrow();
      expect(prepareDroppedPaths([bad], "cmd").rejected).toEqual([bad]);
    }
  });

  it("detects file drags only and reports platform support honestly", () => {
    expect(hasFileDrag({ types: ["Files"] })).toBe(true);
    expect(hasFileDrag({ types: ["text/plain"] })).toBe(false);
    expect(hasFileDrag(null)).toBe(false);
    expect(isDropPathSupported(true)).toBe(true);
    expect(isDropPathSupported(false)).toBe(false);
    expect(defaultDropShell(true)).toBe("posix");
  });

  it("prefers native droppedPaths and preserves raw control characters for rejection", () => {
    expect(resolveDroppedPaths(["/native/a.png"], [{ path: "/fallback/b.png" }])).toEqual(["/native/a.png"]);
    expect(resolveDroppedPaths([], [{ path: "/fallback/b.png" }, { path: "" }, {}])).toEqual(["/fallback/b.png"]);
    expect(resolveDroppedPaths(["/tmp/evil\r"], [])).toEqual(["/tmp/evil\r"]);
    expect(resolveDroppedPaths([], [])).toEqual([]);
  });
});
