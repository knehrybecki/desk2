#!/usr/bin/env node
// pnpm check: runs the checks that a change needs, and skips those that already passed on exactly the same code.
//
//   pnpm check                 what the change against the base branch can break (with uncommitted files)
//   pnpm check --full          everything: once before a merge and before a release
//   pnpm check --list          only say what would run and why
//   pnpm check --force         run again also what already passed
//   pnpm check --base <ref>    compare with this branch instead of the nearest release/* or main
//   pnpm check --only js|rust  one half; the other is left out and named in the summary
//   pnpm check --local         with --full: do not hand the interface tests to ~/.local/bin/colab-test
//   pnpm check --workers <n>   vitest workers (default 4)
//
// Any doubt runs more, never less: a shared config, the protocol, a dependency, an unknown file or an import
// that cannot be followed runs everything. Tests that read files by themselves (node:fs, import.meta.glob)
// are invisible to the import graph, so they run with every change.
import { createHash } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
/** Started as a command, not imported by its test. */
const RUNS = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href;
/** Raise it when a step changes in a way that its command line does not show. */
const MEMORY_VERSION = 1;
/** Some tests look at the clock, so a pass does not count for ever. */
const MEMORY_DAYS = 7;

export const APPS = { desktop: "apps/desktop", mobile: "apps/mobile" };
export const CRATES = {
  // The tests mostly wait for git, tmux and scripts, so eight at once use about two cores.
  "rust:desktop": { dir: "apps/desktop/src-tauri", args: ["test", "--lib", "--", "--test-threads=8"], fullArgs: ["test", "--", "--test-threads=8"] },
  "rust:fans": { dir: "apps/desktop/src-tauri/fans-helper", args: ["test"], only: "darwin" },
  "rust:serve": { dir: "apps/serve", args: ["test"], not: "win32" },
  "rust:phone": { dir: "apps/mobile/native/desk-iroh", args: ["test", "--lib"] },
};

