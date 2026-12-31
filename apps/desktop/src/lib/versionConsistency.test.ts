import { describe, expect, it } from "vitest";
import rootPkgRaw from "../../../../package.json?raw";
import desktopPkgRaw from "../../package.json?raw";
import mobileAppRaw from "../../../mobile/app.json?raw";
import mobilePkgRaw from "../../../mobile/package.json?raw";
import protocolPkgRaw from "../../../../packages/protocol/package.json?raw";
import uiPkgRaw from "../../../../packages/ui/package.json?raw";
import tauriConfRaw from "../../src-tauri/tauri.conf.json?raw";
import tauriDevConfRaw from "../../src-tauri/tauri.dev.conf.json?raw";
import cargoTomlRaw from "../../src-tauri/Cargo.toml?raw";
import changelogRaw from "../../../../CHANGELOG.md?raw";
import releaseYmlRaw from "../../../../.github/workflows/release.yml?raw";
import { DEV_CONFIG, withDevConfig } from "../../scripts/tauri.mjs";
import { extractChangelogSection, resolveReleaseMeta } from "../../../../scripts/release-meta.mjs";

function readCargoPackageVersion(text: string): string {
  let inPackage = false;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith("[") && line.endsWith("]")) {
      inPackage = line === "[package]";
      continue;
    }
    if (inPackage) {
      const match = line.match(/^version\s*=\s*"([^"]+)"/);
      if (match) return match[1];
    }
  }
  throw new Error("Missing [package] version in apps/desktop/src-tauri/Cargo.toml");
}

