import type { Kind, Options } from "../src/types";

export interface Case {
  id: string;
  html: string;
  /** Kinds that must be reported as sure, and no other. Empty: the page is fine. */
  expect: Kind[];
  /** Kinds that may only be suspected. */
  review?: Kind[];
  width?: number;
  height?: number;
  options?: Options;
  /** The html is a whole document, not only its body. */
  whole?: boolean;
  /** Part of the selector or text of the first problem. */
  at?: string;
}

const p = (n: number) => "<p>The quick brown fox jumps over the lazy dog near the river bank.</p>".repeat(n);
const card = (inner: string, css = "") => `<div style="width:220px;padding:12px;border:1px solid #999;border-radius:8px;${css}">${inner}</div>`;

/** Defects that must be found. */
export const bad: Case[] = [
  // Page wider than the window
  { id: "wide-block", expect: ["page-wide"], width: 400, at: "banner", html: `${p(2)}<div class="banner" style="width:900px;height:80px;background:#dde">Wide</div>` },
  { id: "wide-table", expect: ["page-wide"], width: 400, at: "table", html: `<table class="table"><tr>${"<td style='min-width:120px'>Cell</td>".repeat(8)}</tr></table>` },
  { id: "wide-long-word", expect: ["page-wide"], width: 320, at: "long", html: `<p class="long">Donaudampfschifffahrtselektrizitätenhauptbetriebswerkbauunterbeamtengesellschaft</p>` },
  { id: "wide-absolute", expect: ["page-wide"], width: 500, at: "badge", html: `${p(3)}<div class="badge" style="position:absolute;left:380px;top:200px;width:300px;background:#cde">Promotion</div>` },
  { id: "wide-100vw-padding", expect: ["page-wide"], width: 600, at: "hero", html: `<div class="hero" style="width:100vw;padding:20px;background:#eee">Hello there</div>${p(2)}` },
  { id: "wide-rtl", expect: ["page-wide"], width: 400, whole: true, at: "strip", html: `<!doctype html><html dir="rtl"><body style="background:#fff;color:#222"><div class="strip" style="width:800px;background:#ddd">مرحبا بالعالم</div></body></html>` },

  // Text cut
  { id: "cut-button-label", expect: ["text-cut"], at: "Subscribe", html: `<button style="width:90px;height:36px;white-space:nowrap;overflow:hidden">Subscribe to newsletter</button>` },
  { id: "cut-half-line", expect: ["text-cut"], at: "note", html: `<div class="note" style="width:260px;height:56px;overflow:hidden;background:#eef">The delivery arrives on Monday between eight and ten, please keep the gate open for the driver.</div>` },
  { id: "cut-one-line-too-low", expect: ["text-cut"], at: "price", html: `<div class="price" style="height:14px;overflow:hidden;font-size:24px;line-height:28px">129 zł gypq</div>` },
  { id: "cut-by-parent", expect: ["text-cut"], at: "Warehouse", html: `<div style="width:120px;overflow:hidden;background:#eee"><h3 style="white-space:nowrap;margin:8px">Warehouse and returns</h3></div>` },
  { id: "cut-table-column", expect: ["text-cut"], html: `<div style="width:260px;overflow:hidden;border:1px solid #999"><table style="width:420px">${["Oak table", "Pine chair", "Ash shelf", "Elm bench"].map((t) => `<tr><td style="width:200px">${t}</td><td>Delivered on Monday</td></tr>`).join("")}</table></div>` },
  { id: "cut-placeholder", expect: ["text-cut"], at: "Search", html: `<input aria-label="Search" style="width:110px" placeholder="Search by name, number or city">` },
  { id: "cut-in-shadow", expect: ["text-cut"], at: ">>>", html: `<x-box></x-box><script>document.querySelector('x-box').attachShadow({mode:'open'}).innerHTML='<div class="in" style="width:80px;overflow:hidden;white-space:nowrap;background:#eee">Settings of the account</div>'</script>` },
  { id: "cut-second-line-gone", expect: ["text-cut"], at: "Save", html: `<button style="width:100px;height:30px;overflow:hidden;line-height:28px;padding:0 6px;display:block">Save all the changes</button>` },
  { id: "cut-rtl", expect: ["text-cut"], html: `<div dir="rtl" style="width:80px;overflow:hidden;white-space:nowrap;background:#eee">إعدادات الحساب والخصوصية</div>` },

  // Text leaves its box
  { id: "spill-button", expect: ["text-spill"], at: "Zapisz", html: `<button style="width:80px;white-space:nowrap;background:#234;color:#fff;border:0;padding:8px">Zapisz wszystkie zmiany</button>` },
  { id: "spill-card-down", expect: ["text-spill"], html: card(`This order was packed yesterday and it waits for the courier, who comes in the afternoon.`, "height:40px;background:#f4f4f4") },
  { id: "spill-word", expect: ["text-spill"], html: card(`<b>invoice_2026_december_final_version_signed</b>`) },

  // A circle pressed into an oval
  { id: "squashed-radio", expect: ["squashed"], html: `${["Paper", "Sand", "High contrast"].map((t) => `<label style="display:flex;width:90px;gap:8px;align-items:center"><span style="width:${t.length > 6 ? 71 : 40}px;flex:none">${t}</span><i class="dot" style="width:16px;height:16px;box-sizing:border-box;border:1px solid #555;border-radius:999px"></i></label>`).join("")}` },
  { id: "squashed-avatar", expect: ["squashed"], html: `<div style="display:flex;width:180px;gap:8px"><img src="/ok.png" alt="Portrait" style="width:40px;height:40px;min-width:0;border-radius:50%"><b style="flex:none;width:150px">Somebody with a name</b></div>` },

  // Overlap
  { id: "overlap-two-texts", expect: ["overlap"], html: `<div style="position:relative;height:60px"><span style="position:absolute;left:0;top:10px">Total amount to pay</span><span style="position:absolute;left:60px;top:14px">129.00 PLN gross</span></div>` },
  { id: "overlap-under-next-card", expect: ["overlap"], at: "minutes", html: `<div style="display:grid;grid-template-columns:260px 300px;gap:20px"><div style="display:flex;justify-content:flex-end"><span style="width:60px;white-space:nowrap">2 minutes and 14 seconds</span></div><aside style="background:#eee;height:200px;padding:20px">Limits of today</aside></div>` },
  { id: "overlap-covered-once", expect: ["overlap"], html: `<table style="table-layout:fixed;width:320px;border-collapse:collapse"><tr>${["Claude and friends", "Codex and friends", "Gemini"].map((t) => `<th style="background:#eee;white-space:nowrap;text-align:left"><span>${t}</span></th>`).join("")}</tr></table>` },
  { id: "overlap-text-on-next-button", expect: ["overlap"], html: `<div style="display:grid;grid-template-columns:140px 160px;gap:12px;align-items:center;white-space:nowrap"><div><button style="background:#ddd;border:1px solid #999;height:22px;font-size:11px">localhost:8000 localhost:8001</button></div><div style="font-size:12px;line-height:18px"><div>6.2% of the processor</div><div>312 MB</div></div></div>` },
  { id: "overlap-text-under-next-switch", expect: ["overlap"], html: `<div style="display:grid;grid-template-columns:120px 60px;align-items:center;white-space:nowrap;font-size:12px"><span>Up 3 days and 4 hours, healthy</span><button role="switch" aria-checked="true" aria-label="Runs" style="position:relative;width:36px;height:20px;border:0;border-radius:10px;background:#2a6"></button></div>` },
  { id: "off-screen-in-still-frame", expect: ["off-screen"], html: `<div style="overflow:clip;width:400px;height:60px"><header style="transform:translateX(0);display:flex;gap:20px;white-space:nowrap">${["Products", "Resources", "Customers", "Pricing of all our plans"].map((t) => `<a href="#" style="flex:none">${t}</a>`).join("")}</header></div>` },
  { id: "overlap-negative-margin", expect: ["overlap"], html: `<h2 style="margin:0">Monthly report</h2><p style="margin-top:-18px">Orders, returns and complaints</p>` },
  { id: "overlap-buttons", expect: ["overlap"], html: `<div style="position:relative;height:50px"><button style="position:absolute;left:0;top:0;width:120px;height:36px;background:#ddd">Cancel</button><button style="position:absolute;left:90px;top:0;width:120px;height:36px;background:#ccd">Accept</button></div>` },
  { id: "overlap-button-on-text", expect: ["overlap"], html: `<div style="position:relative;width:300px;height:40px"><span style="line-height:40px">Delivery on Monday morning</span><button style="position:absolute;right:60px;top:4px;height:32px;width:110px;background:#246;color:#fff;border:0">Change</button></div>` },
  { id: "overlap-grid-height", expect: ["overlap"], html: `<div style="height:20px">First paragraph that needs much more room than the twenty pixels it was given by the layout, so it runs over the next one. ${"More words follow here. ".repeat(12)}</div><div>Second paragraph in the same place, equally long and equally important.</div>` },

  // Partly off the screen, no way to get there
  { id: "off-right-hidden-body", expect: ["off-screen"], width: 500, whole: true, at: "Send", html: `<!doctype html><html><body style="margin:0;overflow-x:hidden;background:#fff;color:#222"><p>Hello, this is the page.</p><button style="position:absolute;left:440px;top:80px;width:140px;height:40px">Send</button></body></html>` },
  { id: "off-left", expect: ["off-screen"], at: "Menu", html: `<button style="position:absolute;left:-40px;top:80px;width:120px;height:40px">Menu</button>${p(2)}` },
  { id: "off-fixed-bottom", expect: ["off-screen"], height: 400, at: "Accept", html: `${p(2)}<div style="position:fixed;left:20px;top:200px;width:300px;height:300px;background:#eee"><p>Cookies</p><button style="position:absolute;left:10px;top:180px;height:40px">Accept all</button></div>` },
  { id: "off-toolbar", expect: ["off-screen"], width: 400, at: "Export", html: `<div style="display:flex;width:300px;overflow:hidden;background:#eee">${["Open", "Copy", "Share", "Export"].map((t) => `<button style="flex:none;width:85px;height:32px">${t}</button>`).join("")}</div>` },

  // Contrast
  { id: "contrast-grey", expect: ["contrast"], at: "muted", html: `<p class="muted" style="color:#aaa">Last change yesterday</p>` },
  { id: "contrast-on-card", expect: ["contrast"], html: `<div style="background:#2b2b30;padding:20px"><div><span style="color:#6a6a72">Waiting for the courier</span></div></div>` },
  { id: "contrast-opacity", expect: ["contrast"], html: `<div style="opacity:.4"><p>Order number 1024</p></div>` },
  { id: "contrast-alpha", expect: ["contrast"], html: `<div style="background:#111;padding:10px"><p style="color:rgba(255,255,255,.3)">Quiet note</p></div>` },
  { id: "contrast-oklch", expect: ["contrast"], html: `<div style="background:oklch(0.98 0 0);padding:10px"><p style="color:oklch(0.8 0.05 250)">Pale blue</p></div>` },
  { id: "contrast-behind-sibling", expect: ["contrast"], html: `<div style="position:relative;height:60px"><div style="position:absolute;inset:0;background:#333"></div><p style="position:relative;margin:0;padding:18px;color:#444">Dark on dark</p></div>` },
  { id: "contrast-gradient-all-stops", expect: ["contrast"], html: `<div style="background:linear-gradient(#fff,#eee);padding:20px"><p style="color:#bbb">Weak on every part of it</p></div>` },
  { id: "contrast-placeholder", expect: ["contrast"], html: `<style>input::placeholder{color:#ccc}</style><input aria-label="Name" placeholder="Your name" style="width:200px">` },
  { id: "contrast-in-diagram", expect: ["contrast"], at: "one change", html: `<svg width="400" height="120" viewBox="0 0 400 120"><rect width="400" height="120" fill="#123"/><g><foreignObject x="20" y="20" width="200" height="60"><button style="background:#fff;border:0;width:180px;height:40px">Server <span style="color:#bbb">one change</span></button></foreignObject></g></svg>` },
  { id: "cut-in-diagram", expect: ["text-cut"], html: `<svg width="400" height="120"><foreignObject x="20" y="20" width="200" height="60"><div style="background:#fff;width:80px;overflow:hidden;white-space:nowrap">Test server in Warsaw</div></foreignObject></svg>` },
  { id: "contrast-in-iframe", expect: ["contrast"], at: "iframe", html: `<iframe title="Preview" style="width:400px;height:100px;border:0" srcdoc="<body style='background:#fff'><p style='color:#bbb'>Inside the frame</p>"></iframe>` },
  { id: "contrast-default-dark", expect: ["contrast"], whole: true, html: `<!doctype html><html style="color-scheme:dark"><body><p style="color:#444">Dark page without a colour of its own</p></body></html>` },

  // Touch targets
  { id: "touch-small-icons", expect: ["touch-target"], width: 390, html: `<div style="display:flex;gap:2px">${["Edit", "Copy", "Remove"].map((t) => `<button aria-label="${t}" style="width:16px;height:16px;padding:0;border:0;background:#357"></button>`).join("")}</div>` },
  { id: "touch-list-links", expect: ["touch-target"], width: 390, html: `<ul style="list-style:none;padding:0;margin:0;font-size:12px;line-height:14px">${["Orders", "Returns", "Invoices"].map((t) => `<li><a href="#${t}">${t}</a></li>`).join("")}</ul>` },

  // Pictures
  { id: "image-404", expect: ["broken-image"], html: `<img src="/missing.png" alt="Sofa" width="200" height="120">` },
  { id: "image-not-an-image", expect: ["broken-image"], html: `<img src="/text.png" alt="Chair" width="100" height="100">` },
  { id: "background-404", expect: ["broken-image"], html: `<div style="width:300px;height:120px;background-image:url(/missing.png)"></div>${p(1)}` },
  { id: "icon-use-missing", expect: ["broken-image"], html: `<svg width="0" height="0"><symbol id="ok" viewBox="0 0 10 10"><rect width="10" height="10"/></symbol></svg><svg width="24" height="24" role="img" aria-label="Truck"><use href="#truck"/></svg>${p(1)}` },
  { id: "icon-font-missing", expect: ["broken-image"], html: `<style>@font-face{font-family:Icons;src:url(/missing.woff2)}.i{font-family:Icons;font-size:24px}</style><i class="i">&#xe801;</i>${p(1)}` },

  // Empty screen, endless loading
  { id: "blank-page", expect: ["blank"], options: { waitedMs: 5000 }, html: `<div id="root"></div>` },
  { id: "blank-main", expect: ["blank"], options: { waitedMs: 5000 }, html: `<div style="display:flex;height:600px"><nav style="width:180px"><a href="#a">Orders</a></nav><main style="flex:1"><div></div></main></div>` },
  { id: "loading-spinner", expect: ["loading"], options: { waitedMs: 12000 }, html: `<style>@keyframes r{to{transform:rotate(360deg)}}.s{width:40px;height:40px;border:4px solid #bbb;border-top-color:#333;border-radius:50%;animation:r 1s linear infinite}</style><div style="height:600px;display:grid;place-items:center"><div class="s"></div></div>` },
  { id: "loading-skeleton", expect: ["loading"], options: { waitedMs: 12000 }, html: `<style>@keyframes pulse{50%{opacity:.5}}.k{height:60px;margin:12px;background:#ddd;animation:pulse 2s infinite}</style><h1>Orders</h1><div style="height:560px">${'<div class="k"></div>'.repeat(6)}</div>` },
  { id: "loading-text", expect: ["loading"], options: { waitedMs: 12000 }, html: `<div style="height:600px;display:grid;place-items:center"><p>Ładowanie…</p></div>` },

  // Technical leaks
  { id: "leak-undefined", expect: ["leak"], at: "undefined", html: `<p>Hello, undefined!</p>` },
  { id: "leak-nan", expect: ["leak"], html: `<p>Total: <b>NaN zł</b></p>` },
  { id: "leak-object", expect: ["leak"], html: `<li>[object Object]</li>` },
  { id: "leak-date", expect: ["leak"], html: `<span>Delivery: Invalid Date</span>` },
  { id: "leak-mustache", expect: ["leak"], html: `<h1>Welcome {{ user.name }}</h1>` },
  { id: "leak-i18n-key", expect: ["leak"], html: `<button>orders.list.emptyState</button>` },
  { id: "leak-placeholder", expect: ["leak"], html: `<input aria-label="Name" placeholder="form.fields.first_name" style="width:300px">` },

  // No name
  { id: "name-icon-button", expect: ["no-name"], html: `<button style="width:32px;height:32px"><svg width="16" height="16"><rect width="16" height="16"/></svg></button>` },
  { id: "name-input", expect: ["no-name"], html: `<div>Email</div><input type="email" style="width:200px">` },
  { id: "name-link-image", expect: ["no-name"], html: `<a href="/x"><img src="/ok.png" width="40" height="40"></a>` },
  { id: "name-link-as-button", expect: ["no-name"], html: `<a role="button" tabindex="0" style="display:inline-block;width:36px;height:36px;background:#ddd"><span></span></a>${p(1)}` },
  { id: "name-role-button", expect: ["no-name"], html: `<div role="button" tabindex="0" style="width:32px;height:32px;background:#eee"></div>${p(1)}` },
];

