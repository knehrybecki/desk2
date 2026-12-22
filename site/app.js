// The files of the newest release, straight from GitHub: a new version needs no change here.
const REPO = "knehrybecki/desk2";
const FILES = { mac: /\.dmg$/, win: /-setup\.exe$/, linux: /\.AppImage$/, deb: /\.deb$/, android: /-android\.apk$/ };
const text = JSON.parse(document.body.dataset.text);
const $ = (q) => document.querySelector(q);

function thisSystem() {
  const ua = navigator.userAgent;
  if (/Android/.test(ua)) return "android";
  // An iPad says it is a Mac, but only an iPad has touch.
  if (/iPhone|iPad/.test(ua) || (/Mac/.test(ua) && navigator.maxTouchPoints > 1)) return "ios";
  return /Mac/.test(ua) ? "mac" : /Windows/.test(ua) ? "win" : /Linux/.test(ua) ? "linux" : null;
}

/** Newest first; phones have releases of their own, always marked as a prerelease. */
function pick(releases) {
  const desktop = releases.find((r) => !r.draft && !r.prerelease && /^v\d/.test(r.tag_name));
  const mobile = releases.find((r) => !r.draft && /^mobile-v\d+\.\d+\.\d+$/.test(r.tag_name));
  const found = {};
  for (const [system, name] of Object.entries(FILES)) {
    const file = (system === "android" ? mobile : desktop)?.assets.find((a) => name.test(a.name));
    if (file) found[system] = { url: file.browser_download_url, size: Math.round(file.size / 1048576) };
  }
  return { version: desktop?.tag_name.slice(1), found };
}

function show({ version, found }) {
  for (const row of document.querySelectorAll("[data-system]")) {
    const link = row.querySelector("a"), file = found[row.dataset.system];
    if (file) {
      link.href = file.url;
      link.textContent = `${text.download} (${file.size} MB)`;
      link.setAttribute("aria-label", `${text.download}: ${text.names[row.dataset.system]}, ${file.size} MB`);
    } else {
      const soon = Object.assign(document.createElement("span"), { className: "soon", textContent: text.soon });
      link.replaceWith(soon);
    }
  }
  $("#version").textContent = version ? text.version.replace("{v}", version) : text.none;
  if (version) $("#hero-version").textContent = `${text.version.replace("{v}", version)}.`;
  const mine = thisSystem();
  if (!mine) return;
  $(`[data-system="${mine}"]`)?.classList.add("mine");
  if (!found[mine]) return;
  $("#get").href = found[mine].url;
  $("#get").textContent = text.getFor.replace("{s}", text.names[mine]);
}

fetch(`https://api.github.com/repos/${REPO}/releases?per_page=50`)
  .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
  .then((releases) => show(pick(releases)))
  .catch(() => { $("#version").textContent = text.failed; });
