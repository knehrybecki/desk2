const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const {
  readWorkspace,
  isReleaseVersionBump,
  decide,
} = require("./ci-changes.cjs");

const packages = readWorkspace();

test("readWorkspace discovers all Desk 2.0 workspace packages and workspace deps", () => {
  const byName = new Map(packages.map((p) => [p.name, p]));
  assert.ok(byName.has("@desk2/desktop"));
  assert.ok(byName.has("@desk2/mobile"));
  assert.ok(byName.has("@desk2/protocol"));
  assert.ok(byName.has("@desk2/front-check"));
  assert.ok(byName.has("@desk2/front-shots"));

  assert.deepEqual(byName.get("@desk2/desktop").deps.sort(), ["@desk2/front-shots", "@desk2/protocol", "@desk2/ui"]);
  assert.deepEqual(byName.get("@desk2/mobile").deps, ["@desk2/protocol"]);
  assert.equal(byName.get("@desk2/front-shots").hasTypecheck, false);
  assert.equal(byName.get("@desk2/front-shots").hasTest, true);
});

test("docs-only changes skip all worker jobs", () => {
  const { outputs } = decide(
    ["docs/LAYOUT.md", "docs/RELEASE.md", "README.md", "AGENTS.md", "LICENSE", "probes/mac-quit/probe.swift"],
    packages,
  );
  assert.equal(outputs.full, false);
  assert.equal(outputs.js_check, false);
  assert.equal(outputs.js_test, false);
  assert.equal(outputs.rust, false);
  assert.equal(outputs.android, false);
  assert.equal(outputs.site, false);
  assert.equal(outputs.screens_only, false);
});

test("site-only changes run only site tests without pnpm install or app jobs", () => {
  const { outputs } = decide(["site/app.js", "site/style.css"], packages);
  assert.equal(outputs.full, false);
  assert.equal(outputs.site, true);
  assert.equal(outputs.js_check, true);
  assert.equal(outputs.js_check_install, false);
  assert.equal(outputs.js_test, false);
  assert.equal(outputs.build_web, false);
  assert.equal(outputs.rust, false);
  assert.equal(outputs.android, false);
});

test("docs/play-store privacy policy triggers site and mobile tests", () => {
  const { outputs } = decide(["docs/play-store/privacy-policy.pl.md"], packages);
  assert.equal(outputs.site, true);
  assert.equal(outputs.js_check, true);
  assert.equal(outputs.js_test, true);
  assert.equal(outputs.test_packages, "@desk2/mobile");
  assert.equal(outputs.build_web, false);
  assert.equal(outputs.rust, false);
  assert.equal(outputs.android, false);
});

test("screens-only changes run only screens scenes check, not full desktop/Rust/Android", () => {
  const { outputs } = decide(["apps/desktop/screens/scenes/chat.mjs"], packages);
  assert.equal(outputs.full, false);
  assert.equal(outputs.screens_only, true);
  assert.equal(outputs.js_check, true);
  assert.equal(outputs.js_check_install, true);
  assert.equal(outputs.js_test, false);
  assert.equal(outputs.build_web, false);
  assert.equal(outputs.typecheck_packages, "");
  assert.equal(outputs.rust, false);
  assert.equal(outputs.android, false);
});

test("mobile JS-only changes run only mobile typecheck and tests, skipping Android and desktop", () => {
  const { outputs } = decide(["apps/mobile/src/desk/ChatScreen.tsx"], packages);
  assert.equal(outputs.full, false);
  assert.equal(outputs.js_check, true);
  assert.equal(outputs.typecheck_packages, "@desk2/mobile");
  assert.equal(outputs.build_web, false);
  assert.equal(outputs.js_test, true);
  assert.equal(outputs.test_packages, "@desk2/mobile");
  assert.equal(outputs.rust, false);
  assert.equal(outputs.android, false);
  assert.equal(outputs.js_os, '["ubuntu-24.04"]');
});

test("mobile privacyPolicy.ts triggers both mobile tests and site build tests", () => {
  const { outputs } = decide(["apps/mobile/src/privacyPolicy.ts"], packages);
  assert.equal(outputs.site, true);
  assert.equal(outputs.test_packages, "@desk2/mobile");
  assert.equal(outputs.typecheck_packages, "@desk2/mobile");
  assert.equal(outputs.rust, false);
  assert.equal(outputs.android, false);
});

