//! How an artifact is shown. The window of Desk puts it in a frame without its own
//! origin (`sandbox="allow-scripts"`), and this scheme sends it with rules under which
//! it can load and send nothing:
//! - no address is allowed for anything, so no network, no files and no other artifact,
//! - no origin, so no cookies and no storage, and Desk's window is a stranger to it,
//! - no way to Desk's commands. The permissions do not stop it: Tauri takes every scheme
//!   the app registers for the app's own. What stops it is that the frame never gets the
//!   key every command needs, and that the bridge is taken away from it and from the
//!   frames it makes (`plugin`).
//!
//! `/<id>/<version>/live` runs the page's own scripts under these rules, `still`
//! (thumbnails, cards) runs none.
use super::store::Store;
use super::{Artifact, Format};
use crate::preview::{Doc, MERMAID_JS, render_scoped};
use tauri::http::{Response, header};

pub const SCHEME: &str = "deskartifact";
const MERMAID: &str = "/_desk/mermaid.js";

/// Only where a page was seen to stay inside with its scripts on. In WebView2 the scripts
/// Desk starts with, and the key of its commands in them, get into every frame.
const LIVE_SCRIPTS: bool = cfg!(target_os = "macos");

/// The policy covers what loads an address; calls between computers (WebRTC) are not
/// among them, and neither is the bridge to Desk's commands.
macro_rules! take_away {
    () => {
        r#"for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection", "RTCDataChannel", "RTCSessionDescription", "RTCIceCandidate", "WebTransport", "ipc"]) {
    try { delete window[name]; } catch {}
    try { Object.defineProperty(window, name, { value: undefined, configurable: false, writable: false }); } catch {}
  }
  // `window.webkit` itself cannot be taken away, only its way of sending.
  try {
    const bridge = Object.getPrototypeOf(window.webkit.messageHandlers.ipc);
    Object.defineProperty(bridge, "postMessage", { value: undefined, configurable: false, writable: false });
  } catch {}"#
    };
}

/// Before the page's first script. Once loaded, the page tells Desk its size, so that a mockup of
/// a whole window is shown on a screen of that size and not squeezed into the panel. The window
/// takes two numbers from it and nothing else (pageSize.ts); a page could always send messages there.
const GUARD: &str = concat!(
    "<!doctype html><script>(() => {\n  ",
    take_away!(),
    r#"
  addEventListener("load", () => {
    const page = document.documentElement;
    parent.postMessage({ deskArtifact: [page.scrollWidth, page.scrollHeight] }, "*");
  }, { once: true });
  document.currentScript.remove();
})();</script>"#
);

/// A page can make frames of its own, with new objects in them. The webview runs this in every
/// frame before anything else. It lets go only the frames of a site in the browser; a frame can
/// hide who is above it, so not knowing counts as being in Desk.
const FRAME_GUARD: &str = concat!(
    r#"(() => {
  if (window === window.top) return;
  const above = location.ancestorOrigins;
  const top = above?.[above.length - 1];
  if (/^https?:/.test(top) && !/^https?:\/\/(tauri\.)?localhost(:\d+)?$/.test(top)) return;
  "#,
    take_away!(),
    "\n})();"
);

pub fn plugin<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new("artifact-frames")
        .js_init_script_on_all_frames(FRAME_GUARD)
        .on_webview_ready(|webview| {
            #[cfg(target_os = "macos")]
            if may_ask(webview.label()) {
                super::hints::block(&webview, &crate::env::support_dir().join("artifact-rules"));
            }
            #[cfg(not(target_os = "macos"))]
            let _ = webview;
        })
        .build()
}

/// Only the windows that show conversations; a page in the browser panel gets nothing.
pub fn may_ask(webview: &str) -> bool {
    webview == "main" || webview.starts_with("session-")
}

