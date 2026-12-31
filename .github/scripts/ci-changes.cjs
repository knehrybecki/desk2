// Decides which CI jobs a change needs.
// Unknown paths and root/CI configuration fail open and run everything.
// Recognized workspace packages pull in their transitive dependents from package.json.
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "../..");

const DESKTOP_PKG = "@desk2/desktop";
const MOBILE_PKG = "@desk2/mobile";

const ALL_OS = ["ubuntu-24.04", "windows-latest", "macos-latest"];
const LINUX_AND_WINDOWS = ["ubuntu-24.04", "windows-latest"];
const LINUX_ONLY = ["ubuntu-24.04"];

// Manifests that carry the synchronized release version (see scripts/check-versions.mjs).
const VERSION_MANIFESTS = [
  { path: "package.json", kind: "json", field: "version" },
  { path: "apps/desktop/package.json", kind: "json", field: "version" },
  { path: "apps/mobile/package.json", kind: "json", field: "version" },
  { path: "packages/protocol/package.json", kind: "json", field: "version" },
  { path: "packages/ui/package.json", kind: "json", field: "version" },
  { path: "apps/desktop/src-tauri/tauri.conf.json", kind: "json", field: "version" },
  { path: "apps/desktop/src-tauri/Cargo.toml", kind: "cargo" },
  { path: "apps/mobile/app.json", kind: "expo-json" },
];
const VERSION_MANIFEST_PATHS = new Set(VERSION_MANIFESTS.map((m) => m.path));

// Root or CI configuration changes affect the entire pipeline.
const RUNS_EVERYTHING = [
  /^package\.json$/,
  /^pnpm-(lock|workspace)\.yaml$/,
  /^\.npmrc$/,
  /^patches\//,
  /^tsconfig[^/]*\.json$/,
  /^rust-toolchain(\.toml)?$/,
  /^\.cargo\//,
  /^\.github\/workflows\/ci\.yml$/,
  /^\.github\/scripts\//,
  /^\.github\/actions\/ci-changes\//,
];

// Documentation, editor settings, and standalone probes do not need CI jobs,
// unless an explicit rule below maps a specific file to a consumer.
const INERT = [
  /^docs\//,
  /^[^/]+\.md$/,
  /^LICENSE$/,
  /^apps\/mobile\/LICENSE$/,
  /^probes\//,
  /^\.(agents|claude|cursor|desk|vscode|devcontainer)\//,
  /^\.git(ignore|attributes)$/,
  /(?:^|\/)(README(\.[^/]+)?|AGENTS|CLAUDE)\.md$/,
];

const SITE = /^site\//;
const SCREENS = /^apps\/desktop\/screens\//;
const RUST_DESKTOP = /^apps\/desktop\/src-tauri\//;
const RUST_SERVE = /^apps\/serve\//;
const ANDROID_NATIVE =
  /^apps\/mobile\/(native|modules|assets)\/|^apps\/mobile\/app\.(json|config\.js)$/;
const SCRIPTS = /^scripts\//;