test("mobile native changes trigger Android APK and mobile tests", () => {
  const { outputs } = decide(["apps/mobile/modules/desk-iroh/android/build.gradle"], packages);
  assert.equal(outputs.android, true);
  assert.equal(outputs.js_test, true);
  assert.equal(outputs.test_packages, "@desk2/mobile");
  assert.equal(outputs.rust, false);
  assert.equal(outputs.build_web, false);
});

test("mobile desk-iroh/src/lib.rs also triggers desktop Rust (include_str!)", () => {
  const { outputs } = decide(["apps/mobile/native/desk-iroh/src/lib.rs"], packages);
  assert.equal(outputs.android, true);
  assert.equal(outputs.rust, true);
  assert.equal(outputs.test_packages, "@desk2/mobile");
});

test("desktop JS-only changes run build:web without duplicate desktop typecheck and skip Rust/Android", () => {
  const { outputs } = decide(["apps/desktop/src/routes/settings.tsx"], packages);
  assert.equal(outputs.full, false);
  assert.equal(outputs.build_web, true);
  // Desktop tsc runs inside build:web, so typecheck_packages must not repeat @desk2/desktop.
  assert.equal(outputs.typecheck_packages, "");
  assert.equal(outputs.js_check, true);
  assert.equal(outputs.js_test, true);
  assert.equal(outputs.test_packages, "@desk2/desktop");
  assert.equal(outputs.screens_only, false);
  assert.equal(outputs.rust, false);
  assert.equal(outputs.android, false);
});

test("desktop files read by Rust or mobile keep desktop ownership and add cross-boundary jobs", () => {
  const hint = decide(["apps/desktop/src/lib/callHint.txt"], packages).outputs;
  assert.equal(hint.rust, true);
  assert.equal(hint.test_packages, "@desk2/desktop");

  const logo = decide(["apps/desktop/public/logo.png"], packages).outputs;
  assert.deepEqual(logo.test_packages.split(" ").sort(), ["@desk2/desktop", "@desk2/mobile"]);
  assert.equal(logo.rust, false);

  const whatsNew = decide(["apps/desktop/src/whats-new/2.0.17.json"], packages).outputs;
  assert.equal(whatsNew.versions, true);
  assert.equal(whatsNew.test_packages, "@desk2/desktop");
  assert.equal(whatsNew.rust, false);
});

test("protocol changes propagate to dependent desktop and mobile packages", () => {
  const { outputs } = decide(["packages/protocol/src/index.ts"], packages);
  assert.equal(outputs.full, false);
  assert.equal(outputs.build_web, true);
  // @desk2/desktop is covered by build:web; @desk2/mobile, @desk2/protocol and @desk2/ui stay in typecheck_packages.
  assert.deepEqual(outputs.typecheck_packages.split(" ").sort(), ["@desk2/mobile", "@desk2/protocol", "@desk2/ui"]);
  assert.deepEqual(outputs.test_packages.split(" ").sort(), ["@desk2/desktop", "@desk2/mobile", "@desk2/protocol", "@desk2/ui"]);
  assert.equal(outputs.rust, false);
  assert.equal(outputs.android, false);
});

test("packages/protocol/push-server.json propagates to dependents and triggers Rust desktop", () => {
  const { outputs } = decide(["packages/protocol/push-server.json"], packages);
  assert.equal(outputs.rust, true);
  assert.deepEqual(outputs.test_packages.split(" ").sort(), ["@desk2/desktop", "@desk2/mobile", "@desk2/protocol", "@desk2/ui"]);
  assert.equal(outputs.android, false);
});

test("packages/front-shots propagates to dependent @desk2/desktop", () => {
  const { outputs } = decide(["packages/front-shots/src/index.mjs"], packages);
  assert.equal(outputs.full, false);
  assert.deepEqual(outputs.test_packages.split(" ").sort(), ["@desk2/desktop", "@desk2/front-shots"]);
  assert.equal(outputs.build_web, true);
  assert.equal(outputs.rust, false);
  assert.equal(outputs.android, false);
});

test("packages/front-check has no workspace dependents and runs only itself", () => {
  const { outputs } = decide(["packages/front-check/src/index.ts"], packages);
  assert.equal(outputs.typecheck_packages, "@desk2/front-check");
  assert.equal(outputs.test_packages, "@desk2/front-check");
  assert.equal(outputs.build_web, false);
  assert.equal(outputs.rust, false);
  assert.equal(outputs.android, false);
});

