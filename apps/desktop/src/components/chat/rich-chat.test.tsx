import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { RichMarkdown, htmlDocument, safeImage } from "./RichMarkdown";
import { createElement } from "react";
import { compile } from "@/dc/logic";
import { renderTemplate } from "@/dc/render";

describe("rich agent replies", () => {
  it("renders streamed markdown, highlighted code, tables, and math", () => {
    const html = renderToStaticMarkup(<RichMarkdown text={"# Plan\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n```js\nconst n = 1;\n```\n\n$x^2$"} />);
    expect(html).toContain("<h1>Plan</h1>");
    expect(html).toContain("<table>");
    expect(html).toContain("hljs-keyword");
    expect(html).toContain("katex");
    expect(renderToStaticMarkup(<RichMarkdown text={"**tekst w trakcie"} />)).toContain("tekst w trakcie");
  });
  it("keeps agent HTML in an opaque sandbox with no network or scripts", () => {
    const html = renderToStaticMarkup(<RichMarkdown text={"```html\n<h1>Diagram</h1>\n```"} />);
    expect(html).toContain('sandbox=""');
    expect(html).not.toContain("allow-scripts");
    expect(htmlDocument("<h1>Safe</h1>")).toContain("default-src 'none'");
    expect(htmlDocument("<h1>Safe</h1>")).toContain("form-action 'none'");
  });
  it("does not fetch remote images automatically or allow script URLs", () => {
    const html = renderToStaticMarkup(<RichMarkdown text={"![obraz](https://example.test/a.png)"} />);
    expect(html).not.toContain('<img src="https:');
    expect(html).toContain("Show the image: obraz</button>");
    expect(safeImage("javascript:alert(1)")).toBeNull();
    expect(safeImage("data:image/svg+xml;base64,YQ==")).toBeNull();
  });
  it("keeps a link to a file on the disk clickable", () => {
    const html = renderToStaticMarkup(<RichMarkdown text={"[a.png](file:///Users/jan/moje%20pliki/zdj%C4%99cie.png) [x](javascript:alert(1))"} />);
    expect(html).toContain('title="/Users/jan/moje pliki/zdjęcie.png"');
    expect(html).not.toContain("javascript:");
  });
  it("renders only React elements in component slots, never an HTML string", () => {
    const tree = compile('<sc-slot value="{{body}}"></sc-slot>');
    expect(renderToStaticMarkup(renderTemplate(tree, {body:createElement("strong", null, "Rich")}))).toBe("<strong>Rich</strong>");
    expect(renderToStaticMarkup(renderTemplate(tree, {body:"<script>bad()</script>"}))).not.toContain("<script>");
  });
});
