import { describe, expect, it } from "vitest";
import { en } from "./en";
import { detectLang, translate } from "./index";
import { pl } from "./pl";

describe("i18n", () => {
  it("every key in pl exists in en and vice versa", () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(pl).sort());
  });

  it("has no empty translations", () => {
    for (const [k, v] of Object.entries(pl)) expect(v, `pl.${k}`).not.toBe("");
    for (const [k, v] of Object.entries(en)) expect(v, `en.${k}`).not.toBe("");
  });

  it("keeps the same {placeholders} in both languages", () => {
    const vars = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();
    for (const k of Object.keys(pl) as (keyof typeof pl)[]) {
      expect(vars(en[k]), k).toEqual(vars(pl[k]));
    }
  });

  it("first launch follows the system language: pl -> Polish, anything else -> English", () => {
    expect(detectLang("pl")).toBe("pl");
    expect(detectLang("pl-PL")).toBe("pl");
    expect(detectLang("PL_pl")).toBe("pl");
    expect(detectLang("en-US")).toBe("en");
    expect(detectLang("de-DE")).toBe("en");
    expect(detectLang("")).toBe("en");
    expect(detectLang(undefined)).toBe("en");
  });

  it("translates with variables", () => {
    expect(translate("pl", "toast.opened", { p: "acme-crm", a: "Claude Code" })).toBe("Otwieram acme-crm · Claude Code");
    expect(translate("en", "toast.opened", { p: "acme-crm", a: "Claude Code" })).toBe("Opening acme-crm · Claude Code");
  });
});

import { tplEn } from "./tpl.en";
import { tplPl } from "./tpl.pl";
import { makeTr } from "./tpl";

describe("template i18n (tpl.*)", () => {
  it("has the same keys in pl and en and no empty text", () => {
    expect(Object.keys(tplEn).sort()).toEqual(Object.keys(tplPl).sort());
    for (const v of Object.values(tplEn)) expect(v).not.toBe("");
  });
  it("translates a Polish literal and passes unknown text through", () => {
    expect(makeTr("en")("Pytaj o zgodę")).toBe("Ask for approval");
    expect(makeTr("en")("coś nieznanego")).toBe("coś nieznanego");
    expect(makeTr("pl")("Pytaj o zgodę")).toBe("Pytaj o zgodę");
  });
});