/** A change here can break anything. */
const EVERYTHING = [
  /(^|\/)package(-lock)?\.json$/, /^pnpm-(lock|workspace)\.yaml$/, /(^|\/)\.npmrc$/, /^patches\//,
  /(^|\/)tsconfig[^/]*\.json$/, /(^|\/)vite(st)?\.config\.[^/]+$/,
  /(^|\/)Cargo\.(toml|lock)$/, /(^|\/)rust-toolchain[^/]*$/, /(^|\/)\.cargo\//,
  /^packages\//, /^scripts\/check(\.test)?\.mjs$/,
];
/** Known places outside the apps and crates: the import graph and the tests that read files cover them. */
const KNOWN = [/^docs\//, /^eval\//, /^scripts\//, /^site\//, /^push-server\//, /^\.github\//, /^[^/]+\.md$/, /^LICENSE$/, /^\.git(ignore|attributes)$/];

const CODE = /\.[mc]?[jt]sx?$/;
const TEST = /\.test\.[mc]?[jt]sx?$/;
const READS_FILES = /["'](node:)?(fs|child_process)(\/promises)?["']|import\.meta\.glob/;

/** The app a file belongs to. Rust inside the desktop app is not part of its interface. */
export const appOf = (file) => {
  if (Object.values(CRATES).some((c) => file.startsWith(`${c.dir}/`))) return null;
  return Object.keys(APPS).find((app) => file.startsWith(`${APPS[app]}/`)) ?? null;
};
const crateOf = (file) => Object.keys(CRATES).filter((id) => file.startsWith(`${CRATES[id].dir}/`))
  .sort((a, b) => CRATES[b].dir.length - CRATES[a].dir.length)[0] ?? null;

/**
 * Who imports whom, over the interface code. `importers` maps a file to the files that import it, `broken` lists
 * imports of our own files that lead nowhere, `readers` are the tests that also read files by themselves.
 */
export function importGraph(files, read, ts) {
  const known = new Set(files);
  const importers = new Map();
  const broken = [];
  const readers = new Set();
  const resolve = (from, name) => {
    const clean = name.replace(/\?.*$/, "");
    let base;
    if (clean.startsWith(".")) base = path.posix.join(path.posix.dirname(from), clean);
    else if (clean.startsWith("@/")) base = `${APPS.desktop}/src/${clean.slice(2)}`;
    else if (clean === "@desk2/protocol") base = "packages/protocol/src/index.ts";
    else if (clean.startsWith("@desk2/protocol/")) base = `packages/protocol/${clean.slice("@desk2/protocol/".length)}`;
    else return null; // a package from the lock file
    const found = [base, ...["ts", "tsx", "mts", "js", "jsx", "mjs", "d.ts", "json"].flatMap((e) => [`${base}.${e}`, `${base}/index.${e}`])]
      .filter((f) => known.has(f));
    if (!found.length) return [];
    const types = found[0].replace(/\.([mc]?)js$/, ".d.$1ts");
    return known.has(types) && types !== found[0] ? [found[0], types] : [found[0]];
  };
  for (const file of files.filter((f) => CODE.test(f) && (appOf(f) || f.startsWith("packages/") || f.startsWith("scripts/")))) {
    const text = read(file);
    if (TEST.test(file) && READS_FILES.test(text)) readers.add(file);
    const names = ts.preProcessFile(text, true, true).importedFiles.map((i) => i.fileName);
    for (const m of text.matchAll(/\bvi\.\w+(?:<[^(]*>)?\(\s*["']([^"']+)["']/g)) names.push(m[1]);
    for (const name of new Set(names)) {
      const to = resolve(file, name);
      if (!to) continue;
      if (!to.length) broken.push(`${file} -> ${name}`);
      for (const f of to) importers.set(f, (importers.get(f) ?? new Set()).add(file));
    }
  }
  return { importers, broken, readers };
}

/** The files themselves and everything that imports them, directly or not. */
export function reach(changed, importers) {
  const seen = new Set(changed);
  const queue = [...changed];
  for (let f = queue.pop(); f !== undefined; f = queue.pop()) {
    for (const by of importers.get(f) ?? []) if (!seen.has(by)) { seen.add(by); queue.push(by); }
  }
  return seen;
}

/** Files outside a crate that are compiled into it. The changelog is only shown to the user, so no Rust test can depend on it. */
export function rustIncludes(files, read) {
  const out = { "rust:desktop": new Set(), "rust:fans": new Set(), "rust:serve": new Set(), "rust:phone": new Set() };
  let changelog = 0;
  for (const file of files.filter((f) => f.endsWith(".rs"))) {
    const crate = crateOf(file);
    if (!crate) continue;
    const text = read(file);
    changelog += text.split("CHANGELOG.md").length - 1;
    const near = [...text.matchAll(/include(?:_str|_bytes)?!\(\s*"([^"]+)"/g)].map((m) => path.posix.join(path.posix.dirname(file), m[1]));
    // Paths from the folder of the crate, also those that a test opens while it runs.
    const own = [...text.matchAll(/(?:CARGO_MANIFEST_DIR"\)\s*,\s*"\/|\.join\(\s*")(\.\.\/[^"]+)"/g)].map((m) => path.posix.join(CRATES[crate].dir, m[1]));
    for (const to of [...near, ...own]) if (crateOf(to) !== crate) out[crate].add(to);
  }
  if (changelog === 1) out["rust:desktop"].delete("CHANGELOG.md");
  return out;
}

/** What to run for a change. `changed` is null for everything. */
export function plan({ changed, files, graph, includes, platform = process.platform }) {
  const steps = [];
  const add = (id, why, more = {}) => steps.push({ id, why, ...more });
  const crates = Object.keys(CRATES).filter((id) => (!CRATES[id].only || CRATES[id].only === platform) && CRATES[id].not !== platform);
  const tests = Object.fromEntries(Object.keys(APPS).map((app) => [app, files.filter((f) => TEST.test(f) && appOf(f) === app)]));

  let everything = changed === null ? "--full" : null;
  if (changed) {
    const shared = changed.find((f) => EVERYTHING.some((r) => r.test(f)));
    const unknown = changed.find((f) => !appOf(f) && !crateOf(f) && !KNOWN.some((r) => r.test(f)) && !EVERYTHING.some((r) => r.test(f)));
    if (shared) everything = `${shared} can change everything`;
    else if (unknown) everything = `${unknown} is not known to this script`;
    else if (graph.broken.length) everything = `an import leads nowhere: ${graph.broken[0]}`;
  }
  if (everything) {
    add("versions", everything);
    for (const p of ["protocol", ...Object.keys(APPS)]) add(`types:${p}`, everything);
    for (const app of Object.keys(APPS)) add(`test:${app}`, everything);
    for (const id of ["test:scripts", "test:push-server", "test:eval", "build:web", ...crates, "gradle"]) add(id, everything);
    return steps;
  }
  if (!changed.length) return steps;

  add("versions", "always");
  add("test:scripts", "always", { quick: true });
  const touched = reach(changed, graph.importers);
  for (const app of Object.keys(APPS)) {
    const typed = changed.filter((f) => CODE.test(f) || f.endsWith(".json"));
    const cause = typed.find((f) => appOf(f) === app || [...reach([f], graph.importers)].some((g) => appOf(g) === app));
    if (cause) add(`types:${app}`, cause);
    // Nobody imports it, so nothing says what depends on it.
    const loose = changed.find((f) => appOf(f) === app && !TEST.test(f) && !graph.importers.has(f));
    if (loose) { add(`test:${app}`, `${loose} is not imported anywhere`); continue; }
    const chosen = tests[app].filter((t) => touched.has(t) || graph.readers.has(t));
    if (!chosen.length) continue;
    if (chosen.length === tests[app].length) add(`test:${app}`, "all tests depend on the change");
    else add(`test:${app}`, `${chosen.length} of ${tests[app].length} test files`, { tests: chosen });
  }
  const push = changed.find((f) => f.startsWith("push-server/"));
  if (push) add("test:push-server", push);
  const evals = changed.find((f) => f.startsWith("eval/"));
  if (evals) add("test:eval", evals);
  for (const id of crates) {
    const cause = changed.find((f) => (crateOf(f) === id && !f.endsWith(".md")) || includes[id].has(f));
    if (cause) add(id, cause);
  }
  const kotlin = changed.find((f) => /^apps\/mobile\/(modules\/[^/]+\/(android|expo-module)|native\/)/.test(f));
  if (kotlin) add("gradle", kotlin);
  return steps;
}

// --- git -------------------------------------------------------------------------------------------------------

const git = (args, env) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...env } });
const tryGit = (args) => { try { return git(args).trim(); } catch { return ""; } };
const list = (out) => out.split("\0").filter(Boolean);

/** The branch this one started from: of release/* and main, the one with the fewest commits of ours after it. */
export function nearestBase(run = tryGit) {
  const own = run(["rev-parse", "--abbrev-ref", "HEAD"]);
  const refs = run(["for-each-ref", "--format=%(refname:short)", "refs/heads/release", "refs/heads/main", "refs/remotes"])
    .split("\n").filter((r) => r && r !== own && /(^|\/)(main|release\/[^/]+)$/.test(r) && !r.endsWith(`/${own}`));
  let best = null;
  for (const ref of refs) {
    const from = run(["merge-base", "HEAD", ref]);
    if (!from) continue;
    const ahead = Number(run(["rev-list", "--count", `${from}..HEAD`]));
    if (!best || ahead < best.ahead) best = { ref, from, ahead };
  }
  return best;
}

/** Every file of the working copy with the hash of its content, as if all of it were committed. Leaves the real index alone. */
function snapshot() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "desk-check-"));
  try {
    const at = (what) => path.resolve(ROOT, git(["rev-parse", "--git-path", what]).trim());
    const index = at("index");
    const copy = path.join(tmp, "index");
    fs.copyFileSync(index, copy);
    // Preserve the real index mtime so git's racy-git check still re-hashes same-second edits.
    const st = fs.statSync(index);
    fs.utimesSync(copy, st.atime, st.mtime);
    fs.mkdirSync(path.join(tmp, "objects"));
    const env = { GIT_INDEX_FILE: copy, GIT_OBJECT_DIRECTORY: path.join(tmp, "objects"), GIT_ALTERNATE_OBJECT_DIRECTORIES: at("objects") };
    git(["add", "-A"], env);
    return new Map(list(git(["ls-files", "-s", "-z"], env)).map((l) => { const [meta, file] = l.split("\t"); return [file, meta]; }));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// --- memory ----------------------------------------------------------------------------------------------------

const sha = (text) => createHash("sha256").update(text).digest("hex");
const fileSha = (file) => { try { return sha(fs.readFileSync(path.join(ROOT, file))); } catch { return "none"; } };
const version = (cmd, ...args) => { try { return execFileSync(cmd, args, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return "none"; } };

/** Shared by all worktrees of this repository on this computer. */
const memoryDir = () => path.join(path.resolve(ROOT, git(["rev-parse", "--git-common-dir"]).trim()), "desk-check");

const ENV = /^(CARGO_(?!TARGET_DIR$|HOME$|MAKEFLAGS$)|RUST|NODE_OPTIONS$|NODE_ENV$|CI$|TZ$|LANG$|LC_|VITE|DESK_|CC$|CFLAGS$|LDFLAGS$|SDKROOT$|MACOSX_DEPLOYMENT_TARGET$)/;
/** What Desk tells the session that it runs differs from session to session, and no check may depend on it. */
const SESSION = /^DESK_(MCP_\w+|SLUG|STATE_DIR|(API_)?ACCOUNT|MIRROR_ID|STATUSLINE|PROMPT_EDITOR|ORIG_VISUAL)$/;
for (const name of Object.keys(process.env)) if (RUNS && SESSION.test(name)) delete process.env[name];
const environment = () => Object.keys(process.env).filter((k) => ENV.test(k)).sort().map((k) => `${k}=${sha(process.env[k] ?? "")}`).join("\n");

function keyOf(step, tree, includes) {
  const parts = [MEMORY_VERSION, step.id, step.shell ?? JSON.stringify([step.cmd, step.args]), process.platform, process.arch, os.release(), environment()];
  const crate = CRATES[step.id];
  const lines = [...tree].filter(([f]) => !crate || f === "pnpm-lock.yaml" || includes[step.id].has(f) || (crateOf(f) === step.id && !f.endsWith(".md")));
  parts.push(lines.map(([f, meta]) => `${f} ${meta}`).join("\n"));
  // Not in git, yet the tests see them: what is installed and the helpers built beside the app.
  parts.push(fileSha("node_modules/.pnpm/lock.yaml"));
  const helpers = `${CRATES["rust:desktop"].dir}/binaries`;
  try { for (const f of fs.readdirSync(path.join(ROOT, helpers)).sort()) parts.push(`${f} ${fileSha(`${helpers}/${f}`)}`); } catch { /* none built */ }
  parts.push(process.version, version("git", "--version"));
  // The Rust tests start these programs. None of them needs the network or looks at the home folder; those that do are #[ignore]d.
  if (crate) parts.push(version("rustc", "-vV"), version("cargo", "-V"), version("node", "--version"), version("tmux", "-V"), version("python3", "--version"), fs.existsSync(path.join(os.homedir(), ".cargo/config.toml")) ? sha(fs.readFileSync(path.join(os.homedir(), ".cargo/config.toml"))) : "");
  return sha(parts.join("\0"));
}

const recall = (key) => {
  try {
    const was = JSON.parse(fs.readFileSync(path.join(memoryDir(), `${key}.json`), "utf8"));
    return Date.now() - Date.parse(was.at) < MEMORY_DAYS * 864e5 ? was : null;
  } catch { return null; }
};

function remember(key, entry) {
  try {
    const dir = memoryDir();
    fs.mkdirSync(dir, { recursive: true });
    for (const f of fs.readdirSync(dir)) {
      const file = path.join(dir, f);
      if (Date.now() - fs.statSync(file).mtimeMs > MEMORY_DAYS * 864e5) fs.rmSync(file, { force: true });
    }
    const tmp = path.join(dir, `${key}.${process.pid}.tmp`);
    fs.writeFileSync(tmp, JSON.stringify(entry, null, 1));
    fs.renameSync(tmp, path.join(dir, `${key}.json`));
  } catch (e) { console.log(`  (not remembered: ${e.message})`); }
}

// --- running ---------------------------------------------------------------------------------------------------

const COLAB = path.join(os.homedir(), ".local/bin/colab-test");
const JS = /^(versions|types:|test:|build:)/;

/** Fills in the command of a step. A step without one cannot run here; `missing` says why. */
function command(step, { full, workers }) {
  const [kind, name] = step.id.split(":");
  const pnpm = (dir, ...args) => ({ cmd: "pnpm", args, dir, lane: kind === "types" ? "types" : "tests" });
  if (step.id === "versions") return { cmd: "node", args: ["scripts/check-versions.mjs"], dir: ".", lane: "types", memory: false };
  if (kind === "types") {
    const dir = APPS[name] ?? `packages/${name}`;
    // Relative, so that the same code has the same command in every worktree.
    const info = `../../node_modules/.cache/desk-check/${name}.tsbuildinfo`;
    return pnpm(dir, "exec", "tsc", "--noEmit", ...(full ? [] : ["--incremental", "--tsBuildInfoFile", info]));
  }
  // Vite reads these by itself. They are not in git, so nothing would tell that they changed.
  const dotenv = (app) => fs.readdirSync(path.join(ROOT, APPS[app])).some((f) => /^\.env(?!.*example)/.test(f)) && { memory: false };
  if (step.id === "build:web") return { ...pnpm(".", "build:web"), lane: "build", ...dotenv("desktop") };
  if (step.id === "test:scripts") {
    const files = ["scripts", "site"].flatMap((d) => fs.readdirSync(path.join(ROOT, d)).filter((f) => f.endsWith(".test.mjs")).map((f) => `${d}/${f}`))
      .filter((f) => !step.quick || f !== "scripts/check.test.mjs"); // only this script can break it
    return { cmd: "node", args: ["--test", "scripts/check-manager.mjs", ...files], dir: ".", lane: "types" };
  }
  if (step.id === "test:push-server") {
    if (!fs.existsSync(path.join(ROOT, "push-server/node_modules"))) return { missing: "install its packages first: npm ci --prefix push-server" };
    return { cmd: "npm", args: ["test"], dir: "push-server", lane: "tests", memory: false };
  }
  if (step.id === "test:eval" && version("python3", "--version") === "none") return { missing: "python3 is not installed" };
  if (step.id === "test:eval") return { cmd: "python3", args: ["-B", "-m", "unittest", "test_guardian_eval"], dir: "eval", lane: "types", memory: false };
  if (kind === "test") {
    return { ...pnpm(APPS[name], "exec", "vitest", "run", `--maxWorkers=${workers}`, ...(step.tests ?? []).map((t) => t.slice(APPS[name].length + 1))), ...dotenv(name) };
  }
  if (step.id === "gradle") {
    const dir = "apps/mobile/android";
    if (!fs.existsSync(path.join(ROOT, dir, "gradlew"))) return { missing: "the Android project is not generated here, see docs/ANDROID.md; then ./gradlew :desk-iroh:testDebugUnitTest" };
    // The tests run on this computer, so one processor type of the phones is enough.
    const args = [":desk-iroh:testDebugUnitTest", "-PreactNativeArchitectures=arm64-v8a", "--max-workers=4"];
    // Where Android Studio puts them on a Mac.
    const usual = { JAVA_HOME: "/Applications/Android Studio.app/Contents/jbr/Contents/Home", ANDROID_HOME: path.join(os.homedir(), "Library/Android/sdk") };
    const env = Object.fromEntries(Object.entries(usual).filter(([k, v]) => !process.env[k] && fs.existsSync(v)));
    return { cmd: "./gradlew", args, dir, env, lane: "rust", memory: false };
  }
  const crate = CRATES[step.id];
  return { cmd: "cargo", args: full ? crate.fullArgs ?? crate.args : crate.args, dir: crate.dir, lane: "rust" };
}

const seconds = (ms) => `${(ms / 1000).toFixed(ms < 9950 ? 1 : 0)} s`;
const children = new Set();

function execute(step) {
  return new Promise((done) => {
    const from = Date.now();
    const child = spawn(step.cmd, step.args, { cwd: path.join(ROOT, step.dir), stdio: ["ignore", "pipe", "pipe"], shell: process.platform === "win32", env: { ...process.env, ...step.env } });
    children.add(child);
    const out = [];
    for (const s of [child.stdout, child.stderr]) s.on("data", (d) => out.push(d));
    const alive = setInterval(() => console.log(`… ${step.id}: ${seconds(Date.now() - from)}, still running`), 60_000);
    const end = (code, extra = "") => { clearInterval(alive); children.delete(child); done({ code, ms: Date.now() - from, out: Buffer.concat(out).toString("utf8") + extra }); };
    child.on("error", (e) => end(127, `${e.message}\n`));
    child.on("close", (code, signal) => end(code ?? 1, signal ? `ended by ${signal}\n` : ""));
  });
}

function options(argv) {
  const o = { full: false, list: false, force: false, local: false, base: null, only: null, workers: 4 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") continue;
    if (["--full", "--list", "--force", "--local"].includes(a)) o[a.slice(2)] = true;
    else if (["--base", "--only", "--workers"].includes(a) && argv[i + 1]) o[a.slice(2)] = argv[++i];
    else throw new Error(`unknown option ${a}; the options are at the top of scripts/check.mjs`);
  }
  if (o.only && !["js", "rust"].includes(o.only)) throw new Error("--only takes js or rust");
  o.workers = Number(o.workers);
  if (!Number.isInteger(o.workers) || o.workers < 1) throw new Error("--workers takes a number");
  return o;
}

async function main() {
  const o = options(process.argv.slice(2));
  const ts = createRequire(path.join(ROOT, "package.json"))("typescript");
  const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
  const tree = snapshot();
  const files = [...tree.keys()].filter((f) => fs.existsSync(path.join(ROOT, f)));
  const includes = rustIncludes(files, read);

  let changed = null;
  if (!o.full) {
    const base = o.base ? { ref: o.base, from: tryGit(["merge-base", "HEAD", o.base]) } : nearestBase();
    if (o.base && !base.from) throw new Error(`no common commit with ${o.base}`);
    if (!base) console.log("No release/* or main to compare with: running everything.");
    else {
      changed = [...new Set([...list(git(["diff", "--name-only", "--no-renames", "-z", base.from])), ...list(git(["ls-files", "-o", "--exclude-standard", "-z"]))])].sort();
      console.log(`Compared with ${base.ref} (${base.from.slice(0, 8)}): ${changed.length} changed file${changed.length === 1 ? "" : "s"}.`);
      if (!changed.length) { console.log("Nothing changed, nothing to check. Everything: pnpm check --full"); return 0; }
    }
  }
  const graph = importGraph(files, read, ts);
  const all = plan({ changed, files, graph, includes });
  const full = changed === null;
  const half = (s) => (JS.test(s.id) ? "js" : "rust");
  const left = all.filter((s) => o.only && half(s) !== o.only);
  let steps = all.filter((s) => !left.includes(s)).map((s) => ({ ...s, ...command(s, { full, workers: o.workers }) }));

  const known = (s) => {
    if (s.missing || s.memory === false) return null;
    s.key = keyOf(s, tree, includes);
    // A full run of the same step on the same code covers a selection of it.
    s.covers = [s.key, ...(full ? [] : [{ ...s, ...command({ id: s.id, why: "" }, { full: true, workers: o.workers }) }].map((f) => keyOf(f, tree, includes)))];
    return o.force ? null : s.covers.map(recall).find(Boolean) ?? null;
  };
  for (const s of steps) s.was = known(s);

  // The interface half of a full run leaves this computer when the helper for that is installed.
  const remote = full && !o.local && fs.existsSync(COLAB) && steps.some((s) => half(s) === "js" && s.cmd && !s.was && s.memory !== false);
  if (remote) {
    const colab = { id: "js:colab", why: "the interface half on another machine", cmd: COLAB, args: ["--", "node scripts/check.mjs --full --only js --local"], dir: ".", lane: "tests" };
    colab.was = known(colab);
    colab.instead = steps.filter((s) => half(s) === "js");
    steps = [colab, ...steps.filter((s) => half(s) !== "js")];
  }

  const when = (was) => `passed ${new Date(was.at).toLocaleString("sv-SE").slice(0, 16)} in ${was.where} (${was.branch}, ${seconds(was.ms)})`;
  if (o.list) {
    for (const s of steps) console.log(`${s.id}: ${s.was ? when(s.was) : s.missing ? `cannot run here: ${s.missing}` : `${s.cmd} ${s.args.slice(0, 6).join(" ")}${s.args.length > 6 ? " …" : ""}  [${s.why}]`}`);
    return 0;
  }

  const results = [];
  const branch = tryGit(["rev-parse", "--abbrev-ref", "HEAD"]);
  const one = async (s) => {
    if (s.missing) { console.log(`- ${s.id}: NOT RUN, ${s.missing}`); results.push({ s, skipped: true }); return; }
    if (s.was) { console.log(`= ${s.id}: ${when(s.was)}, same code, not repeated (--force repeats)`); results.push({ s }); return; }
    const r = await execute(s);
    if (s.id === "js:colab" && r.code === 125) {
      console.log("- js:colab: no machine there (125), running here with two workers");
      const here = s.instead.map((x) => ({ ...x, ...command(x, { full, workers: 2 }) }));
      for (const x of here) x.was = known(x);
      await lanes(here);
      return;
    }
    results.push({ s, r });
    if (r.code) { console.log(`✗ ${s.id}: failed with ${r.code} after ${seconds(r.ms)}\n${r.out.trimEnd()}\n`); return; }
    const summary = r.out.replace(/\u001b\[[0-9;]*m/g, "").split("\n").filter((l) => /^\s*Tests\s+\d|^test result: .* [1-9]\d* passed/.test(l)).map((l) => l.trim().replace(/\s+/g, " ").slice(0, 110));
    console.log(`✓ ${s.id}: ${seconds(r.ms)}${summary.length ? `, ${summary.join("; ")}` : ""}`);
    if (s.key) s.passed = { step: s.id, command: [s.cmd, ...s.args].join(" "), at: new Date().toISOString(), where: ROOT, branch, commit: tryGit(["rev-parse", "HEAD"]), ms: r.ms };
  };
  const lanes = (todo) => Promise.all(["types", "tests", "build", "rust"].map(async (lane) => {
    for (const s of todo.filter((x) => (x.lane ?? "types") === lane)) await one(s);
  }));
  const from = Date.now();
  await lanes(steps);

  // Only what was tested may be remembered: nothing, when a file changed meanwhile.
  const passed = [...new Set(results.map((x) => x.s))].filter((s) => s.passed);
  if (passed.length) {
    const now = snapshot();
    const moved = [];
    for (const s of passed) {
      if (keyOf(s, now, includes) === s.key) remember(s.key, s.passed);
      else moved.push(s.id);
    }
    if (moved.length) console.log(`Files changed during the run, not remembered: ${moved.join(", ")}`);
  }
  const failed = results.filter((x) => x.r?.code).map((x) => x.s.id);
  const missing = results.filter((x) => x.skipped).map((x) => x.s.id);
  if (left.length) console.log(`Left out by --only ${o.only}: ${left.map((s) => s.id).join(", ")}`);
  console.log(`${failed.length ? `FAILED: ${failed.join(", ")}` : "OK"} in ${seconds(Date.now() - from)}${missing.length ? `; not run: ${missing.join(", ")}` : ""}${full ? "" : ". Before a merge: pnpm check --full"}`);
  return failed.length ? 1 : 0;
}

if (RUNS) {
  for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => { for (const c of children) c.kill(s); process.exit(130); });
  main().then((code) => { process.exitCode = code; }, (e) => { console.error(`check: ${e.message}`); process.exitCode = 2; });
}
