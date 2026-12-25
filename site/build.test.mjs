// node --test site/build.test.mjs — builds a copy of the page with a made-up release list.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { verifyPolicy } from "../scripts/verify-privacy-policy.mjs";
import { fill, render } from "./privacy.mjs";
import { pick } from "./releases.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const LINE = /^const androidTest = ".*";$/m;
const PLAY = "https://play.google.com/apps/testing/app.desk2.mobile";
const GROUP = "https://groups.google.com/g/desk-app-testers";
const group = (text) => `<a href="${GROUP}" target="_blank" rel="noopener">${text}</a>`;
const TESTFLIGHT = "https://testflight.apple.com/join/TkKX8mEb";

const asset = (name) => ({ name, browser_download_url: `https://example.test/${name}`, size: 1048576 });
const releases = [
  { tag_name: "v9.9.9", draft: false, prerelease: false, assets: ["desk.dmg", "desk-setup.exe", "desk.AppImage", "desk.deb"].map(asset) },
  // The phones' releases keep their file: the installed app updates itself from it. The page does not offer it.
  { tag_name: "mobile-v9.9.9", draft: false, prerelease: true, assets: [asset("desk-android.apk")] },
];
const pages = [
  { file: "index.html", join: "Zapisz się", soon: "Zapisy wkrótce", main: "Testuj na Androidzie", row: "Wersja testowa w Google Play", google: `Najpierw ${group("dołącz do grupy testerów")} kontem Google, którego używasz w Sklepie Play. Bez tego Google Play nie pokaże aplikacji.`, apple: "Potrzebna jest darmowa aplikacja TestFlight od Apple, w której można włączyć automatyczne aktualizacje." },
  { file: "en/index.html", join: "Join the test", soon: "Opens soon", main: "Test on Android", row: "Test version in Google Play", google: `First ${group("join the testers’ group")} with the Google account you use in the Play Store. Without it, Google Play does not show the app.`, apple: "You need Apple’s free TestFlight app, where you can turn on automatic updates." },
];

const CONTROLLER = { name: "Example & Person", email: "privacy@example.test" };

/** address: the Android test to build with; without it, the constant stays as in the repository. controller: what the file outside the repository holds, null when there is no file. */
function build(t, address, controller = CONTROLLER) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "desk-site-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const site = path.join(dir, "site");
  fs.cpSync(here, site, { recursive: true, filter: (f) => path.basename(f) !== "dist" });
  fs.cpSync(path.join(here, "..", "docs", "play-store"), path.join(dir, "docs", "play-store"), { recursive: true });
  const file = path.join(dir, "controller.json");
  if (controller) fs.writeFileSync(file, JSON.stringify(controller));
  const script = path.join(site, "build.mjs");
  const source = fs.readFileSync(script, "utf8");
  assert.match(source, LINE, "build.mjs has no androidTest constant");
  if (address !== undefined) fs.writeFileSync(script, source.replace(LINE, () => `const androidTest = ${JSON.stringify(address)};`));
  fs.writeFileSync(path.join(dir, "gh"), `#!/bin/sh\ncat <<'END'\n${JSON.stringify(releases)}\nEND\n`, { mode: 0o755 });
  const run = spawnSync(process.execPath, [script], { encoding: "utf8", env: { ...process.env, DESK_POLICY_CONTROLLER: file, PATH: `${dir}${path.delimiter}${process.env.PATH}` } });
  const dist = path.join(site, "dist");
  const read = (file) => fs.readFileSync(path.join(dist, file), "utf8").replaceAll("\u00a0", " ");
  /** Every file of the built page that is text. */
  const everything = () => fs.readdirSync(dist, { recursive: true }).filter((f) => /(\.(html|js|mjs|css)|_headers)$/.test(f)).map(read).join("\n");
  const data = (file) => JSON.parse(read(file).match(/<body data-text="([^"]*)"/)[1].replaceAll("&quot;", '"').replaceAll("&lt;", "<").replaceAll("&amp;", "&"));
  return { ...run, read, everything, data };
}
const row = (html, system) => html.match(new RegExp(`<li data-system="${system}">.*</li>`))[0];

test("the list of releases has no Android file, so GitHub's answer cannot bring one back", () => {
  const { version, found } = pick(releases);
  assert.equal(version, "9.9.9");
  assert.deepEqual(Object.keys(found), ["mac", "win", "linux", "deb"]);
});