// Cross-boundary reads that are not declared in package.json dependencies.
// Each entry maps a path pattern to packages and/or flags it affects.
const EXTRA_EFFECTS = [
  // docs/play-store privacy policy is checked by site/build.test.mjs and mobile privacyPolicy.test.ts.
  [/^docs\/play-store\//, { packages: [MOBILE_PKG], site: true }],
  // CHANGELOG.md is read by versionConsistency.test.ts and whatsNew.test.tsx.
  [/^CHANGELOG\.md$/, { packages: [DESKTOP_PKG], versions: true }],
  // Desktop JS tests that read files inside src-tauri.
  [/^apps\/desktop\/src-tauri\/capabilities\/default\.json$/, { packages: [DESKTOP_PKG] }],
  [/^apps\/desktop\/src-tauri\/src\/lib\.rs$/, { packages: [DESKTOP_PKG] }],
  [/^apps\/desktop\/src-tauri\/src\/freefall\/mailbox\.rs$/, { packages: [DESKTOP_PKG] }],
  [/^apps\/desktop\/src-tauri\/tests\/.*\.rs$/, { packages: [DESKTOP_PKG] }],
  [
    /^apps\/desktop\/src-tauri\/(tauri\.conf\.json|tauri\.dev\.conf\.json|Cargo\.toml)$/,
    { packages: [DESKTOP_PKG], versions: true },
  ],
  [
    /^apps\/desktop\/src-tauri\/(tauri\.macos\.conf\.json|reverb-helper\/(main|runtime)\.cpp)$/,
    { packages: [DESKTOP_PKG] },
  ],
  // Desktop files read by Rust, mobile, or version checks.
  [/^apps\/desktop\/src\/lib\/callHint\.txt$/, { rust: true }],
  [/^apps\/desktop\/scripts\/reverb-helper\.mjs$/, { rust: true }],
  [/^apps\/desktop\/public\/logo\.png$/, { packages: [MOBILE_PKG] }],
  [/^apps\/desktop\/src\/whats-new\//, { versions: true }],
  // Mobile files read by Rust, desktop, or site.
  [/^apps\/mobile\/native\/desk-iroh\/src\/lib\.rs$/, { rust: true }],
  [/^apps\/mobile\/app\.json$/, { packages: [DESKTOP_PKG], versions: true }],
  [/^apps\/mobile\/src\/privacyPolicy\.ts$/, { site: true }],
  // Protocol file embedded into Rust via include_str!.
  [/^packages\/protocol\/push-server\.json$/, { rust: true }],
  // Guardian eval fixture embedded into Rust tests via include_str!.
  [/^eval\/guardian_v1\.jsonl$/, { rust: true }],
  // push-server/src/index.js is inspected by apps/mobile/src/report.test.ts.
  [/^push-server\//, { packages: [MOBILE_PKG] }],
  // Scripts consumed by specific suites.
  [/^scripts\/(check-versions|whats-new)\.mjs$/, { versions: true, scripts: true }],
  [/^scripts\/verify-privacy-policy\.mjs$/, { packages: [MOBILE_PKG], site: true, scripts: true }],
  [/^scripts\/(release-meta|check-manager)\.mjs$/, { packages: [DESKTOP_PKG], scripts: true }],
  [
    /^scripts\/(dev-phone\.sh|verify-android-apk\.mjs|verify-android-manifest\.mjs|verify-report-server\.mjs|release-mobile\.sh|publish-mobile\.sh|store-upload\.mjs)$/,
    { packages: [MOBILE_PKG], scripts: true },
  ],
  // Other workflows read by unit tests or affecting Rust release cache.
  [/^\.github\/workflows\/release\.yml$/, { packages: [DESKTOP_PKG], scripts: true }],
  [/^\.github\/workflows\/mobile-release\.yml$/, { packages: [MOBILE_PKG] }],
  [/^\.github\/workflows\/release-cache\.yml$/, { rust: true }],
];

function readWorkspace(rootDir = root) {
  const patterns = [];
  let inPackages = false;
  for (const line of fs.readFileSync(path.join(rootDir, "pnpm-workspace.yaml"), "utf8").split(/\r?\n/)) {
    if (/^\S/.test(line)) inPackages = line.startsWith("packages:");
    const entry = inPackages && line.match(/^\s+-\s+["']?([^"'\s]+)/);
    if (entry) patterns.push(entry[1]);
  }

  const dirs = patterns.flatMap((pattern) => {
    if (!pattern.endsWith("/*")) return [pattern];
    const parent = pattern.slice(0, -2);
    const parentPath = path.join(rootDir, parent);
    if (!fs.existsSync(parentPath)) return [];
    return fs
      .readdirSync(parentPath, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => `${parent}/${entry.name}`)
      .sort();
  });

  const packages = [];
  for (const dir of dirs) {
    const manifestPath = path.join(rootDir, dir, "package.json");
    if (!fs.existsSync(manifestPath)) continue;
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    const deps = {
      ...manifest.dependencies,
      ...manifest.devDependencies,
      ...manifest.peerDependencies,
    };
    packages.push({
      name: manifest.name,
      dir,
      hasTest: Boolean(manifest.scripts?.test),
      hasTypecheck: Boolean(manifest.scripts?.typecheck),
      deps: Object.keys(deps).filter((dep) => String(deps[dep]).startsWith("workspace:")),
    });
  }
  return packages;
}

function readCargoVersion(text) {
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
  return null;
}

function parseManifestVersion(manifest, text) {
  if (typeof text !== "string") return null;
  if (manifest.kind === "cargo") return readCargoVersion(text);
  const data = JSON.parse(text);
  if (manifest.kind === "expo-json") {
    return typeof data?.expo?.version === "string" ? data.expo.version : null;
  }
  return typeof data?.[manifest.field] === "string" ? data[manifest.field] : null;
}

/**
 * Returns true if any changed version manifest carries a different version in
 * HEAD than in base. Fails open (returns true) if a changed manifest cannot be
 * read or parsed, so a release commit can never skip full cross-OS checks.
 */
function isReleaseVersionBump(files, readBase, readHead) {
  if (!Array.isArray(files)) return true;
  const touched = VERSION_MANIFESTS.filter((m) => files.includes(m.path));
  if (touched.length === 0) return false;
  for (const manifest of touched) {
    try {
      const baseVer = parseManifestVersion(manifest, readBase(manifest.path));
      const headVer = parseManifestVersion(manifest, readHead(manifest.path));
      if (!baseVer || !headVer || baseVer !== headVer) {
        return true;
      }
    } catch {
      return true;
    }
  }
  return false;
}

function detectReleaseBumpInGit(files, baseRef, rootDir = root) {
  const readBase = (relPath) =>
    execFileSync("git", ["show", `${baseRef}:${relPath}`], {
      cwd: rootDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  const readHead = (relPath) => fs.readFileSync(path.join(rootDir, relPath), "utf8");
  return isReleaseVersionBump(files, readBase, readHead);
}

function applyExtraEffects(file, state) {
  let matched = false;
  for (const [pattern, effect] of EXTRA_EFFECTS) {
    if (!pattern.test(file)) continue;
    matched = true;
    if (effect.packages) {
      for (const pkg of effect.packages) state.affected.add(pkg);
    }
    if (effect.rust) state.rust = true;
    if (effect.android) state.android = true;
    if (effect.site) state.site = true;
    if (effect.scripts) state.scripts = true;
    if (effect.versions) state.versions = true;
    if (effect.screens) state.screens = true;
  }
  return matched;
}

function classifyFile(file, roots, state) {
  const normalized = file.replace(/\\/g, "/");
  const extraMatched = applyExtraEffects(normalized, state);

  if (INERT.some((pattern) => pattern.test(normalized))) {
    return true;
  }
  if (RUNS_EVERYTHING.some((pattern) => pattern.test(normalized))) {
    return false;
  }
  // Any workspace package.json can alter dependencies, scripts, or versions.
  if (path.posix.basename(normalized) === "package.json") {
    return false;
  }
  if (SITE.test(normalized)) {
    state.site = true;
    return true;
  }
  if (SCREENS.test(normalized)) {
    state.screens = true;
    return true;
  }
  if (RUST_DESKTOP.test(normalized)) {
    state.rust = true;
    return true;
  }
  if (RUST_SERVE.test(normalized)) {
    state.rust = true;
    return true;
  }
  if (ANDROID_NATIVE.test(normalized)) {
    state.android = true;
    state.affected.add(MOBILE_PKG);
    return true;
  }
  if (SCRIPTS.test(normalized)) {
    state.scripts = true;
    return true;
  }
  // eval/ python scripts are not run by GitHub CI; guardian_v1.jsonl is handled via EXTRA_EFFECTS.
  if (/^eval\//.test(normalized)) {
    return true;
  }

  let end = normalized.lastIndexOf("/");
  while (end > 0) {
    const owner = roots.get(normalized.slice(0, end));
    if (owner) {
      state.affected.add(owner.name);
      return true;
    }
    end = normalized.lastIndexOf("/", end - 1);
  }
  return extraMatched;
}

function decide(files, packages, options = {}) {
  const fullFlag = Boolean(options.full);
  const allOs = Boolean(options.allOs);
  const all = new Set(packages.map((pkg) => pkg.name));
  const roots = new Map(packages.map((pkg) => [pkg.dir, pkg]));

  const state = {
    affected: new Set(),
    rust: false,
    android: false,
    site: false,
    scripts: false,
    versions: false,
    screens: false,
  };

  let everything = fullFlag || files === null;
  const reasons = [];
  if (fullFlag) reasons.push("full mode requested");
  if (files === null) reasons.push("changed file list unavailable");

  for (const file of files ?? []) {
    if (!classifyFile(file, roots, state)) {
      everything = true;
      reasons.push(file);
    }
  }

  if (everything) {
    state.affected = all;
    state.rust = true;
    state.android = true;
    state.site = true;
    state.scripts = true;
    state.versions = true;
  } else {
    let grew = true;
    while (grew) {
      grew = false;
      for (const pkg of packages) {
        if (!state.affected.has(pkg.name) && pkg.deps.some((dep) => state.affected.has(dep))) {
          state.affected.add(pkg.name);
          grew = true;
        }
      }
    }
  }

  const affectedSorted = [...state.affected].sort();
  const buildWeb = everything || state.affected.has(DESKTOP_PKG);

  // `pnpm build:web` runs `tsc --noEmit` for @desk2/desktop, so exclude it from
  // the separate `typecheck` pass whenever `build_web` runs.
  const typecheckPackages = packages
    .filter((pkg) => pkg.hasTypecheck && state.affected.has(pkg.name) && !(buildWeb && pkg.name === DESKTOP_PKG))
    .map((pkg) => pkg.name);

  const testPackages = packages
    .filter((pkg) => pkg.hasTest && state.affected.has(pkg.name))
    .map((pkg) => pkg.name);

  const screensOnly = !everything && state.screens && !state.affected.has(DESKTOP_PKG);
  const versions = everything || state.versions;
  const site = everything || state.site;
  const scripts = everything || state.scripts;
  const rust = everything || state.rust;
  const android = everything || state.android;

  const jsCheck = versions || typecheckPackages.length > 0 || buildWeb || site || scripts || screensOnly;
  const jsTest = testPackages.length > 0;
  const jsCheckNeedsInstall = typecheckPackages.length > 0 || buildWeb || scripts || screensOnly;

  const jsOs = allOs ? ALL_OS : LINUX_ONLY;
  const rustOs = allOs ? ALL_OS : LINUX_AND_WINDOWS;

  return {
    affected: affectedSorted,
    reasons,
    outputs: {
      full: everything,
      all_os: allOs,
      versions,
      build_web: buildWeb,
      typecheck_packages: typecheckPackages.join(" "),
      test_packages: testPackages.join(" "),
      screens_only: screensOnly,
      site,
      scripts,
      js_check: jsCheck,
      js_check_install: jsCheckNeedsInstall,
      js_test: jsTest,
      rust,
      android,
      js_os: JSON.stringify(jsOs),
      rust_os: JSON.stringify(rustOs),
    },
  };
}

function main() {
  const args = process.argv.slice(2);
  const pathsIndex = args.indexOf("--paths");
  const baseRefIndex = args.indexOf("--base-ref");
  const files =
    pathsIndex === -1
      ? null
      : fs
          .readFileSync(args[pathsIndex + 1], "utf8")
          .split("\0")
          .filter(Boolean);

  let full = args.includes("--full");
  let allOs = args.includes("--all-os");

  if (args.includes("--check-release")) {
    const baseRef = baseRefIndex === -1 ? null : args[baseRefIndex + 1];
    const releaseBump = !baseRef || files === null ? true : detectReleaseBumpInGit(files, baseRef);
    if (releaseBump) {
      console.error("Release version bump detected (or base unreadable): running full matrix on all OSes.");
      full = true;
      allOs = true;
    }
  }

  const { affected, reasons, outputs } = decide(files, readWorkspace(), { full, allOs });
  if (reasons.length > 0) console.error(`Runs everything because: ${reasons.join(", ")}`);
  console.error(`Affected packages: ${affected.join(", ") || "none"}`);
  for (const [key, value] of Object.entries(outputs)) {
    console.log(`${key}=${value}`);
  }
}

module.exports = {
  VERSION_MANIFEST_PATHS,
  readWorkspace,
  readCargoVersion,
  parseManifestVersion,
  isReleaseVersionBump,
  decide,
};

if (require.main === module) main();
