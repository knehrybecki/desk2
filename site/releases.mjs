// Which files of the GitHub releases the page offers. Used by the page itself and by build.mjs.
export const RELEASES = "repos/knehrybecki/desk2/releases?per_page=50";
const FILES = { mac: /\.dmg$/, win: /-setup\.exe$/, linux: /\.AppImage$/, deb: /\.deb$/, android: /-android\.apk$/ };

/** Newest first; phones have releases of their own, always marked as a prerelease. */
export function pick(releases) {
  const desktop = releases.find((r) => !r.draft && !r.prerelease && /^v\d/.test(r.tag_name));
  const mobile = releases.find((r) => !r.draft && /^mobile-v\d+\.\d+\.\d+$/.test(r.tag_name));
  const found = {};
  for (const [system, name] of Object.entries(FILES)) {
    const file = (system === "android" ? mobile : desktop)?.assets.find((a) => name.test(a.name));
    if (file) found[system] = { url: file.browser_download_url, size: Math.round(file.size / 1048576) };
  }
  return { version: desktop?.tag_name.slice(1), found };
}
