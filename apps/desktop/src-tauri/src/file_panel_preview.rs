//! Isolated preview webview for the session file panel. Only a snapshot of the
//! explicitly selected file is served; no folder capability, navigation or IPC.
use std::collections::HashMap;
use std::hash::{BuildHasher, RandomState};
use std::path::Path;
use std::sync::Mutex;
use tauri::http::{Request, Response, header};
use tauri::webview::WebviewBuilder;
use tauri::{LogicalPosition, LogicalSize, Manager, WebviewUrl, Window};
use url::Url;

fn label(window: &Window) -> String {
    format!("file-panel-preview-{}", window.label())
}
struct Payload {
    token: String,
    data: Vec<u8>,
    mime: &'static str,
    csp: String,
}
static CURRENT: std::sync::LazyLock<Mutex<HashMap<String, Payload>>> =
    std::sync::LazyLock::new(Default::default);

fn prepare(root: &Path, rel: &str) -> Result<Payload, String> {
    let root = crate::file_panel::root(root)?;
    let bytes = crate::file_panel::bytes(&root, rel)?;
    let token = format!("{:016x}", RandomState::new().hash_one((&root, rel)));
    let nonce = format!("{:016x}", RandomState::new().hash_one(&token));
    let ext = Path::new(rel)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let (data, mime) = match ext.as_str() {
        "md" | "markdown" | "mdx" | "mmd" | "mermaid" => {
            let text = std::str::from_utf8(&bytes).map_err(|_| {
                tr!(
                    "Nieobsługiwane kodowanie pliku.",
                    "Unsupported file encoding."
                )
            })?;
            let kind = if matches!(ext.as_str(), "mmd" | "mermaid") {
                crate::preview::Doc::Mermaid
            } else {
                crate::preview::Doc::Markdown
            };
            (
                crate::preview::render_scoped(Path::new(rel), kind, text, &nonce).into_bytes(),
                "text/html; charset=utf-8",
            )
        }
        "png" => (bytes, "image/png"),
        "jpg" | "jpeg" => (bytes, "image/jpeg"),
        "gif" => (bytes, "image/gif"),
        "webp" => (bytes, "image/webp"),
        "svg" => (bytes, "image/svg+xml"),
        "pdf" => (bytes, "application/pdf"),
        _ => {
            return Err(tr!(
                "Ten plik ma podgląd tekstowy.",
                "This file uses a text preview."
            )
            .into());
        }
    };
    Ok(Payload {
        token,
        data,
        mime,
        csp: format!(
            "default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'nonce-{nonce}'; connect-src 'none'; form-action 'none'; base-uri 'none'; object-src 'none'"
        ),
    })
}
pub fn serve(req: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    let token = req.uri().path().trim_start_matches("/panel/");
    let current = CURRENT.lock().unwrap();
    let Some(p) = current.values().find(|p| p.token == token) else {
        return Response::builder().status(404).body(Vec::new()).unwrap();
    };
    Response::builder()
        .header(header::CONTENT_TYPE, p.mime)
        .header(header::CONTENT_SECURITY_POLICY, &p.csp)
        .header("Cache-Control", "no-store")
        .header("X-Content-Type-Options", "nosniff")
        .body(p.data.clone())
        .unwrap()
}
fn permits(label: &str, url: &Url) -> bool {
    let own_origin = (url.scheme() == crate::preview::SCHEME
        && url.host_str() == Some("localhost"))
        || (cfg!(windows)
            && url.scheme() == "http"
            && url.host_str() == Some("deskpreview.localhost"));
    own_origin
        && CURRENT
            .lock()
            .unwrap()
            .get(label)
            .is_some_and(|p| url.path() == format!("/panel/{}", p.token))
}