test("the page as it is in the repository has no APK and leads to both tests", (t) => {
  const { status, stderr, read, everything, data } = build(t);
  assert.equal(status, 0, stderr);
  assert.doesNotMatch(everything(), /\.apk/i);
  for (const p of pages) {
    const html = read(p.file);
    assert.equal(row(html, "android"), `<li data-system="android"><div><b>Android</b><span>${p.row}</span></div><a href="${PLAY}" target="_blank" rel="noopener">${p.join}</a><p class="note">${p.google}</p></li>`);
    assert.equal(row(html, "ios"), `<li data-system="ios"><div><b>iPhone</b><span>${p.file.startsWith("en") ? "Test version in TestFlight" : "Wersja testowa w TestFlight"}</span></div><a href="${TESTFLIGHT}">${p.join}</a><p class="note">${p.apple}</p></li>`);
    // Under the big button, which app.js turns into the Android test: the sentence, and no second button.
    assert.ok(html.includes(`<p class="note" id="test" hidden>${p.google}</p>`), `${p.file}: the sentence under the big button`);
    assert.equal(html.split(`href="${PLAY}"`).length - 1, 1, `${p.file}: one link to the test`);
    assert.ok(!html.includes("{group}"), `${p.file}: the place of the group link`);
    assert.equal(data(p.file).getFor.android.replaceAll("\u00a0", " "), p.main);
    assert.deepEqual(Object.keys(data(p.file).files.found), ["mac", "win", "linux", "deb"]);
    assert.equal(data(p.file).files.version, "9.9.9");
    assert.doesNotMatch(html, /Zapisy (już )?wkrótce|opens soon/i, p.file);
    assert.doesNotMatch(html, /docs\.google\.com|forms\.gle|[\w.+-]+@[\w-]+\.\w/);
  }
});

test("without the test link the Android row says that sign-up opens soon, and offers no file", (t) => {
  const { status, stderr, read, everything } = build(t, "");
  assert.equal(status, 0, stderr);
  assert.doesNotMatch(everything(), /\.apk/i);
  for (const p of pages) {
    const html = read(p.file);
    assert.equal(row(html, "android"), `<li data-system="android"><div><b>Android</b><span>${p.row}</span></div><span class="soon">${p.soon}</span></li>`);
    assert.ok(!html.includes(p.google), `${p.file}: sentence`);
    assert.ok(!html.includes('id="test"'), `${p.file}: empty sentence`);
  }
});

test("both pages of the privacy policy are finished, and the first page leads to them", (t) => {
  const { status, stderr, read } = build(t);
  assert.equal(status, 0, stderr);
  for (const [lang, home, link, file, other] of [["pl", "index.html", "/prywatnosc/", "prywatnosc/index.html", "/en/privacy/"], ["en", "en/index.html", "/en/privacy/", "en/privacy/index.html", "/prywatnosc/"]]) {
    assert.ok(read(home).includes(`<a href="${link}">`), `${home}: link`);
    const html = read(file);
    verifyPolicy(lang, html);
    assert.ok(html.includes("Example &amp; Person"), `${file}: controller`);
    assert.ok(html.includes('<a href="mailto:privacy@example.test">privacy@example.test</a>'), `${file}: contact`);
    assert.ok(html.includes(`<a href="${other}" lang=`), `${file}: the other language`);
    assert.equal(html.match(/<h2>/g).length, 10, `${file}: sections`);
    assert.doesNotMatch(html.replace(/<style[\s\S]*?<\/style>/g, ""), /\*\*|`|^#|<script/m, `${file}: left-over marks`);
  }
});

for (const [what, controller, says] of [
  ["without the file with the controller", null, /needs its controller/],
  ["without the name", { email: "privacy@example.test" }, /No "name"/],
  ["with a contact that is not an e-mail", { name: "Example", email: "example" }, /No proper "email"/],
])
  test(`does not build ${what}, because publishing would remove the policy`, (t) => {
    const { status, stderr } = build(t, undefined, controller);
    assert.notEqual(status, 0);
    assert.match(stderr, says);
  });

test("a gap or a block that the page cannot show stops the policy", () => {
  assert.throws(() => fill("Od: [DATA]", CONTROLLER), /gap: \[DATA\]/);
  assert.throws(() => render("> A draft"), /cannot show/);
  assert.equal(render("# A\n\n1. **b** <i>\n2. c"), "<h1>A</h1>\n<ol>\n<li><b>b</b> &lt;i></li>\n<li>c</li>\n</ol>");
});

for (const address of [
  "http://play.google.com/apps/testing/example.app",
  "https://play.google.com.example.com/apps/testing/example.app",
  "https://play.google.com/apps/internaltest/123",
  "https://play.google.com/store/apps/details?id=example",
  "https://docs.google.com/forms/d/e/abc/viewform",
  "mailto:someone",
  " https://play.google.com/apps/testing/example.app",
]) {
  test(`refuses ${address}`, (t) => {
    const { status, stderr } = build(t, address);
    assert.notEqual(status, 0);
    assert.match(stderr, /Not a Google Play test link/);
  });
}
