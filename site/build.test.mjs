// node --test site/build.test.mjs — builds a copy of the page with a made-up release list and its own form address.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const LINE = /^const androidTest = ".*";$/m;
const releases = [{ tag_name: "mobile-v1.0.0", draft: false, prerelease: true, assets: [{ name: "desk-android.apk", browser_download_url: "https://example.test/desk-android.apk", size: 1048576 }] }];
const pages = [["index.html", "Testuj na Androidzie", "Zapisujesz się kontem Google ze Sklepu Play"], ["en/index.html", "Test on Android", "Sign up with the Google account you use in the Play Store"]];

function build(t, address) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "desk-site-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const site = path.join(dir, "site");
  fs.cpSync(here, site, { recursive: true, filter: (f) => path.basename(f) !== "dist" });
  const script = path.join(site, "build.mjs");
  const source = fs.readFileSync(script, "utf8");
  assert.match(source, LINE, "build.mjs has no androidTest constant");
  fs.writeFileSync(script, source.replace(LINE, () => `const androidTest = ${JSON.stringify(address)};`));
  fs.writeFileSync(path.join(dir, "gh"), `#!/bin/sh\ncat <<'END'\n${JSON.stringify(releases)}\nEND\n`, { mode: 0o755 });
  const run = spawnSync(process.execPath, [script], { encoding: "utf8", env: { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH}` } });
  const read = (file) => fs.readFileSync(path.join(site, "dist", file), "utf8").replaceAll("\u00a0", " ");
  return { ...run, read };
}

test("without an address there is no button and no sentence, in both languages", (t) => {
  const { status, stderr, read } = build(t, "");
  assert.equal(status, 0, stderr);
  for (const [file, label, sentence] of pages) {
    const html = read(file);
    assert.ok(!html.includes(label), `${file}: button`);
    assert.ok(!html.includes(sentence), `${file}: sentence`);
    assert.ok(!html.includes('class="test'), `${file}: empty box`);
  }
});

for (const address of ["https://docs.google.com/forms/d/e/abc123/viewform?usp=header&x=1", "https://forms.gle/abc123"]) {
  test(`with ${new URL(address).hostname} the button stands by the APK, in both languages`, (t) => {
    const { status, stderr, read } = build(t, address);
    assert.equal(status, 0, stderr);
    const href = `href="${address.replaceAll("&", "&amp;")}"`;
    for (const [file, label, sentence] of pages) {
      const html = read(file);
      const links = html.match(/<a [^>]*>[^<]*<\/a>/g).filter((a) => a.includes(label));
      assert.equal(links.length, 2, `${file}: under the big button and in the list of systems`);
      for (const link of links) {
        assert.ok(link.includes(href), `${file}: ${link}`);
        assert.ok(link.includes('rel="noopener"'), `${file}: ${link}`);
      }
      assert.equal(html.split(`>${sentence}`).length - 1, 2, `${file}: a sentence under each button`);
      // Only an Android phone sees the one under the big button: app.js shows it.
      assert.match(html, /<div class="test" id="test" hidden>/);
      // The APK stays: app.js puts the file into the element right after the name.
      assert.match(html, /<li data-system="android"><div><b>Android<\/b><span>[^<]*<\/span><\/div><a href="[^"]*\/releases">/);
      assert.doesNotMatch(html, /play\.google\.com|[\w.+-]+@[\w-]+\.\w/);
    }
  });
}

for (const address of [
  "http://docs.google.com/forms/d/e/abc/viewform",
  "https://docs.google.com.example.com/forms/abc",
  "https://docs.google.com/document/d/abc",
  "https://play.google.com/apps/internaltest/123456",
  "mailto:someone@example.com",
  " https://forms.gle/abc123",
]) {
  test(`refuses ${address}`, (t) => {
    const { status, stderr } = build(t, address);
    assert.notEqual(status, 0);
    assert.match(stderr, /Not a Google Form link/);
  });
}
