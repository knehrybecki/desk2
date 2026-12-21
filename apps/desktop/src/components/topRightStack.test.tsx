import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { TopRightStack } from "./AttentionCards";
import { bannerStyle } from "./McpApprovalBanner";

describe("top right column", () => {
  it("holds the banner first and the cards after it in one fixed container", () => {
    const html = renderToStaticMarkup(createElement(TopRightStack, null, createElement("div", { id: "banner" }), createElement("div", { id: "cards" })));
    expect(html.indexOf('id="banner"')).toBeGreaterThan(0);
    expect(html.indexOf('id="banner"')).toBeLessThan(html.indexOf('id="cards"'));
    expect(html).toContain("position:fixed");
    expect(html.match(/position:fixed/g)).toHaveLength(1);
  });
  it("a stacked banner does not position itself, a standalone one still floats", () => {
    expect(bannerStyle(true).position).toBeUndefined();
    expect(bannerStyle(false)).toMatchObject({ position: "fixed", top: 16, right: 16 });
  });
});