pub fn serve(store: &Store, path: &str) -> Response<Vec<u8>> {
    if path == MERMAID {
        return Response::builder()
            .header(header::CONTENT_TYPE, "text/javascript; charset=utf-8")
            .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
            .body(MERMAID_JS.to_vec())
            .unwrap_or_else(|_| not_found());
    }
    let parts: Vec<&str> = path.trim_start_matches('/').split('/').collect();
    let [id, version, how @ ("live" | "still")] = parts[..] else { return not_found() };
    let Ok(version) = version.parse::<u32>() else { return not_found() };
    match store.read(id, Some(version)) {
        Ok((artifact, bytes)) => page(&artifact, bytes, how == "live"),
        Err(_) => not_found(),
    }
}

pub fn not_found() -> Response<Vec<u8>> {
    let mut none = Response::new(b"not found".to_vec());
    *none.status_mut() = tauri::http::StatusCode::NOT_FOUND;
    none
}

fn page(artifact: &Artifact, bytes: Vec<u8>, live: bool) -> Response<Vec<u8>> {
    let nonce = format!("{:032x}", rand::random::<u128>());
    let mut scripts = "'none'".to_string();
    let body = match artifact.format {
        Format::Html => {
            if live && LIVE_SCRIPTS {
                scripts = "'unsafe-inline'".into();
            }
            [GUARD.as_bytes(), &bytes].concat()
        }
        Format::Markdown => {
            if live {
                scripts = format!("'nonce-{nonce}'");
            }
            let text = String::from_utf8_lossy(&bytes);
            render_scoped(std::path::Path::new(&artifact.name), Doc::Markdown, &text, &nonce).into_bytes()
        }
        // In an <img> an SVG runs no scripts and opens no links.
        picture => {
            use base64::Engine;
            let data = base64::engine::general_purpose::STANDARD.encode(&bytes);
            format!(
                "<!doctype html><meta charset=\"utf-8\"><style>html{{height:100%}}body{{margin:0;min-height:100%;display:flex}}img{{margin:auto;max-width:100%}}</style><img alt=\"\" src=\"data:{};base64,{data}\">",
                picture.mime()
            )
            .into_bytes()
        }
    };
    let policy = format!(
        "default-src 'none'; script-src {scripts}; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; \
         connect-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'; object-src 'none'; manifest-src 'none'; \
         form-action 'none'; base-uri 'none'; webrtc 'block'; sandbox{}",
        if live { " allow-scripts" } else { "" }
    );
    Response::builder()
        .header(header::CONTENT_TYPE, "text/html; charset=utf-8")
        .header(header::CONTENT_SECURITY_POLICY, policy)
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(header::REFERRER_POLICY, "no-referrer")
        .header(header::X_DNS_PREFETCH_CONTROL, "off")
        .header(header::CACHE_CONTROL, "no-store")
        .header("Permissions-Policy", "camera=(), microphone=(), geolocation=(), display-capture=(), clipboard-read=(), clipboard-write=()")
        .body(body)
        .unwrap_or_else(|_| not_found())
}

#[cfg(test)]
mod tests {
    use super::super::Kind;
    use super::super::store::Draft;
    use super::super::store::tests::{html, png};
    use super::*;

    struct Shown {
        status: u16,
        policy: String,
        body: String,
    }

    fn show(store: &Store, path: &str) -> Shown {
        let r = serve(store, path);
        let policy = r.headers().get(header::CONTENT_SECURITY_POLICY).map(|p| p.to_str().unwrap().to_string()).unwrap_or_default();
        Shown { status: r.status().as_u16(), policy, body: String::from_utf8_lossy(r.body()).into_owned() }
    }

