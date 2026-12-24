import { describe, expect, it } from "vitest";
import { stillActive } from "./cloud";

describe("the selected session", () => {
  const here = [{ slug: "shop-claude-1" }, { slug: "shop-codex-1" }];

  it("moves to the first one when it closed", () => {
    expect(stillActive("shop-codex-1", here)).toBe("shop-codex-1");
    expect(stillActive("gone", here)).toBe("shop-claude-1");
    expect(stillActive(null, here)).toBe("shop-claude-1");
    expect(stillActive("gone", [])).toBeNull();
  });

  it("stays on one in the cloud, which is never among the sessions of this computer", () => {
    expect(stillActive("cloud:cloud-1", here)).toBe("cloud:cloud-1");
    expect(stillActive("cloud:cloud-1", [])).toBe("cloud:cloud-1");
  });
});
