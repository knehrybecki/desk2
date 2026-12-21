import { describe, expect, it, vi } from "vitest";
import {
  compareSemver,
  saveSeenRelease,
  latestChangelogVersion,
  parseChangelog,
  releasesNewerThan,
} from "./changelog";

const SAMPLE = `# Changelog

## [Unreleased]

### Added
- Draft item

## [2.0.0-alpha.2] - 2026-12-22

### Added
- Real options persistence

### Fixed
- Columns stepper in Tauri

## [2.0.0-alpha.1] - 2026-12-20

### Added
- Initial release
`;

describe("changelog", () => {
  it("parses releases and skips Unreleased", () => {
    const releases = parseChangelog(SAMPLE);
    expect(releases.map((r) => r.version)).toEqual(["2.0.0-alpha.2", "2.0.0-alpha.1"]);
    expect(releases[0].date).toBe("2026-12-22");
    expect(releases[0].sections).toEqual([
      { title: "Added", items: ["Real options persistence"] },
      { title: "Fixed", items: ["Columns stepper in Tauri"] },
    ]);
  });

  it("compares SemVer prereleases and filters newer releases", () => {
    expect(compareSemver("2.0.0-alpha.1", "2.0.0-alpha.2")).toBeLessThan(0);
    expect(compareSemver("2.0.0-alpha.2", "2.0.0-beta.1")).toBeLessThan(0);
    expect(compareSemver("2.0.0-alpha.2", "2.0.0")).toBeLessThan(0);
    expect(compareSemver("2.0.0", "2.0.0")).toBe(0);

    const releases = parseChangelog(SAMPLE);
    expect(latestChangelogVersion(releases)).toBe("2.0.0-alpha.2");
    expect(releasesNewerThan(releases, "").map((r) => r.version)).toEqual(["2.0.0-alpha.2", "2.0.0-alpha.1"]);
    expect(releasesNewerThan(releases, "2.0.0-alpha.1").map((r) => r.version)).toEqual(["2.0.0-alpha.2"]);
    expect(releasesNewerThan(releases, "2.0.0-alpha.2")).toEqual([]);
  });
});


it("persists only a newer seen release and exposes a failed write", async () => {
  const save = vi.fn(async (_v: string) => {});
  await saveSeenRelease("2.0.0", "2.1.0", save);
  await saveSeenRelease("2.0.0", "2.0.0", save);
  expect(save).not.toHaveBeenCalled();
  await saveSeenRelease("2.1.0", "2.0.0", save);
  expect(save).toHaveBeenCalledWith("2.1.0");
  save.mockRejectedValueOnce(new Error("disk full"));
  await expect(saveSeenRelease("2.2.0", "2.1.0", save)).rejects.toThrow("disk full");
});