pub fn open(
    window: &Window,
    root: &Path,
    rel: &str,
    bounds: crate::preview::Bounds,
) -> Result<(), String> {
    let payload = prepare(root, rel)?;
    let url = Url::parse(&format!(
        "{}://localhost/panel/{}",
        crate::preview::SCHEME,
        payload.token
    ))
    .map_err(|e| e.to_string())?;
    let label = label(window);
    CURRENT.lock().unwrap().insert(label.clone(), payload);
    let result = (|| {
        if let Some(view) = window.get_webview(&label) {
            view.set_position(LogicalPosition::new(bounds.x, bounds.y))?;
            view.set_size(LogicalSize::new(
                bounds.width.max(1.0),
                bounds.height.max(1.0),
            ))?;
            view.navigate(url)?;
            return view.show();
        }
        let owner = label.clone();
        window
            .add_child(
                WebviewBuilder::new(label, WebviewUrl::External(url))
                    .on_navigation(move |url| permits(&owner, url)),
                LogicalPosition::new(bounds.x, bounds.y),
                LogicalSize::new(bounds.width.max(1.0), bounds.height.max(1.0)),
            )
            .map(|_| ())
    })();
    if result.is_err() {
        close(window);
    }
    result.map_err(|e| e.to_string())
}

pub fn place(window: &Window, bounds: crate::preview::Bounds) {
    if let Some(view) = window.get_webview(&label(window)) {
        let _ = view.set_position(LogicalPosition::new(bounds.x, bounds.y));
        let _ = view.set_size(LogicalSize::new(
            bounds.width.max(1.0),
            bounds.height.max(1.0),
        ));
    }
}

pub fn forget(window: &Window) {
    CURRENT.lock().unwrap().remove(&label(window));
}

pub fn close(window: &Window) {
    forget(window);
    if let Some(view) = window.get_webview(&label(window)) {
        let _ = view.close();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn snapshot_preview_uses_existing_renderer_without_folder_or_network_access() {
        let t = tempfile::tempdir().unwrap();
        std::fs::write(t.path().join("note.md"), "# Safe\n<img src=\"https://example.test/track\"><script>bad()</script>\n\x60\x60\x60mermaid\ngraph TD; A-->B\n\x60\x60\x60").unwrap();
        let p = prepare(t.path(), "note.md").unwrap();
        let html = String::from_utf8(p.data).unwrap();
        assert!(html.contains("<h1>Safe</h1>"));
        assert!(html.contains("/_desk/mermaid.js"));
        assert!(!html.contains("<base "));
        assert!(p.csp.contains("connect-src 'none'"));
        assert!(p.csp.contains("img-src data:"));
        assert!(!p.csp.contains("unsafe-eval"));
        assert!(!permits(
            "test",
            &Url::parse("https://example.test").unwrap()
        ));
    }
    #[test]
    fn native_media_has_a_separate_payload_per_window() {
        let temp = tempfile::tempdir().unwrap();
        for (window, file, bytes, mime) in [
            (
                "pdf-test-window",
                "document.pdf",
                b"%PDF-1.4".as_slice(),
                "application/pdf",
            ),
            (
                "image-test-window",
                "image.png",
                b"\x89PNG".as_slice(),
                "image/png",
            ),
        ] {
            std::fs::write(temp.path().join(file), bytes).unwrap();
            let payload = prepare(temp.path(), file).unwrap();
            let url = format!(
                "{}://localhost/panel/{}",
                crate::preview::SCHEME,
                payload.token
            );
            CURRENT.lock().unwrap().insert(window.into(), payload);
            assert!(permits(window, &Url::parse(&url).unwrap()));
            assert!(!permits("another-window", &Url::parse(&url).unwrap()));
            let request = Request::builder().uri(&url).body(Vec::new()).unwrap();
            let reply = serve(&request);
            assert_eq!(reply.headers()[header::CONTENT_TYPE], mime);
            assert_eq!(reply.body().as_slice(), bytes);
            CURRENT.lock().unwrap().remove(window);
            assert_eq!(serve(&request).status(), 404);
        }
    }

    #[test]
    fn preview_too_rejects_private_and_outside_files() {
        let t = tempfile::tempdir().unwrap();
        std::fs::write(t.path().join(".env"), "fake").unwrap();
        assert!(prepare(t.path(), ".env").is_err());
        assert!(prepare(t.path(), "../outside.pdf").is_err());
        std::fs::write(t.path().join("image.png"), [137, 80, 78, 71]).unwrap();
        assert_eq!(prepare(t.path(), "image.png").unwrap().mime, "image/png");
        std::fs::write(t.path().join("doc.pdf"), "%PDF-1.4").unwrap();
        assert_eq!(
            prepare(t.path(), "doc.pdf").unwrap().mime,
            "application/pdf"
        );
    }
}
