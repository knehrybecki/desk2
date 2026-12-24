// The download button and the files of the newest release, straight from GitHub: a new version needs no change here.
import { RELEASES, pick } from "./releases.mjs";

const text = JSON.parse(document.body.dataset.text);
const $ = (q) => document.querySelector(q);

function thisSystem() {
  const ua = navigator.userAgent;
  if (/Android/.test(ua)) return "android";
  // An iPad says it is a Mac, but only an iPad has touch.
  if (/iPhone|iPad/.test(ua) || (/Mac/.test(ua) && navigator.maxTouchPoints > 1)) return "ios";
  return /Mac/.test(ua) ? "mac" : /Windows/.test(ua) ? "win" : /Linux/.test(ua) ? "linux" : null;
}
const mine = thisSystem();

/** The big button: where this visitor gets Desk, or that it is not ready yet. */
function offer(url) {
  const get = $("#get");
  if (url) get.href = url;
  else get.removeAttribute("href");
  get.classList.toggle("wait", !url);
  get.textContent = (url ? text.getFor : text.soonFor)[mine];
}

function show({ version, found }) {
  for (const row of document.querySelectorAll("[data-system]:not([data-system=ios])")) {
    const file = found[row.dataset.system], item = document.createElement(file ? "a" : "span");
    if (file) {
      item.href = file.url;
      item.textContent = `${text.download} (${file.size} MB)`;
      item.setAttribute("aria-label", `${text.download}: ${text.names[row.dataset.system]}, ${file.size} MB`);
    } else {
      item.className = "soon";
      item.textContent = text.soon;
    }
    // Right after the name: the Android row can have the test form below.
    row.children[1].replaceWith(item);
  }
  $("#version").textContent = version ? text.version.replace("{v}", version) : "";
  if (mine && mine !== "ios") offer(found[mine]?.url);
}

// The iPhone does not wait for GitHub: its testers join at Apple, by the link the page was built with.
if (mine === "ios") {
  offer($("[data-system=ios] a")?.href);
  $("#note").textContent = text.iosNote;
}

// The page has it only when it was built with the form.
if (mine === "android") $("#test")?.removeAttribute("hidden");

$("#all").addEventListener("click", (e) => {
  e.preventDefault();
  $("#files").showModal();
});
$("#files").addEventListener("click", (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });

// First the files known when the page was built: GitHub answers one network only 60 times an hour.
show(text.files);
fetch(`https://api.github.com/${RELEASES}`)
  .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
  .then((releases) => show(pick(releases)))
  .catch(() => {});