/** Done on purpose: nothing may be reported. */
export const good: Case[] = [
  // Width
  { id: "ok-wide-in-scroller", expect: [], width: 400, html: `<div style="overflow-x:auto"><table><tr>${"<td style='min-width:120px'>Cell</td>".repeat(8)}</tr></table></div>` },
  { id: "ok-drawer-closed", expect: [], width: 400, whole: true, html: `<!doctype html><html><body style="margin:0;overflow-x:hidden;background:#fff;color:#222"><p>Page</p><nav style="position:absolute;top:0;left:100%;width:260px"><a href="#a">Orders</a></nav></body></html>` },
  { id: "ok-menu-translated-away", expect: [], html: `${p(1)}<nav style="position:fixed;top:0;left:0;width:260px;height:100%;background:#eee;transform:translateX(-100%)"><a href="#a">Orders</a><button>Close</button></nav>` },
  { id: "ok-half-pixel", expect: [], width: 400, html: `<div style="width:calc(100% + .6px);background:#eee">Rounded</div>` },

  // Text cut on purpose
  { id: "ok-ellipsis-with-title", expect: [], html: `<div title="Warehouse and returns department" style="width:120px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis">Warehouse and returns department</div>` },
  { id: "ok-line-clamp", expect: [], html: `<p style="width:260px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden">${"A long excerpt of an article goes on and on. ".repeat(6)}</p>` },
  { id: "ok-sr-only", expect: [], html: `<button><span style="position:absolute;width:1px;height:1px;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap">Close the window</span>X</button>` },
  { id: "ok-sr-only-clip-path", expect: [], html: `<span style="position:absolute;clip-path:inset(50%);width:1px;height:1px;overflow:hidden">Only for a screen reader</span>${p(1)}` },
  { id: "ok-text-indent-logo", expect: [], html: `<a href="/" aria-label="Home" style="display:block;width:80px;height:30px;background:#357;text-indent:-9999px;overflow:hidden">Home</a>` },
  { id: "ok-collapsed", expect: [], html: `<button aria-expanded="false">Details</button><div style="height:0;overflow:hidden"><p>Hidden for now</p><button>Inside</button></div>` },
  { id: "ok-fade-out", expect: [], html: `<div style="height:70px;width:300px;overflow:hidden;mask-image:linear-gradient(#000,transparent)">${p(4)}</div>` },
  { id: "ok-fade-overlay", expect: [], html: `<div style="position:relative;height:70px;width:300px;overflow:hidden">${p(4)}<div style="position:absolute;left:0;right:0;bottom:0;height:40px;background:linear-gradient(transparent,#fff)"></div></div><button>Show more</button>` },
  { id: "ok-scroll-area", expect: [], html: `<div tabindex="0" style="height:75px;width:300px;overflow:auto;background:#eee">${p(6)}</div>` },
  { id: "ok-scroll-from-the-bottom", expect: [], html: `<div role="log" style="display:flex;flex-direction:column-reverse;height:120px;width:300px;overflow:auto"><div>${["Alpha", "Beta", "Gamma", "Delta", "Epsilon", "Zeta"].map((t) => `<button style="display:block;height:40px">${t}</button>`).join("")}</div></div>` },
  { id: "ok-frame-drawn-with-a-mask", expect: [], review: ["contrast"], html: `<div style="position:relative;isolation:isolate;background:#111;padding:20px;width:400px"><i style="position:absolute;inset:0;z-index:-1;background:linear-gradient(90deg,#8371d1,#8f7bd8);mask:linear-gradient(black 0 0) padding-box exclude,linear-gradient(black 0 0) border-box;border:2px solid transparent"></i><span style="color:#d0d0d6">Tools of the field</span></div>` },
  { id: "ok-scroll-hidden-bar", expect: [], html: `<div style="display:flex;gap:8px;width:300px;overflow-x:scroll;scrollbar-width:none">${["Alpha", "Beta", "Gamma", "Delta", "Epsilon", "Zeta"].map((t) => `<button style="flex:none;width:90px;height:32px">${t}</button>`).join("")}</div>` },
  { id: "ok-tight-line-height", expect: [], html: `<h1 style="font-size:40px;line-height:1;overflow:hidden;margin:0">Quality gypsy</h1>` },
  { id: "ok-long-input-value", expect: [], html: `<input aria-label="Address" value="https://example.com/a/very/long/address/that/does/not/fit" style="width:120px">` },
  { id: "ok-textarea", expect: [], html: `<textarea aria-label="Note" style="width:200px;height:40px">${"many words ".repeat(40)}</textarea>` },

  // Spill on purpose
  { id: "ok-corner-badge", expect: [], html: `<div style="position:relative;width:40px;height:40px;margin:20px;background:#357;border-radius:8px"><span style="position:absolute;right:-14px;top:-12px;background:#b00020;color:#fff;border-radius:9px;padding:0 6px;font-size:12px">128</span></div>` },
  { id: "ok-tooltip", expect: [], html: `<div style="position:relative;width:100px;padding:8px;background:#eee">Hover<div role="tooltip" style="position:absolute;top:100%;left:0;width:240px;background:#222;color:#fff;padding:6px">A long explanation of this field</div></div>` },
  { id: "ok-fieldset-legend", expect: [], html: `<fieldset style="width:260px"><legend>Delivery address</legend><label>City <input></label></fieldset>` },

  // Layers
  { id: "ok-modal-over-page", expect: [], html: `${p(12)}<div style="position:fixed;inset:0;background:rgba(0,0,0,.5)"></div><div role="dialog" aria-label="Question" style="position:fixed;left:200px;top:100px;width:400px;height:200px;background:#fff"><h2>Remove the order?</h2><button>Yes</button> <button>No</button></div>` },
  { id: "ok-dropdown-over-text", expect: [], html: `<div style="position:relative"><button aria-expanded="true">Sort</button><div style="position:absolute;top:24px;left:0;width:180px;background:#fff;border:1px solid #999;box-shadow:0 4px 12px #0004;z-index:10"><div style="padding:6px">Newest</div><div style="padding:6px">Cheapest</div></div></div>${p(5)}` },
  { id: "ok-sticky-header", expect: [], height: 300, html: `<header style="position:sticky;top:0;background:#fff;height:50px;line-height:50px">Shop header</header>${p(30)}<script>scrollTo(0,133)</script>` },
  { id: "ok-fixed-chat-bubble", expect: [], height: 300, html: `${p(12)}<button style="position:fixed;right:20px;bottom:20px;width:120px;height:50px;background:#246;color:#fff;border:0">Chat</button>` },
  { id: "ok-clear-in-input", expect: [], html: `<div style="position:relative;width:240px"><input aria-label="Search" placeholder="Search" style="width:236px;height:32px"><button aria-label="Clear" style="position:absolute;right:4px;top:6px;width:26px;height:26px">×</button></div>` },
  { id: "ok-stretched-link", expect: [], html: `<div style="position:relative;width:260px;padding:12px;border:1px solid #999"><a href="/a" style="position:absolute;inset:0" aria-label="Open the order"></a><h3>Order 1024</h3><button style="position:relative">Copy</button></div>` },
  { id: "ok-floating-label", expect: [], html: `<div style="position:relative;width:240px"><input id="fl" style="width:236px;height:44px;padding-top:14px"><label for="fl" style="position:absolute;left:8px;top:4px;font-size:11px">Email</label></div>` },
  { id: "ok-swap-on-hover", expect: [], html: `<div style="position:relative;width:200px;height:24px"><span style="position:absolute;inset:0">12 minutes ago</span><span style="position:absolute;inset:0;opacity:0"><button>Remove</button></span></div>` },
  { id: "ok-overlapping-avatars", expect: [], html: `<div style="display:flex">${["AB", "CD", "EF"].map((t) => `<span style="width:36px;height:36px;margin-left:-8px;border-radius:50%;background:#246;color:#fff;display:grid;place-items:center;border:2px solid #fff;font-size:12px">${t}</span>`).join("")}</div>` },

  // Carousels
  { id: "ok-carousel-translate", expect: [], width: 500, html: `<div style="width:420px;overflow:hidden"><div style="display:flex;gap:12px;transform:translate3d(0,0,0)">${[1, 2, 3, 4, 5].map((n) => `<div style="flex:none;width:180px;border:1px solid #999"><h3>Product ${n} with a name</h3><button>Add to basket</button></div>`).join("")}</div></div>` },
  { id: "ok-carousel-hidden-scroll", expect: [], width: 500, html: `<section aria-roledescription="carousel" style="width:420px;overflow:hidden"><div style="display:flex;gap:12px">${[1, 2, 3, 4].map((n) => `<div style="flex:none;width:180px"><button style="width:170px;height:40px">Slide ${n}</button></div>`).join("")}</div></section>` },
  { id: "ok-marquee", expect: [], html: `<style>@keyframes m{to{transform:translateX(-50%)}}</style><div style="width:300px;overflow:hidden;background:#eee"><div style="display:flex;width:max-content;animation:m 20s linear infinite">${"<span style='padding:0 20px'>Free delivery over 200 zł</span>".repeat(6)}</div></div>` },
  { id: "ok-animating-in", expect: [], html: `<style>@keyframes in{from{transform:translateX(-60%);opacity:.2}}</style><div style="animation:in 30s"><button style="width:200px;height:40px">Coming in</button><p>Text on its way</p></div>` },
  { id: "ok-rotated", expect: [], html: `<div style="margin:80px;width:140px;padding:8px;background:#eee;transform:rotate(-30deg)">Rotated label</div>` },
  { id: "ok-scaled", expect: [], html: `<div style="transform:scale(.5);transform-origin:0 0;width:600px"><p>Preview of a page</p><button>Go</button></div>` },

  // Contrast
  { id: "ok-disabled", expect: [], html: `<button disabled style="color:#bbb">Send</button><button aria-disabled="true" style="color:#bbb;background:#eee">Next</button><label style="color:#bbb"><input type="checkbox" disabled> Unavailable</label>` },
  { id: "ok-large-text", expect: [], html: `<h1 style="color:#888;font-size:32px">Large heading</h1>` },
  { id: "ok-photo-with-scrim", expect: [], html: `<div style="position:relative;width:400px;height:160px;background:url(/ok.png)"><div style="position:absolute;inset:0;background:rgba(0,0,0,.75)"></div><h2 style="position:relative;color:#fff;margin:0;padding:20px">New collection</h2></div>` },
  { id: "ok-blended-copy-above", expect: [], review: ["contrast"], html: `<div style="position:relative;width:600px;height:60px"><h2 style="margin:0;color:#81b81a">Payments for everyone</h2><h2 aria-hidden="true" style="position:absolute;inset:0;margin:0;color:rgba(0,14,255,.5);mix-blend-mode:hard-light">Payments for everyone</h2></div>` },
  { id: "ok-text-pulled-onto-button", expect: [], html: `<button style="display:block;width:300px;height:60px;background:#ddd;border:1px solid #999" aria-label="Open the order"></button><div style="margin:-40px 0 30px 12px;width:200px;pointer-events:none">Order from Monday</div>` },
  { id: "ok-label-on-drawn-box", expect: [], review: ["contrast"], html: `<svg width="400" height="120"><rect x="20" y="20" width="200" height="60" fill="#123"/><foreignObject x="20" y="20" width="200" height="60"><div style="color:#fff;padding:10px">Test server</div></foreignObject></svg>` },
  { id: "ok-diagram-made-smaller", expect: [], html: `<svg width="200" height="60" viewBox="0 0 800 240"><foreignObject x="20" y="20" width="400" height="120"><div style="background:#fff;width:300px;overflow:hidden;white-space:nowrap">Test server in Warsaw</div></foreignObject></svg>` },
  { id: "ok-photo-unknown", expect: [], review: ["contrast"], html: `<div style="position:relative;width:400px;height:160px"><img src="/ok.png" alt="" style="position:absolute;inset:0;width:100%;height:100%"><h2 style="position:relative;color:#fff;margin:0;padding:20px">New collection</h2></div>` },
  { id: "ok-gradient-good-everywhere", expect: [], html: `<div style="background:linear-gradient(90deg,#123,#425);padding:20px"><p style="color:#fff">Readable on every part of it</p></div>` },
  { id: "ok-separator", expect: [], html: `<p>Orders <span style="color:#ccc">•</span> Returns <span style="color:#ddd" aria-hidden="true">/</span> Invoices</p>` },
  { id: "ok-hidden-table-head", expect: [], review: ["contrast"], html: `<div aria-hidden="true" style="display:flex;gap:40px;color:#999"><span>Container</span><span>Ports</span></div><div role="list"><div role="listitem">web, port 8080</div></div>` },
  { id: "ok-hidden-readable", expect: [], html: `<div aria-hidden="true" style="display:flex;gap:40px;color:#555"><span>Container</span><span>Ports</span></div>` },
  { id: "ok-hidden-page-under-modal", expect: [], html: `<div aria-hidden="true"><p style="color:#aaa">Last change yesterday</p><button>Open the order</button></div><div style="position:fixed;inset:0;background:rgba(0,0,0,.5)"></div><div role="dialog" aria-label="Question" style="position:fixed;left:200px;top:100px;width:400px;height:200px;background:#fff"><button>Yes</button></div>` },
  { id: "ok-hidden-copy-of-field", expect: [], html: `<div style="position:relative;width:300px;height:60px;font:16px/20px Arial"><div aria-hidden="true" style="position:absolute;inset:0;padding:4px;color:#aaa">my secret letter</div><textarea aria-label="Note" style="position:absolute;inset:0;padding:4px;border:0;font:inherit;color:transparent;background:none">my secret letter</textarea></div>` },
  { id: "ok-hidden-on-photo", expect: [], html: `<div style="position:relative;width:400px;height:160px"><img src="/ok.png" alt="" style="position:absolute;inset:0;width:100%;height:100%"><b aria-hidden="true" style="position:relative;color:#fff">New collection</b></div>` },
  { id: "ok-inert-pale", expect: [], html: `<div inert style="color:#bbb"><p>Waits for the first step</p></div>` },
  { id: "ok-white-on-positioned",expect: [], html: `<div style="position:relative;height:60px"><div style="position:absolute;inset:0;background:#123"></div><p style="position:relative;margin:0;padding:18px;color:#fff">White on dark blue</p></div>` },
  { id: "ok-dark-through-pointer-none", expect: [], html: `<div style="position:relative;height:60px"><div style="position:absolute;inset:0;background:#123;pointer-events:none"></div><p style="position:relative;margin:0;padding:18px;color:#fff">White on dark blue</p></div>` },

  { id: "ok-filter-without-effect", expect: [], html: `<div style="filter:blur(0px)"><p>Settled after an animation</p></div>` },
  { id: "ok-card-over-other-things", expect: [], html: `<div style="position:relative;height:120px"><div style="position:absolute;left:0;top:0;width:150px;height:100px;background:#fc0"></div><div style="position:absolute;left:20px;top:20px;width:300px;padding:12px;background:#fff"><p style="margin:0">A card that covers a part of the yellow one</p></div></div>` },
  { id: "ok-placeholder-that-fits", expect: [], html: `<input aria-label="Search" placeholder="Search in options" style="box-sizing:border-box;width:170px;padding:6px 10px 6px 34px;font:13px Arial">` },

  // Touch
  { id: "ok-touch-in-sentence", expect: [], width: 390, html: `<p style="font-size:14px;line-height:18px">Read the <a href="#a">terms</a> and the <a href="#b">privacy policy</a> before you go on.</p>` },
  { id: "ok-touch-spaced", expect: [], width: 390, html: `<div style="display:flex;gap:30px;padding:20px">${["Edit", "Copy"].map((t) => `<button aria-label="${t}" style="width:18px;height:18px;padding:0;border:0;background:#357"></button>`).join("")}</div>` },
  { id: "ok-touch-bigger-hit-area", expect: [], width: 390, html: `<style>.h{position:relative;width:16px;height:16px;padding:0;border:0;background:#357}.h::after{content:"";position:absolute;inset:-5px}</style><div style="display:flex;gap:10px;padding:20px"><button class="h" aria-label="Edit"></button><button class="h" aria-label="Copy"></button></div>` },
  { id: "ok-touch-checkbox-label", expect: [], width: 390, html: `<label style="display:block;padding:8px"><input type="checkbox"> I accept</label><label style="display:block;padding:8px"><input type="checkbox"> I want news</label>` },
  { id: "ok-small-with-mouse", expect: [], html: `<div style="display:flex;gap:2px">${["Edit", "Copy"].map((t) => `<button aria-label="${t}" style="width:16px;height:16px;padding:0;border:0;background:#357"></button>`).join("")}</div>` },

  // Pictures
  { id: "ok-images", expect: [], html: `<img src="/ok.png" alt="Sofa" width="100" height="60"><img src="/ok.svg" alt="Logo" width="80" height="40"><img src="/nosize.svg" alt="Mark" style="width:40px"><svg width="24" height="24" aria-hidden="true"><rect width="24" height="24"/></svg>` },
  { id: "ok-lazy-image-below", expect: [], html: `${p(120)}<img loading="lazy" src="/ok.png?late" alt="Later" width="100" height="100">` },
  { id: "ok-image-still-loading", expect: [], html: `<img src="/slow.png" alt="Slow" width="100" height="100">${p(1)}` },
  { id: "ok-tracking-pixel", expect: [], html: `<img src="/missing.png" width="1" height="1" alt="">${p(1)}` },
  { id: "ok-icon-sprite", expect: [], html: `<svg style="display:none"><symbol id="t" viewBox="0 0 10 10"><rect width="10" height="10"/></symbol></svg><svg width="24" height="24" aria-hidden="true"><use href="#t"/></svg>${p(1)}` },

  // Empty and loading
  { id: "ok-canvas-only", expect: [], options: { waitedMs: 5000 }, html: `<canvas width="600" height="400" aria-label="Map"></canvas>` },
  { id: "ok-empty-but-early", expect: [], options: { waitedMs: 200 }, html: `<div id="root"></div>` },
  { id: "ok-small-spinner", expect: [], options: { waitedMs: 20000 }, html: `<style>@keyframes r{to{transform:rotate(360deg)}}</style>${p(8)}<p><span style="display:inline-block;width:12px;height:12px;border:2px solid #999;border-top-color:#222;border-radius:50%;animation:r 1s linear infinite"></span> The agent is working</p>` },
  { id: "ok-progress", expect: [], options: { waitedMs: 20000 }, html: `<div style="height:500px;display:grid;place-items:center"><div><p>Copying the files, 40 of 100</p><div role="progressbar" aria-label="Copying" aria-valuenow="40" style="width:200px;height:8px;background:#357"></div></div></div>` },
  { id: "ok-empty-state", expect: [], options: { waitedMs: 20000 }, html: `<main style="height:600px;display:grid;place-items:center"><p>No orders yet</p></main>` },

  // Words that only look like leaks
  { id: "ok-undefined-in-code", expect: [], html: `<p>The function returns <code>undefined</code> or <code>NaN</code>.</p><pre>const a = {{ x }}; // [object Object]</pre>` },
  { id: "ok-undefined-in-prose", expect: [], html: `<p>In JavaScript a variable without a value is undefined until you assign something to it, which surprises beginners.</p>` },
  { id: "ok-file-names-domains", expect: [], html: `<ul><li>index.test.ts</li><li>shop.example.com</li><li>node.js</li><li>2.0.14</li><li>docs.google.com</li><li>report.final.pdf</li><li>e.g.</li></ul>` },
  { id: "ok-names-with-nan", expect: [], html: `<p>Nana and Fernando met in Nantes.</p>` },

  // Names
  { id: "ok-names", expect: [], html: `<button aria-label="Close" style="width:32px;height:32px"><svg width="16" height="16" aria-hidden="true"><rect width="16" height="16"/></svg></button><button title="Copy" style="width:32px;height:32px"><svg width="16" height="16"><rect width="16" height="16"/></svg></button><button style="width:32px;height:32px"><svg width="16" height="16"><title>Print</title><rect width="16" height="16"/></svg></button><label for="e">Email</label> <input id="e"><a href="/x"><img src="/ok.png" alt="Home" width="40" height="40"></a><span id="q">Quantity</span> <input aria-labelledby="q" type="number"><input type="submit"><input type="hidden">` },
  { id: "ok-name-in-slot", expect: [], html: `<x-b>Save</x-b><script>document.querySelector('x-b').attachShadow({mode:'open'}).innerHTML='<button><slot></slot></button>'</script>` },

  // Seen on public sites
  { id: "ok-two-directions-in-a-line", expect: [], html: `<div dir="rtl" style="width:700px">الطبعة 3. <a href="#a">ISBN 0-8018-8221-4</a> <bdi>Baltimore: Johns Hopkins University Press. 2005</bdi> استشهاد بكتاب <a href="#b">OCLC 57557352</a> (3 طبعة rd ed) Baltimore <b>مؤرشف</b> من الأصل</div>` },
  { id: "ok-domain-of-a-country", expect: [], html: `<p>See <i>www.animals.ie</i> and <i>forum.shop.lt</i></p>` },
  { id: "ok-touch-footnote-arrow", expect: [], width: 390, html: `<ol style="font-size:13px;line-height:16px">${"<li><span><a href='#x' aria-label='Jump up'>^</a></span> Smith, John. A book about letters. 2004.</li>".repeat(4)}</ol>` },
  { id: "ok-touch-next-to-wrapped-link", expect: [], width: 390, html: `<div style="width:300px;font-size:14px;line-height:30px">Words before a link: <a href="#long">a long link that goes on into the next line of the text</a></div><button aria-label="Show" style="position:absolute;left:40px;top:24px;width:20px;height:20px;padding:0;border:0;background:none"></button>` },
  { id: "ok-wrapped-links-with-background", expect: [], width: 340, html: `<style>a{background:#eef}</style><p style="width:260px">Read <a href="#a">Das typographische Prinzip. Versuch einer</a> archived from <a href="#b">the original of the page in the archive</a> in 2016.</p>` },
  { id: "ok-cropped-composition", expect: [], review: ["text-cut"], html: `<div style="width:220px;height:140px;overflow:hidden;background:#eef"><div style="width:420px"><h3 style="margin:8px">Redefining the real-time performance</h3><p style="margin:8px">Our next generation engine delivers more than you ever asked for.</p><div style="margin:8px"><b>Render time of the whole project today</b></div></div></div>` },
  { id: "ok-pill-and-ellipse", expect: [], html: `<span style="border-radius:999px;background:#ddd;padding:2px 6px">12</span><i style="display:block;width:300px;height:120px;border-radius:50%;background:#eef"></i><b style="display:inline-block;width:36px;height:20px;border-radius:999px;background:#345"></b><i style="display:inline-block;width:30px;height:6px;border-radius:50%;background:#ddd"></i>` },
  { id: "ok-equal-row", expect: [], html: `<div style="display:flex;gap:10px">${[1, 2, 3, 4, 5].map((n) => `<div class="card" style="width:100px;height:60px;background:#eee">Card ${n}</div>`).join("")}</div>` },
  { id: "ok-wrapped-title-in-row", expect: [], html: `<div style="display:flex;gap:10px;align-items:flex-start">${["One", "Two", "Three words that wrap", "Four"].map((t) => `<div class="card" style="width:100px;background:#eee">${t}</div>`).join("")}</div>` },
  { id: "ok-text-inside-drawing", expect: [], review: ["contrast"], html: `<div style="position:relative;width:200px;height:120px"><svg width="200" height="120" style="position:absolute"><circle cx="100" cy="60" r="50" fill="none" stroke="#357"/></svg><b style="position:absolute;left:80px;top:48px">74%</b></div>` },
  { id: "ok-drawing-beside-text", expect: [], html: `<p><svg width="16" height="16" style="vertical-align:middle;margin-right:-1px"><circle cx="8" cy="8" r="6" fill="#357"/></svg>Finished</p>` },
  { id: "review-drawing-on-text", expect: [], review: ["overlap"], html: `<div style="display:flex"><svg width="312" height="90" style="flex:none;margin-right:-22px"><path d="M0 45Q156 -40 312 45Q156 130 0 45" fill="none" stroke="#357"/></svg><p style="margin:36px 0">The control is turned off now.</p></div>` },
  { id: "review-bar-without-background", expect: [], review: ["overlap"], html: `<div style="position:fixed;left:0;top:14px"><button style="background:none;border:0;padding:0;font:16px Arial;height:26px">Show an empty screen</button></div><p style="margin:0 0 0 60px">Ports: 3, servers: 1</p>` },
  { id: "ok-glass-bar-over-text", expect: [], html: `<div style="position:fixed;left:0;right:0;top:0;height:40px;background:rgba(255,255,255,.7);backdrop-filter:blur(8px)"><b style="line-height:40px">Name of the page</b></div>${p(4)}` },
  { id: "ok-named-by-what-holds-it", expect: [], html: `<div id="row"><button aria-labelledby="row"><svg width="24" height="24"></svg></button> Order 12</div>` },
  { id: "ok-cropped-with-rest-gone", expect: [], review: ["text-cut"], html: `<div style="width:220px;height:160px;overflow:hidden;background:#eef"><div style="width:520px"><h3 style="margin:8px;white-space:nowrap">Redefining the real-time performance</h3><p style="margin:8px">Our next generation engine delivers more than you ever asked for.</p><div style="margin:8px;display:flex;justify-content:space-between"><b>Render time</b><i>6.4x</i></div></div></div>` },
  { id: "ok-cropped-in-the-middle", expect: [], review: ["text-cut"], html: `<div style="width:300px;height:120px;overflow:hidden;background:#eef;display:flex;align-items:center"><div style="flex:none;height:140px;width:300px"><h3 style="margin:0;line-height:24px">Browse properties</h3><img alt="A house" src="/ok.svg" width="280" height="116" style="display:block"></div></div>` },
  { id: "ok-link-with-icon", expect: [], html: `<p><a href="/a" style="color:#36c;padding-right:13px;background:url(/ok.svg) right center/11px no-repeat">Outside link</a></p>` },
  { id: "ok-cards-to-slide", expect: [], width: 500, html: `<div style="overflow:hidden;width:460px"><ul style="display:flex;gap:10px;padding:0;margin:0;list-style:none">${[1, 2, 3, 4, 5].map((n) => `<li style="flex:none;width:190px;background:#eee"><h3 style="margin:8px">A film number ${n} with a title</h3><a href="#${n}">Watch it now</a></li>`).join("")}</ul></div>` },
  { id: "ok-cut-drawing-of-text", expect: [], html: `<div aria-hidden="true" style="width:200px;height:52px;overflow:hidden;background:#eee">${p(3)}</div>` },

  // Other
  { id: "ok-rtl", expect: [], whole: true, html: `<!doctype html><html dir="rtl" lang="ar"><body style="background:#fff;color:#222"><h1>مرحبا</h1><p>هذا نص عادي من اليمين إلى اليسار في صفحة بسيطة.</p><div style="display:flex;gap:8px"><button>حفظ</button><button>إلغاء</button></div></body></html>` },
  { id: "ok-iframe", expect: [], html: `<iframe title="Preview" style="width:400px;height:120px" srcdoc="<p>All good inside the frame</p><button>Fine</button>"></iframe>` },
  { id: "ok-shadow", expect: [], html: `<x-c></x-c><script>document.querySelector('x-c').attachShadow({mode:'open'}).innerHTML='<style>p{color:#222}</style><p>Text in a shadow root</p><button>Works</button>'</script>` },
  { id: "ok-columns-text", expect: [], html: `<div style="columns:2;width:600px">${p(10)}</div>` },
  { id: "ok-inline-code-wrap", expect: [], html: `<p style="width:220px">Run <code style="background:#eee;padding:2px 4px">pnpm install --frozen</code> and then wait for it.</p>` },
];