test("Rust-only desktop change runs Rust on Linux + Windows and skips JS and Android", () => {
  const { outputs } = decide(["apps/desktop/src-tauri/src/chat.rs"], packages);
  assert.equal(outputs.full, false);
  assert.equal(outputs.rust, true);
  assert.equal(outputs.rust_os, '["ubuntu-24.04","windows-latest"]');
  assert.equal(outputs.js_check, false);
  assert.equal(outputs.js_test, false);
  assert.equal(outputs.build_web, false);
  assert.equal(outputs.android, false);
});

test("Rust files inspected by desktop JS tests also trigger @desk2/desktop", () => {
  for (const file of [
    "apps/desktop/src-tauri/src/lib.rs",
    "apps/desktop/src-tauri/capabilities/default.json",
    "apps/desktop/src-tauri/tests/browser_focus.rs",
  ]) {
    const { outputs } = decide([file], packages);
    assert.equal(outputs.rust, true, file);
    assert.equal(outputs.js_test, true, file);
    assert.equal(outputs.test_packages, "@desk2/desktop", file);
  }
});

test("unknown files, config files, and unreadable diffs fail open to everything", () => {
  for (const files of [
    null,
    ["pnpm-lock.yaml"],
    ["package.json"],
    ["apps/desktop/package.json"],
    [".github/workflows/ci.yml"],
    [".github/scripts/ci-changes.cjs"],
    ["patches/react-native-webview.patch"],
    ["brand-new-top-level-file.txt"],
  ]) {
    const { outputs } = decide(files, packages);
    assert.equal(outputs.full, true, JSON.stringify(files));
    assert.equal(outputs.versions, true, JSON.stringify(files));
    assert.equal(outputs.build_web, true, JSON.stringify(files));
    assert.equal(outputs.js_check, true, JSON.stringify(files));
    assert.equal(outputs.js_test, true, JSON.stringify(files));
    assert.equal(outputs.rust, true, JSON.stringify(files));
    assert.equal(outputs.android, true, JSON.stringify(files));
    assert.equal(outputs.site, true, JSON.stringify(files));
    assert.equal(outputs.scripts, true, JSON.stringify(files));
    // Desktop tsc still runs only once (via build:web).
    assert.ok(!outputs.typecheck_packages.split(" ").includes("@desk2/desktop"));
  }
});

test("release commit and manual dispatch enable full matrix on Linux, Windows, and macOS", () => {
  const { outputs } = decide(["package.json"], packages, { full: true, allOs: true });
  assert.equal(outputs.full, true);
  assert.equal(outputs.all_os, true);
  assert.equal(outputs.js_os, '["ubuntu-24.04","windows-latest","macos-latest"]');
  assert.equal(outputs.rust_os, '["ubuntu-24.04","windows-latest","macos-latest"]');
  assert.equal(outputs.android, true);
  assert.equal(outputs.site, true);
  assert.equal(outputs.scripts, true);
  assert.equal(outputs.versions, true);
  assert.equal(outputs.build_web, true);
});

test("isReleaseVersionBump detects version changes in JSON, Cargo.toml, and Expo app.json", () => {
  const base = {
    "package.json": JSON.stringify({ name: "desk-2", version: "2.0.17" }),
    "apps/desktop/src-tauri/Cargo.toml": '[package]\nname = "desk"\nversion = "2.0.17"\n',
    "apps/mobile/app.json": JSON.stringify({ expo: { version: "2.0.17" } }),
  };

  assert.equal(
    isReleaseVersionBump(["apps/desktop/src/App.tsx"], (f) => base[f], (f) => base[f]),
    false,
  );

  // Manifest edited without changing version -> not a release commit.
  assert.equal(
    isReleaseVersionBump(
      ["package.json", "apps/desktop/src-tauri/Cargo.toml"],
      (f) => base[f],
      (f) =>
        f === "package.json"
          ? JSON.stringify({ name: "desk-2", version: "2.0.17", scripts: { a: "b" } })
          : '[package]\nname = "desk"\nversion = "2.0.17"\n[dependencies]\nfoo = "1"\n',
    ),
    false,
  );

  assert.equal(
    isReleaseVersionBump(
      ["package.json"],
      (f) => base[f],
      () => JSON.stringify({ name: "desk-2", version: "2.0.18" }),
    ),
    true,
  );

  assert.equal(
    isReleaseVersionBump(
      ["apps/desktop/src-tauri/Cargo.toml"],
      (f) => base[f],
      () => '[package]\nname = "desk"\nversion = "2.0.18-alpha.1"\n',
    ),
    true,
  );

  assert.equal(
    isReleaseVersionBump(
      ["apps/mobile/app.json"],
      (f) => base[f],
      () => JSON.stringify({ expo: { version: "2.0.18" } }),
    ),
    true,
  );

  // Unreadable base -> fail open (true).
  assert.equal(
    isReleaseVersionBump(
      ["package.json"],
      () => {
        throw new Error("missing object");
      },
      (f) => base[f],
    ),
    true,
  );
});

