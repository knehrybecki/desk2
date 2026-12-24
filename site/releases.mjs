// Which files of the GitHub releases the page offers. Used by the page itself and by build.mjs.
export const RELEASES = "repos/knehrybecki/desk2/releases?per_page=50";
const FILES = { mac: /\.dmg$/, win: /-setup\.exe$/, linux: /\.AppImage$/, deb: /\.deb$/, android: /-android\.apk$/ };

const numbers = (r) => r.tag_name.replace(/^\D+/, "").split(".").map(Number);
function newerFirst(a, b) {
  const [x, y] = [numbers(a), numbers(b)];
  return y[0] - x[0] || y[1] - x[1] || y[2] - x[2];
}

/** The highest version: GitHub does not promise an order. Phones have releases of their own, always marked as a prerelease. */
export function pick(releases) {
  const newest = (tag, more = () => true) => releases.filter((r) => !r.draft && tag.test(r.tag_name) && more(r)).sort(newerFirst)[0];
  const desktop = newest(/^v\d+\.\d+\.\d+$/, (r) => !r.prerelease);
  const mobile = newest(/^mobile-v\d+\.\d+\.\d+$/);
  const found = {};
  for (const [system, name] of Object.entries(FILES)) {
    const file = (system === "android" ? mobile : desktop)?.assets.find((a) => name.test(a.name));
    if (file) found[system] = { url: file.browser_download_url, size: Math.round(file.size / 1048576) };
  }
  return { version: desktop?.tag_name.slice(1), found };
}