    fn rule<'a>(policy: &'a str, name: &str) -> &'a str {
        policy.split(';').map(str::trim).find_map(|r| r.strip_prefix(name)).unwrap_or_else(|| panic!("no {name} in {policy}")).trim()
    }

    /// Every way out that a hostile page may try is closed by a rule of its own. That WebKit
    /// keeps these rules is checked by hand in the real window (docs/ARCHITECTURE.md, Artifacts).
    #[test]
    fn a_hostile_page_is_sent_with_rules_that_leave_it_nothing() {
        let tmp = tempfile::tempdir().unwrap();
        let store = Store::new(tmp.path().into());
        let hostile = include_str!("hostile.html");
        let a = store.create("/p", "Zła", Kind::Mockup, html(hostile)).unwrap();
        let live = show(&store, &format!("/{}/1/live", a.id));
        assert_eq!(live.status, 200);
        for name in ["default-src", "connect-src", "frame-src", "child-src", "worker-src", "object-src", "manifest-src", "form-action", "base-uri"] {
            assert_eq!(rule(&live.policy, name), "'none'", "{name}");
        }
        assert_eq!(rule(&live.policy, "script-src"), if LIVE_SCRIPTS { "'unsafe-inline'" } else { "'none'" }, "no address and no eval");
        assert_eq!(rule(&live.policy, "sandbox"), "allow-scripts", "no origin, no windows, no forms, no way to the top");
        for name in ["img-src", "media-src", "font-src", "style-src"] {
            assert!(rule(&live.policy, name).split(' ').all(|s| ["data:", "blob:", "'unsafe-inline'"].contains(&s)), "{name}");
        }
        // The guard comes before anything of the page.
        assert!(live.body.starts_with(GUARD) && live.body.ends_with(hostile));
        // The size of the page is all that Desk's own script tells the window.
        assert_eq!((GUARD.matches("postMessage(").count(), GUARD.contains("deskArtifact: [page.scrollWidth, page.scrollHeight]")), (1, true));
        for guard in [GUARD, FRAME_GUARD] {
            assert!(guard.contains("\"RTCPeerConnection\"") && guard.contains("messageHandlers.ipc"));
        }

        let still = show(&store, &format!("/{}/1/still", a.id));
        assert_eq!((rule(&still.policy, "script-src"), rule(&still.policy, "sandbox")), ("'none'", ""));
    }

    #[test]
    fn a_document_and_a_picture_run_nothing_of_their_own() {
        let tmp = tempfile::tempdir().unwrap();
        let store = Store::new(tmp.path().into());
        let of = |format, bytes: Vec<u8>| store.create("/p", "A", Kind::Other, Draft { bytes, format, ..html("") }).unwrap().id;
        let md = of(Format::Markdown, b"# Plan\n<script>alert(1)</script>\n\n```mermaid\ngraph TD\n```\n".to_vec());
        let live = show(&store, &format!("/{md}/1/live"));
        assert!(live.body.contains("<h1>Plan</h1>"));
        let nonce = rule(&live.policy, "script-src").strip_prefix("'nonce-").unwrap().trim_end_matches('\'');
        assert!(nonce.len() == 32 && live.body.contains(&format!("<script nonce=\"{nonce}\" src=\"{MERMAID}\">")));
        assert!(!show(&store, &format!("/{md}/1/live")).body.contains(nonce), "a new one every time");
        assert_eq!(rule(&show(&store, &format!("/{md}/1/still")).policy, "script-src"), "'none'");

        let svg = of(Format::Svg, b"<svg onload=\"alert(1)\"><script>alert(2)</script></svg>".to_vec());
        for id in [svg, of(Format::Png, png(2, 2))] {
            let live = show(&store, &format!("/{id}/1/live"));
            assert_eq!(rule(&live.policy, "script-src"), "'none'");
            assert!(!live.body.contains("alert") && live.body.contains("src=\"data:image/"));
        }
    }

    #[test]
    fn nothing_else_is_served() {
        let tmp = tempfile::tempdir().unwrap();
        let store = Store::new(tmp.path().join("artifacts"));
        std::fs::write(tmp.path().join("1.html"), "tajne").unwrap();
        let a = store.create("/p", "A", Kind::Other, html("<p>x</p>")).unwrap().id;
        for path in ["/", "", "/../1/live", "/%2e%2e/1/live", &format!("/{a}/2/live"), &format!("/{a}/1"), &format!("/{a}/1/live/x"), &format!("/{a}/meta.json/live"), &format!("/{a}/1/raw")] {
            assert_eq!(show(&store, path).status, 404, "{path}");
        }
        assert_eq!(show(&store, MERMAID).status, 200);
        assert!(may_ask("main") && may_ask("session-chat-1") && !may_ask("preview") && !may_ask("freefall"));
    }
}
