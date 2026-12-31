import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { parseTemplate } from "./parse";
import { parseStyle, renderTemplate } from "./render";

const html = (tpl: string, vals: Record<string, unknown>, tr?: (s: string) => string) =>
  renderToStaticMarkup(createElement("div", null, renderTemplate(parseTemplate(tpl), vals, tr)));

describe("dc template runtime", () => {
  it("fills holes in text and attributes and maps class", () => {
    expect(html('<p class="a {{c}}" title="Hi {{n}}">{{n}}!</p>', { c: "b", n: "Adam" })).toBe(
      '<div><p class="a b" title="Hi Adam">Adam!</p></div>',
    );
  });

  it("negates a condition and an attribute", () => {
    const tpl = `<sc-if value="{{!ready}}"><b>not yet</b></sc-if><button disabled="{{!ready}}">Go</button>`;
    expect(html(tpl, { ready: false })).toBe('<div><b>not yet</b><button disabled="">Go</button></div>');
    expect(html(tpl, { ready: true })).toBe("<div><button>Go</button></div>");
  });

  it("sc-if and sc-for with nested scopes", () => {
    const tpl = `<sc-for list="{{rows}}" as="r"><sc-if value="{{r.on}}"><b>{{r.name}}</b></sc-if><sc-for list="{{r.kids}}" as="k"><i>{{r.name}}{{k}}</i></sc-for></sc-for>`;
    const out = html(tpl, { rows: [{ on: true, name: "a", kids: [1, 2] }, { on: false, name: "b", kids: [] }] });
    expect(out).toBe("<div><b>a</b><i>a1</i><i>a2</i></div>");
  });

  it("keeps the rows of a list with `by` when one before them goes, so that the list does not jump", () => {
    const keys = (ids: string[]) => {
      const drawn = renderTemplate(parseTemplate('<sc-for list="{{rows}}" as="r" by="id"><i>{{r.id}}</i></sc-for>'), { rows: ids.map((id) => ({ id })) }) as ReactElement<{ children: { key: string }[] }>;
      return [drawn.props.children].flat().map((row) => row.key);
    };
    expect(keys(["a", "c"])).toEqual(keys(["a", "b", "c"]).filter((_, i) => i !== 1));
  });

  it("keeps booleans for aria and data, drops false elsewhere, handles style and svg", () => {
    const out = html(
      '<button aria-pressed="{{p}}" data-on="{{p}}" disabled="{{d}}" style="color: {{c}}; --x: 3px"><svg viewBox="0 0 24 24" stroke-width="1.75"><path d="{{d2}}"/></svg></button>',
      { p: false, d: false, c: "red", d2: "M0 0" },
    );
    expect(out).toContain('aria-pressed="false"');
    expect(out).toContain('data-on="false"');
    expect(out).not.toContain("disabled");
    expect(out).toContain("color:red");
    expect(out).toContain('stroke-width="1.75"');
    expect(out).toContain('<path d="M0 0"></path>');
  });

  it("translates literal text and attributes but not values", () => {
    const tr = (s: string) => ({ Ukryj: "Hide", "Zamknij {{n}}": "Close {{n}}" })[s] ?? s;
    expect(html('<button title="Ukryj">Zamknij {{n}}</button>', { n: "x" }, tr)).toBe('<div><button title="Hide">Close x</button></div>');
  });

  it("parses inline style with url() and drops whitespace between table rows", () => {
    expect(parseStyle("background: url(a;b); gap: 4px")).toEqual({ background: "url(a;b)", gap: "4px" });
    expect(html("<table>\n<tr>\n<td>1</td>\n</tr>\n</table>", {})).toBe("<div><table><tr><td>1</td></tr></table></div>");
  });

  it("decodes entities", () => {
    expect(html("<p>a&amp;b&nbsp;&hellip;</p>", {})).toBe("<div><p>a&amp;b\u00a0…</p></div>");
  });
});

describe("animated avatar template binding", () => {
  it("renders real SVG characters with scoped status, numeric audio level and translated labels", () => {
    const out = html(
      `<sc-for list="{{agents}}" as="a"><desk-avatar id="{{a.id}}" state="{{a.state}}" audio-level="{{a.level}}" size="{{a.size}}" aria-label="Agent {{a.name}}"></desk-avatar></sc-for>`,
      { agents: [{ id: "bot-one", state: "speaking", level: 0.6, size: 40, name: "One" }, { id: "bot-two", state: "error", level: 0, size: 20, name: "Two" }] },
      (text) => text.replace("Agent ", "Pomocnik "),
    );
    expect(out).not.toContain("<desk-avatar");
    expect(out).toContain("data-state=\"speaking\"");
    expect(out).toContain("--av-level:0.600");
    expect(out).toContain("--av:40px");
    expect(out).toContain("aria-label=\"Pomocnik One\"");
    expect(out).toContain("data-state=\"error\"");
    expect(out.match(/desk-av__eyes/g)).toHaveLength(2);
  });

  it("renders the maker's mark instead of a character for provider agents, with the same status and label", () => {
    const out = html(`<desk-avatar id="{{id}}" state="error" size="{{size}}" aria-label="Agent {{id}}"></desk-avatar>`, { id: "claude", size: 20 });
    expect(out).toContain('data-av-brand="claude"');
    expect(out).toContain('data-state="error"');
    expect(out).toContain("--av:20px");
    expect(out).toContain('aria-label="Agent claude"');
    expect(out).not.toContain("desk-av__eye");
  });

  it("shows an agent with the mark of its maker, and characters only for bots", () => {
    const out = html(`<desk-avatar id="claude" state="speaking"></desk-avatar><desk-avatar id="codex"></desk-avatar>`, {});
    expect(out).toContain("data-av-brand=\"claude\"");
    expect(out).toContain("data-av-brand=\"codex\"");
    expect(out).toContain("data-state=\"speaking\"");
    expect(out).not.toContain("<clipPath");
  });

  it("binds boolean false, hides decorative avatars and ignores an invalid numeric size", () => {
    const out = html(`<desk-avatar id="grok" waiting="{{false}}" speaking="false" size="{{size}}"></desk-avatar>`, { size: -30 });
    expect(out).toContain("data-state=\"idle\"");
    expect(out).toContain("aria-hidden=\"true\"");
    expect(out).not.toContain("--av:-30px");
  });
});