describe("version consistency and dev isolation", () => {
  it("never packs an app without the hand and face models", () => {
    const build = (JSON.parse(tauriConfRaw) as { build: { beforeBuildCommand: string } }).build.beforeBuildCommand;
    // Plain `assets` only warns about a missing model; this one downloads, verifies and fails the build.
    expect(build.split(" && ")).toContain("pnpm assets:models");
  });

  it("keeps the exact same version across root, desktop, mobile, protocol, tauri.conf.json and Cargo.toml", () => {
    const versions = [
      { file: "package.json", version: (JSON.parse(rootPkgRaw) as { version?: string }).version },
      { file: "apps/desktop/package.json", version: (JSON.parse(desktopPkgRaw) as { version?: string }).version },
      { file: "apps/mobile/app.json", version: JSON.parse(mobileAppRaw).expo.version },
      { file: "apps/mobile/package.json", version: (JSON.parse(mobilePkgRaw) as { version?: string }).version },
      { file: "packages/protocol/package.json", version: (JSON.parse(protocolPkgRaw) as { version?: string }).version },
      { file: "packages/ui/package.json", version: (JSON.parse(uiPkgRaw) as { version?: string }).version },
      { file: "apps/desktop/src-tauri/tauri.conf.json", version: (JSON.parse(tauriConfRaw) as { version?: string }).version },
      { file: "apps/desktop/src-tauri/Cargo.toml", version: readCargoPackageVersion(cargoTomlRaw) },
    ];

    const unique = new Set(versions.map((v) => v.version));
    expect(unique.size, JSON.stringify(versions)).toBe(1);
    // The newest section of the changelog, so that a release cannot forget one of the two.
    expect(versions[0].version).toBe(/^## \[(\d[^\]]*)\]/m.exec(changelogRaw)?.[1]);
  });

  it("keeps tauri.dev.conf.json isolated from stable Desk", () => {
    const stable = JSON.parse(tauriConfRaw) as { identifier: string; productName: string };
    const dev = JSON.parse(tauriDevConfRaw) as { identifier: string; productName: string };

    expect(dev.identifier).not.toBe(stable.identifier);
    expect(dev.identifier.endsWith(".dev")).toBe(true);
    expect(dev.productName).toBe("Desk Dev");
  });

  it("forces tauri dev through tauri.dev.conf.json without affecting build or explicit configs", () => {
    const desktopPkg = JSON.parse(desktopPkgRaw) as { scripts: Record<string, string> };
    expect(desktopPkg.scripts.tauri).toBe("node scripts/tauri.mjs");
    expect(desktopPkg.scripts["tauri:dev"]).toContain(`--config ${DEV_CONFIG}`);

    expect(withDevConfig(["dev"])).toEqual(["dev", "--config", DEV_CONFIG]);
    expect(withDevConfig(["-v", "dev", "--port", "1420"])).toEqual([
      "-v",
      "dev",
      "--config",
      DEV_CONFIG,
      "--port",
      "1420",
    ]);
    expect(withDevConfig(["dev", "--config", DEV_CONFIG])).toEqual(["dev", "--config", DEV_CONFIG]);
    expect(withDevConfig(["dev", "-c", "custom.json"])).toEqual(["dev", "-c", "custom.json"]);
    expect(withDevConfig(["build"])).toEqual(["build"]);
    expect(withDevConfig(["signer", "generate"])).toEqual(["signer", "generate"]);
    expect(withDevConfig(["build", "--", "dev"])).toEqual(["build", "--", "dev"]);
  });

  it("marks prerelease for any version containing '-', including workflow_dispatch", () => {
    expect(
      resolveReleaseMeta({
        manifestVersion: "2.0.0-alpha.1",
        ref: "refs/heads/main",
        refName: "main",
      }),
    ).toEqual({ version: "2.0.0-alpha.1", prerelease: true });

    expect(
      resolveReleaseMeta({
        manifestVersion: "2.0.0",
        ref: "refs/heads/feat/desk2-updater",
        refName: "feat/desk2-updater",
      }),
    ).toEqual({ version: "2.0.0", prerelease: false });

    expect(
      resolveReleaseMeta({
        manifestVersion: "2.0.0",
        ref: "refs/tags/v2.0.0-rc.1",
        refName: "v2.0.0-rc.1",
      }),
    ).toEqual({ version: "2.0.0-rc.1", prerelease: true });

    expect(
      resolveReleaseMeta({
        manifestVersion: "2.0.0",
        ref: "refs/tags/v2.0.0",
        refName: "v2.0.0",
      }),
    ).toEqual({ version: "2.0.0", prerelease: false });

    expect(
      resolveReleaseMeta({
        manifestVersion: "2.0.0",
        ref: "refs/tags/mobile-v2.0.0-rc.1",
        refName: "mobile-v2.0.0-rc.1",
      }),
    ).toEqual({ version: "2.0.0-rc.1", prerelease: true });
  });

  it("extracts the matching CHANGELOG.md section and wires release.yml properly", () => {
    const sample = [
      "# Changelog",
      "",
      "## [2.0.0-alpha.10] - 2026-12-25",
      "- Tenth alpha",
      "",
      "## [2.0.0-alpha.1] - 2026-12-20",
      "### Added",
      "- First alpha",
      "```md",
      "## not a heading",
      "```",
      "- Still first alpha",
      "",
      "## [2.0.0] - 2027-01-01",
      "- Stable release",
    ].join("\r\n");

    expect(extractChangelogSection(sample, "2.0.0-alpha.1")).toBe(
      "### Added\n- First alpha\n```md\n## not a heading\n```\n- Still first alpha",
    );
    expect(extractChangelogSection(sample, "2.0.0")).toBe("- Stable release");
    expect(extractChangelogSection(sample, "2.0.0-beta.1")).toBeNull();

    const realSection = extractChangelogSection(changelogRaw, "2.0.0-alpha.1");
    expect(realSection).not.toBeNull();
    expect(realSection).toContain("tauri-plugin-updater");

    expect(releaseYmlRaw).toContain("node scripts/release-meta.mjs");
    expect(releaseYmlRaw).toContain("BODY: ${{ steps.meta.outputs.body }}");
    expect(releaseYmlRaw).not.toContain("See the assets below to download this release.");
    expect(releaseYmlRaw).toContain("libasound2-dev");
    expect(releaseYmlRaw).toContain("libclang-dev");
  });
});