test("CLI outputs key=value lines from NUL-separated --paths and --full --all-os", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "desk-ci-changes-"));
  try {
    const pathsFile = path.join(tmp, "paths");
    fs.writeFileSync(pathsFile, "site/app.js\0docs/LAYOUT.md\0");
    const script = path.join(__dirname, "ci-changes.cjs");

    const siteOut = execFileSync(process.execPath, [script, "--paths", pathsFile], { encoding: "utf8" });
    const siteMap = Object.fromEntries(siteOut.trim().split("\n").map((l) => l.split("=")));
    assert.equal(siteMap.site, "true");
    assert.equal(siteMap.js_check, "true");
    assert.equal(siteMap.js_check_install, "false");
    assert.equal(siteMap.js_test, "false");
    assert.equal(siteMap.rust, "false");
    assert.equal(siteMap.android, "false");

    const fullOut = execFileSync(process.execPath, [script, "--full", "--all-os"], { encoding: "utf8" });
    const fullMap = Object.fromEntries(fullOut.trim().split("\n").map((l) => l.split("=")));
    assert.equal(fullMap.full, "true");
    assert.equal(fullMap.all_os, "true");
    assert.equal(fullMap.js_os, '["ubuntu-24.04","windows-latest","macos-latest"]');
    assert.equal(fullMap.rust_os, '["ubuntu-24.04","windows-latest","macos-latest"]');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("CLI --check-release detects a version bump against --base-ref in git", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "desk-ci-release-"));
  try {
    const git = (...args) =>
      execFileSync(
        "git",
        ["-c", "user.name=test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args],
        { cwd: tmp, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
      );
    const write = (rel, content) => {
      const full = path.join(tmp, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content);
    };
    const script = path.join(tmp, ".github/scripts/ci-changes.cjs");
    write(".github/scripts/ci-changes.cjs", fs.readFileSync(path.join(__dirname, "ci-changes.cjs"), "utf8"));
    write("pnpm-workspace.yaml", 'packages:\n  - "apps/*"\n');
    write("package.json", JSON.stringify({ name: "desk-2", version: "2.0.17" }));
    write("apps/desktop/package.json", JSON.stringify({ name: "@desk2/desktop", version: "2.0.17", scripts: { test: "vitest", typecheck: "tsc" } }));

    git("init", "-q", "-b", "main");
    git("add", "-A");
    git("commit", "-qm", "base");
    const baseSha = git("rev-parse", "HEAD").trim();

    // Non-release edit to package.json (same version) -> all_os stays false.
    write("package.json", JSON.stringify({ name: "desk-2", version: "2.0.17", private: true }));
    git("add", "-A");
    git("commit", "-qm", "chore: touch package.json");
    const pathsFile = path.join(tmp, "paths");
    fs.writeFileSync(pathsFile, "package.json\0");
    const sameOut = execFileSync(process.execPath, [script, "--paths", pathsFile, "--check-release", "--base-ref", baseSha], {
      cwd: tmp,
      encoding: "utf8",
    });
    const sameMap = Object.fromEntries(sameOut.trim().split("\n").map((l) => l.split("=")));
    assert.equal(sameMap.full, "true");
    assert.equal(sameMap.all_os, "false");

    // Version bump -> release commit enables all_os=true across Linux, Windows, and macOS.
    write("package.json", JSON.stringify({ name: "desk-2", version: "2.0.18", private: true }));
    git("add", "-A");
    git("commit", "-qm", "chore(release): 2.0.18");
    const bumpOut = execFileSync(process.execPath, [script, "--paths", pathsFile, "--check-release", "--base-ref", baseSha], {
      cwd: tmp,
      encoding: "utf8",
    });
    const bumpMap = Object.fromEntries(bumpOut.trim().split("\n").map((l) => l.split("=")));
    assert.equal(bumpMap.full, "true");
    assert.equal(bumpMap.all_os, "true");
    assert.equal(bumpMap.js_os, '["ubuntu-24.04","windows-latest","macos-latest"]');
    assert.equal(bumpMap.rust_os, '["ubuntu-24.04","windows-latest","macos-latest"]');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
