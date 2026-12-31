//! End-to-end integration tests for Part B items 1–16 (map reach, speed, live events,
//! WebP screenshots, rich DOMSnapshot, and embedded real `packages/front-check`).

use front_check::cdp::CdpBrowser;
use front_check::check::{CheckOptions, WarmSession};
use front_check::chrome::HeadlessChrome;
use front_check::config::FrontConfig;
use front_check::launch::RunningServer;
use front_check::map::{MapOptions, map_project};
use front_check::sandbox::create_temp_dir;
use front_check::scripts::INSPECT_STATE_JS;
use front_check::snapshot::{capture_dom_snapshot_hash, state_fingerprint, thumb_name_for};
use front_check::types::{
    FrontDataMode, FrontEvent, FrontKind, FrontPhase, FrontProject, FrontSize, SkipWhy, VariantSpec,
};
use std::fs;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::RwLock;

/// Items 1, 2, 4, 5, 6, 16:
/// End-to-end map of `fixtures/tricky-app` proving:
/// - Real CDP mouse click opens Radix-style `pointerdown`-only menu (Item 1).
/// - Real CDP `Input.insertText` + running clock triggers `Date.now()` debounced search (Item 1).
/// - Covered button produces definite `FrontKind::DeadClick` in `problems`, while unresponsive
///   button goes ONLY to `suspected_dead_clicks`, NOT `problems` (Item 2).
/// - 30-product list collapses after 2 identical-fingerprint items AND footer button "Terms of Service"
///   below all 30 products IS reached (Item 4).
/// - Shared nav links are deduplicated globally (Item 5).
/// - Control below 4000px ("Deep Below Fold Link") is reported in `skipped` (Item 6).
#[tokio::test]
async fn tricky_app_proves_cdp_clicks_dead_clicks_list_grouping_and_skipped() {
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("fixtures/tricky-app");
    let mut opts = MapOptions::default();
    opts.concurrency = Some(2);
    opts.max_depth = 2;
    opts.max_states = 40;
    let out = map_project(&fixture, opts, None).await.unwrap();
    let map = out.map;

    // 1) Radix pointerdown-only menu opened!
    assert!(
        map.states.iter().any(|s| s.name == "Account Menu"),
        "real CDP click must open pointerdown-only Radix menu; states: {:?}",
        map.states.iter().map(|s| (&s.screen, &s.name)).collect::<Vec<_>>()
    );
    // 2) Footer button AFTER 30 products was reached (not starved by the 30-item list)!
    assert!(
        map.states.iter().any(|s| s.name == "Terms of Service"),
        "round-robin list grouping must reach footer button after 30 products"
    );
    // 3) 30 products collapsed cleanly on `/` (only 1 child state from `/` for all 30 product buttons!)
    let home_id = map
        .states
        .iter()
        .find(|s| s.steps.len() == 1 && s.steps[0].target == "/")
        .unwrap()
        .id
        .clone();
    let home_inspect_item_states = map
        .states
        .iter()
        .filter(|s| s.parent.as_deref() == Some(home_id.as_str()) && s.name.starts_with("Inspect Item"))
        .count();
    assert_eq!(
        home_inspect_item_states, 1,
        "30 identical-layout product items on `/` must collapse to exactly 1 child state (got {home_inspect_item_states})"
    );
    // 4) Modal waiting on transitionend & localStorage cart state discovered!
    assert!(map.states.iter().any(|s| s.name == "Open Drawer"));
    assert!(map.states.iter().any(|s| s.name == "Add to Cart"));
    // 5) Debounced search input triggered via real Input.insertText!
    assert!(
        map.states.iter().any(|s| s.name == "Search items"),
        "debounced search input must produce a discovered state via Input.insertText"
    );
    // 6) Covered button reported as definite `dead-click` problem matching `fromDeadClick` sentences!
    assert!(
        map.problems.values().any(|p| p.kind == FrontKind::DeadClick
            && p.title.en.contains("Clicking “Covered Action” does nothing, because something else lies on it")
            && p.title.pl.contains("Kliknięcie „Covered Action” nic nie robi, bo leży na nim coś innego")),
        "covered button must produce definite FrontKind::DeadClick matching fromDeadClick; got {:?}",
        map.problems.values().map(|p| (&p.kind, &p.title.en, &p.title.pl)).collect::<Vec<_>>()
    );
    assert!(
        !map.problems.values().any(|p| p.title.en.contains("Under Message") || p.title.en.contains("Hover Action")),
        "a button under a message that can be closed, or shown under the pointer, is not a dead click"
    );
    // 7) Silent no-op button is in `suspected_dead_clicks`, NOT in `problems`!
    assert!(
        map.suspected_dead_clicks
            .iter()
            .any(|s| s.label == "Silent Button"),
        "no-op button should be recorded in suspected_dead_clicks"
    );
    assert!(
        !map.problems
            .values()
            .any(|p| p.kind == FrontKind::DeadClick && p.title.en.contains("Silent Button")),
        "suspected dead-click must NEVER be put into FrontMap.problems"
    );
    // 8) Below-4000px link is explicitly reported in `skipped`!
    assert!(
        map.skipped
            .iter()
            .any(|s| s.what.contains("Deep Below Fold Link") && s.why == SkipWhy::Unreachable),
        "below-4000px element must appear in skipped; got {:?}",
        map.skipped
    );
    // 9) Local image asset `badge.svg` tracked in state files (Item 12)!
    let home = map
        .states
        .iter()
        .find(|s| s.steps.len() == 1 && s.steps[0].target == "/")
        .unwrap();
    assert!(
        home.files.iter().any(|f| f.ends_with("badge.svg")),
        "state.files must include image asset badge.svg; got {:?}",
        home.files
    );
}

/// Item 3: Deep single-child React wrapper divs do NOT cut off layout fingerprint,
/// and repeated rows with alternating badges share the same set-based fingerprint.
#[tokio::test]
async fn deep_wrapper_fingerprint_and_set_based_row_patterns() {
    let app_dir = create_temp_dir("test-b-item3-").unwrap();
    let wrap_open = "<div>".repeat(15);
    let wrap_close = "</div>".repeat(15);
    fs::write(
        app_dir.path().join("deep-a.html"),
        format!("<!doctype html><html><body>{wrap_open}<main><h1>Deep</h1><button>Action</button></main>{wrap_close}</body></html>"),
    )
    .unwrap();
    fs::write(
        app_dir.path().join("deep-b.html"),
        format!("<!doctype html><html><body>{wrap_open}<main><h1>Deep</h1><form><input><button>Save</button></form></main>{wrap_close}</body></html>"),
    )
    .unwrap();
    // Alternating row+badge vs grouped row+badge: must share the SAME set-based skeleton!
    fs::write(
        app_dir.path().join("list-a.html"),
        r#"<!doctype html><html><body><ul>
          <li><span>Row 1</span></li>
          <li><span>Row 2</span><b>NEW</b></li>
          <li><span>Row 3</span></li>
          <li><span>Row 4</span><b>NEW</b></li>
        </ul></body></html>"#,
    )
    .unwrap();
    fs::write(
        app_dir.path().join("list-b.html"),
        r#"<!doctype html><html><body><ul>
          <li><span>Row A</span></li>
          <li><span>Row B</span></li>
          <li><span>Row C</span><b>SALE</b></li>
        </ul></body></html>"#,
    )
    .unwrap();

    let project = FrontProject {
        root: app_dir.path().to_string_lossy().into(),
        dir: "".into(),
        label: "HTML".into(),
        start: "builtin:static".into(),
        screens: 4,
        sizes: vec![FrontSize::Desktop],
        themes: vec!["light".into()],
        languages: vec!["en".into()],
        data_modes: FrontDataMode::all(),
        allowed: true,
    };
    let (server, _, _) = RunningServer::start(&project, Duration::from_secs(10))
        .await
        .unwrap();
    let (chrome, _) = HeadlessChrome::launch(server.port).await.unwrap();
    let cdp = CdpBrowser::connect(&chrome.browser_ws_url).await.unwrap();
    let page = cdp
        .new_page(server.port, Arc::new(FrontConfig::default()), Arc::new(RwLock::new(FrontDataMode::Normal)))
        .await
        .unwrap();

    let mut skeletons = Vec::new();
    for path in ["/deep-a.html", "/deep-b.html", "/list-a.html", "/list-b.html"] {
        page.call(
            "Page.navigate",
            serde_json::json!({ "url": format!("{}{path}", server.base_url) }),
            Duration::from_secs(5),
        )
        .await
        .unwrap();
        tokio::time::sleep(Duration::from_millis(180)).await;
        let insp = page.eval_json(INSPECT_STATE_JS, Duration::from_secs(3)).await.unwrap();
        skeletons.push(insp["skeleton"].as_str().unwrap().to_string());
    }

    assert_ne!(
        state_fingerprint("/same", &skeletons[0]),
        state_fingerprint("/same", &skeletons[1]),
        "15 nested single-child wrappers must NOT blind deep structural differences"
    );
    assert_eq!(
        state_fingerprint("/list", &skeletons[2]),
        state_fingerprint("/list", &skeletons[3]),
        "repeated rows with badge/no-badge in different order must produce the exact same set-based fingerprint: {} vs {}",
        skeletons[2],
        skeletons[3]
    );

    page.close().await;
    cdp.close().await;
    drop(chrome);
    drop(server);
}

/// Item 1 (follow-up): Live browser check proving Vite `server.fs.strict` 403 on symlinked
/// `/@fs/<project_root>/node_modules/.pnpm/...` is NOT reported as a project defect, while a
/// real project 403 and a real project 404 ARE still reported as `request-failed`.
#[tokio::test]
async fn vite_symlink_pnpm_403_is_ignored_while_real_403_and_404_are_reported() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    let project_dir = create_temp_dir("test-vite-403-proj-").unwrap();
    let proj_root_str = project_dir
        .path()
        .canonicalize()
        .unwrap()
        .to_string_lossy()
        .replace('\\', "/");
    let pnpm_font_path = format!(
        "/@fs{proj_root_str}/node_modules/.pnpm/@fontsource+inter@5.3.2/node_modules/@fontsource/inter/files/inter-latin-500-normal.woff2"
    );

    let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
        .await
        .unwrap();
    let port = listener.local_addr().unwrap().port();
    let html_body = format!(
        r#"<!doctype html>
<html><body>
  <h1>Vite 403 Filter Test</h1>
  <script>
    window.__done = Promise.allSettled([
      fetch("{pnpm_font_path}"),
      fetch("/api/private-data"),
      fetch("/api/missing-data"),
    ]).then(() => true);
  </script>
</body></html>"#
    );
    let pnpm_path_bg = pnpm_font_path.clone();
    let srv_task = tokio::spawn(async move {
        while let Ok((mut stream, _)) = listener.accept().await {
            let html = html_body.clone();
            let pnpm_p = pnpm_path_bg.clone();
            tokio::spawn(async move {
                let mut buf = [0u8; 2048];
                let n = stream.read(&mut buf).await.unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                let path = req
                    .lines()
                    .next()
                    .and_then(|l| l.split_whitespace().nth(1))
                    .unwrap_or("/");
                let resp = if path == "/" {
                    format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        html.len(),
                        html
                    )
                } else if path == pnpm_p {
                    "HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain\r\nContent-Length: 9\r\nConnection: close\r\n\r\nForbidden".to_string()
                } else if path == "/api/private-data" {
                    "HTTP/1.1 403 Forbidden\r\nContent-Type: application/json\r\nContent-Length: 17\r\nConnection: close\r\n\r\n{\"error\":\"deny\"}".to_string()
                } else {
                    "HTTP/1.1 404 Not Found\r\nContent-Type: application/json\r\nContent-Length: 17\r\nConnection: close\r\n\r\n{\"error\":\"none\"}".to_string()
                };
                let _ = stream.write_all(resp.as_bytes()).await;
            });
        }
    });

    let (chrome, _) = HeadlessChrome::launch(port).await.unwrap();
    let cdp = CdpBrowser::connect(&chrome.browser_ws_url).await.unwrap();
    let page = cdp
        .new_page(
            port,
            Arc::new(FrontConfig::default()),
            Arc::new(RwLock::new(FrontDataMode::Normal)),
        )
        .await
        .unwrap();
    page.call(
        "Page.navigate",
        serde_json::json!({ "url": format!("http://127.0.0.1:{port}/") }),
        Duration::from_secs(5),
    )
    .await
    .unwrap();
    tokio::time::sleep(Duration::from_millis(450)).await;
    let _ = page.eval_json("window.__done", Duration::from_secs(5)).await;
    tokio::time::sleep(Duration::from_millis(120)).await;

    let net = page.take_stats().await;
    let probe_js = front_check::probe::ProbeConfig::default().resolve_js(None);
    let (report, _) = front_check::probe::run_probe(&page, &probe_js, false)
        .await
        .unwrap();
    let collected = front_check::probe::collect_view_probe(
        "st:v",
        &report,
        &net,
        &[],
        &[],
        project_dir.path(),
        project_dir.path(),
        "",
    );

    let req_problems: Vec<_> = collected
        .problems
        .iter()
        .filter(|p| p.kind == FrontKind::RequestFailed)
        .collect();
    assert!(
        !req_problems.iter().any(|p| p.title.en.contains("@fontsource") || p.title.en.contains(".pnpm")),
        "Vite symlinked .pnpm 403 must NOT be reported; got {:?}",
        req_problems
    );
    assert!(
        req_problems.iter().any(|p| p.title.en.contains("/api/private-data") && p.title.en.contains("403")),
        "real project 403 must still be reported; got {:?}",
        req_problems
    );
    assert!(
        req_problems.iter().any(|p| p.title.en.contains("/api/missing-data") && p.title.en.contains("404")),
        "real project 404 must still be reported; got {:?}",
        req_problems
    );

    page.close().await;
    cdp.close().await;
    drop(chrome);
    srv_task.abort();
}

/// Item 2 (follow-up): `new_actions` discovery runs ONLY on states whose `DOMSnapshot` actually
/// changed (unchanged states skip it completely), while a newly added button IS still discovered!
#[tokio::test]
async fn new_actions_runs_only_on_snapshot_changed_states_and_discovers_new_button() {
    let app_dir = create_temp_dir("test-new-actions-gated-").unwrap();
    fs::write(
        app_dir.path().join("index.html"),
        r#"<!doctype html>
<html><body>
  <h1>Home</h1>
  <button id="btn-old" onclick="document.getElementById('out').innerHTML='<p>Old</p>'">Old Action</button>
  <div id="out"></div>
</body></html>"#,
    )
    .unwrap();
    fs::write(
        app_dir.path().join("other.html"),
        r#"<!doctype html>
<html><body>
  <h1>Other</h1>
  <button id="btn-hidden-work" onclick="document.getElementById('o').innerHTML='<section><h2>Unvisited</h2></section>'">Unvisited Button</button>
  <div id="o"></div>
</body></html>"#,
    )
    .unwrap();

    let mut map_opts = MapOptions::default();
    map_opts.max_depth = 0; // Map ONLY depth-0 routes without clicking buttons yet.
    map_opts.concurrency = Some(1);
    let mut map = map_project(app_dir.path(), map_opts, None).await.unwrap().map;

    // Simulate a state whose `known_actions` is empty (so an ungated check would click its button!).
    let other_id = map
        .states
        .iter()
        .find(|s| s.steps.first().map(|st| st.target.as_str()) == Some("/other.html"))
        .unwrap()
        .id
        .clone();
    map.meta.get_mut(&other_id).unwrap().known_actions.clear();

    let mut session = WarmSession::start(map.project.clone(), None, Duration::from_secs(15), Some(1))
        .await
        .unwrap();

    // 1) Check with `--changed other.html` when `other.html` did NOT actually change (same DOMSnapshot!):
    // `new_actions` MUST NOT run on unchanged DOMSnapshot -> state count stays 2!
    let mut opts_unchanged = CheckOptions::default();
    opts_unchanged.concurrency = Some(1);
    opts_unchanged.changed_files = vec!["other.html".into()];
    let r1 = session.check(&mut map, &opts_unchanged, None).await.unwrap();
    assert_eq!(r1.run.phase, FrontPhase::Done);
    assert_eq!(
        map.states.len(),
        2,
        "unchanged DOMSnapshot must NOT trigger new_actions exploration"
    );

    // 2) Now edit `index.html` to add a brand-new button `Bonus` -> DOMSnapshot changes ->
    // `new_actions` MUST discover `Bonus` and emit `FrontEvent::States`!
    fs::write(
        app_dir.path().join("index.html"),
        r#"<!doctype html>
<html><body>
  <h1>Home</h1>
  <button id="btn-old" onclick="document.getElementById('out').innerHTML='<p>Old</p>'">Old Action</button>
  <button id="btn-bonus" onclick="document.getElementById('out').innerHTML='<dialog open><h2>Bonus Modal</h2></dialog>'">Bonus</button>
  <div id="out"></div>
</body></html>"#,
    )
    .unwrap();

    let mut events = Vec::<FrontEvent>::new();
    let mut opts_changed = CheckOptions::default();
    opts_changed.concurrency = Some(1);
    opts_changed.update_baseline = true;
    let mut cb = |ev: FrontEvent| events.push(ev);
    let r2 = session
        .check(&mut map, &opts_changed, Some(&mut cb))
        .await
        .unwrap();
    assert_eq!(r2.run.phase, FrontPhase::Done);
    assert!(
        map.states.iter().any(|s| s.name == "Bonus"),
        "newly added button on a changed DOMSnapshot MUST still be discovered; states={:?}",
        map.states.iter().map(|s| &s.name).collect::<Vec<_>>()
    );
    assert!(
        events.iter().any(|e| matches!(e, FrontEvent::States { states, .. } if states.iter().any(|s| s.name == "Bonus"))),
        "FrontEvent::States must be emitted for newly discovered button"
    );

    session.close().await;
}

/// Items 6 & 7:
/// - Unreachable dynamic route (`app/items/[slug]/page.tsx`) is reported in `skipped`.
/// - Next.js 15 `<nextjs-portal>` dev badge is NOT treated as `serverError` and is hidden during probe.
#[tokio::test]
async fn nextjs15_portal_not_server_error_and_dynamic_route_reported_skipped() {
    let app_dir = create_temp_dir("test-b-item6-7-").unwrap();
    fs::write(
        app_dir.path().join("index.html"),
        r#"<!doctype html>
<html><body>
  <h1>Next 15 Style Page</h1>
  <p>Healthy content rendered fine.</p>
  <nextjs-portal></nextjs-portal>
  <script>
    const p = document.querySelector('nextjs-portal');
    const sr = p.attachShadow({ mode: 'open' });
    sr.innerHTML = '<div style="position:fixed;bottom:12px;left:12px">Next.js 15 Dev Tools</div>';
  </script>
</body></html>"#,
    )
    .unwrap();
    // Add an unreachable dynamic route file under app/items/[slug]/page.tsx.
    fs::create_dir_all(app_dir.path().join("app/items/[slug]")).unwrap();
    fs::write(
        app_dir.path().join("app/items/[slug]/page.tsx"),
        "export default function Item() { return null; }",
    )
    .unwrap();

    let out = map_project(app_dir.path(), MapOptions::default(), None)
        .await
        .unwrap();
    assert_eq!(out.run.phase, FrontPhase::Done);
    assert_eq!(
        out.map.states.len(),
        1,
        "page with Next 15 dev-tools <nextjs-portal> must NOT be skipped as serverError"
    );
    assert!(
        out.map
            .skipped
            .iter()
            .any(|s| s.what == "/items/[slug]" && s.why == SkipWhy::Unreachable),
        "unreachable parameterized route /items/[slug] must be reported in skipped; got {:?}",
        out.map.skipped
    );
}

/// Item 8: Unsupported theme (`dark`) and language (`pl`) are confirmed on the first states
/// and pruned so the engine never double-counts them!
#[tokio::test]
async fn unsupported_theme_and_language_are_pruned_not_double_counted() {
    let app_dir = create_temp_dir("test-b-item8-").unwrap();
    fs::write(
        app_dir.path().join("index.html"),
        "<!doctype html><html><body><h1>Only Light English</h1><p>Static copy.</p></body></html>",
    )
    .unwrap();
    fs::write(
        app_dir.path().join("about.html"),
        "<!doctype html><html><body><h1>About Page</h1><p>Still English.</p></body></html>",
    )
    .unwrap();

    let mut map = map_project(app_dir.path(), MapOptions::default(), None)
        .await
        .unwrap()
        .map;
    // Pretend static discovery guessed both dark theme and Polish language.
    map.project.themes = vec!["light".into(), "dark".into()];
    map.project.languages = vec!["en".into(), "pl".into()];

    let mut session = WarmSession::start(map.project.clone(), None, Duration::from_secs(15), Some(1))
        .await
        .unwrap();
    let mut opts = CheckOptions::default();
    opts.concurrency = Some(1);
    opts.all_states = true;
    opts.confirm_variants = true;
    opts.variants = vec![
        VariantSpec {
            size: FrontSize::Desktop,
            theme: "light".into(),
            language: "en".into(),
            data: FrontDataMode::Normal,
        },
        VariantSpec {
            size: FrontSize::Desktop,
            theme: "dark".into(),
            language: "en".into(),
            data: FrontDataMode::Normal,
        },
        VariantSpec {
            size: FrontSize::Desktop,
            theme: "light".into(),
            language: "pl".into(),
            data: FrontDataMode::Normal,
        },
    ];
    let outcome = session.check(&mut map, &opts, None).await.unwrap();
    assert_eq!(outcome.run.phase, FrontPhase::Done);
    // Both `dark` and `pl` produced identical pages, so they must be pruned -> only 2 views (2 states x 1 variant), NOT 6!
    assert_eq!(outcome.views.len(), 2, "unsupported dark & pl variants must be pruned");
    assert_eq!(map.project.themes, vec!["light".to_string()]);
    assert_eq!(map.project.languages, vec!["en".to_string()]);

    session.close().await;
}

/// Item 9: Without a mock config, `empty` mode uses the real JSON shape observed in `normal` mode
/// (e.g. a top-level array `[]`, NOT `{"items":[]}` which would crash `.map()`), and blocked
/// external requests are recorded in `map.unanswered_requests`.
#[tokio::test]
async fn data_modes_use_observed_normal_shape_and_record_unanswered_requests() {
    let app_dir = create_temp_dir("test-b-item9-").unwrap();
    fs::write(
        app_dir.path().join("items.json"),
        r#"[{"id":1,"name":"Alpha"},{"id":2,"name":"Beta"}]"#,
    )
    .unwrap();
    fs::write(
        app_dir.path().join("index.html"),
        r#"<!doctype html>
<html><body>
  <h1>Array Consumer</h1>
  <ul id="list"></ul>
  <script>
    fetch('/items.json')
      .then((r) => r.json())
      .then((arr) => {
        // Would throw TypeError if engine fabricated {"items":[]} instead of real array shape []!
        document.getElementById('list').innerHTML = arr.map((x) => `<li>${x.name}</li>`).join('');
      });
    fetch('https://unmocked.example.invalid/ping').catch(() => {});
  </script>
</body></html>"#,
    )
    .unwrap();

    let mut map = map_project(app_dir.path(), MapOptions::default(), None)
        .await
        .unwrap()
        .map;
    assert!(
        map.observed_api_shapes.contains_key("GET /items.json"),
        "normal mode must record real JSON shape of GET /items.json; got {:?}",
        map.observed_api_shapes
    );
    assert!(
        map.unanswered_requests
            .iter()
            .any(|r| r.url.contains("unmocked.example.invalid")),
        "blocked external request must be recorded in unanswered_requests"
    );

    let mut session = WarmSession::start(map.project.clone(), None, Duration::from_secs(15), Some(1))
        .await
        .unwrap();
    let mut opts = CheckOptions::default();
    opts.concurrency = Some(1);
    opts.all_states = true;
    opts.confirm_variants = false;
    opts.variants = vec![VariantSpec {
        size: FrontSize::Desktop,
        theme: "light".into(),
        language: "en".into(),
        data: FrontDataMode::Empty,
    }];
    let out = session.check(&mut map, &opts, None).await.unwrap();
    assert_eq!(out.run.phase, FrontPhase::Done);
    assert!(
        !out.problems.iter().any(|p| p.kind == FrontKind::JsError),
        "empty mode using observed array shape [] must NOT crash with JsError; got {:?}",
        out.problems
    );

    session.close().await;
}

/// Items 10 & 11:
/// - Events (`States` & `Views`) stream live BEFORE the final `Run { phase: Done }` during `map`.
/// - Multi-page map checkpoints its `pending_frontier` on limit, and resuming picks up the rest!
#[tokio::test]
async fn live_events_stream_during_map_and_resumes_from_checkpoint() {
    let app_dir = create_temp_dir("test-b-item10-11-").unwrap();
    let ckpt_dir = create_temp_dir("test-b-ckpt-").unwrap();
    let ckpt_path = ckpt_dir.path().join("map-ckpt.json");

    fs::write(
        app_dir.path().join("index.html"),
        r#"<!doctype html>
<html><body>
  <h1>Hub</h1>
  <button id="b1" onclick="document.getElementById('out').innerHTML='<section><h2>One</h2></section>'">Panel One</button>
  <button id="b2" onclick="document.getElementById('out').innerHTML='<article><h2>Two</h2><p>Body</p></article>'">Panel Two</button>
  <button id="b3" onclick="document.getElementById('out').innerHTML='<aside><h2>Three</h2><ul><li>A</li></ul></aside>'">Panel Three</button>
  <button id="b4" onclick="document.getElementById('out').innerHTML='<form><h2>Four</h2><input></form>'">Panel Four</button>
  <div id="out"></div>
</body></html>"#,
    )
    .unwrap();

    // Run 1: Stop early at max_states = 3 with 2 pages and live event callback.
    let mut events = Vec::<FrontEvent>::new();
    let mut opts1 = MapOptions::default();
    opts1.max_states = 3;
    opts1.concurrency = Some(2);
    opts1.checkpoint_path = Some(ckpt_path.clone());
    let mut cb = |ev: FrontEvent| events.push(ev);
    let out1 = map_project(app_dir.path(), opts1, Some(&mut cb))
        .await
        .unwrap();

    assert_eq!(out1.map.states.len(), 3);
    assert!(
        !out1.map.pending_frontier.is_empty(),
        "limited map must persist pending_frontier for resume"
    );
    assert!(ckpt_path.is_file(), "checkpoint file must be written on disk");

    // Verify `Views` arrived BEFORE the final `Run { phase: Done }`!
    let final_run_idx = events
        .iter()
        .rposition(|e| matches!(e, FrontEvent::Run { run } if run.phase == FrontPhase::Done))
        .expect("expected final Done run event");
    assert!(
        events[..final_run_idx]
            .iter()
            .any(|e| matches!(e, FrontEvent::Views { .. })),
        "Views must stream live during map before final Run event"
    );

    // Run 2: Resume from saved checkpoint -> discovers the remaining panels up to all 5 states!
    let loaded = front_check::types::FrontMap::load(&ckpt_path).unwrap();
    let mut opts2 = MapOptions::default();
    opts2.max_states = 10;
    opts2.concurrency = Some(2);
    opts2.resume_from = Some(loaded);
    let out2 = map_project(app_dir.path(), opts2, None).await.unwrap();
    assert_eq!(
        out2.map.states.len(),
        5,
        "resumed map must finish discovering all 5 states (got {})",
        out2.map.states.len()
    );
}

/// Items 12, 13 & 14:
/// - Replacing an image (`badge.svg`) under the same URL forces screenshot comparison & detects pixel change (Item 12).
/// - Changing only `border-color` changes `DOMSnapshot` hash (Item 13).
/// - Full-page WebP screenshot captures beyond viewport (> 1600px), writes a small `.thumb.webp`,
///   and prunes older versions so only newest + `before` remain (Item 14).
#[tokio::test]
async fn asset_change_rich_snapshot_and_full_page_webp_with_thumbnails_and_pruning() {
    let app_dir = create_temp_dir("test-b-item12-14-").unwrap();
    let shots_dir = create_temp_dir("test-b-shots-").unwrap();

    let svg_v1 = r##"<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60"><rect width="120" height="60" fill="#2563eb"/></svg>"##;
    let svg_v2 = r##"<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60"><rect width="120" height="60" fill="#dc2626"/><circle cx="60" cy="30" r="20" fill="#facc15"/></svg>"##;
    let svg_v3 = r##"<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60"><rect width="120" height="60" fill="#16a34a"/></svg>"##;

    fs::write(app_dir.path().join("badge.svg"), svg_v1).unwrap();
    let make_html = |border_color: &str| {
        format!(
            r#"<!doctype html>
<html><body style="margin:0;padding:24px;background:#fff">
  <div id="card" style="border:4px solid {border_color};border-radius:12px;box-shadow:0 2px 8px rgba(0,0,0,0.15);padding:16px">
    <h1>Tall Page</h1>
    <img src="/badge.svg" alt="Badge" width="120" height="60" />
  </div>
  <div style="height:1800px;background:linear-gradient(#f8fafc,#e2e8f0)"></div>
  <footer><p>Bottom content well below viewport</p></footer>
</body></html>"#
        )
    };
    fs::write(app_dir.path().join("index.html"), make_html("#111111")).unwrap();

    let mut map_opts = MapOptions::default();
    map_opts.save_screenshots_dir = Some(shots_dir.path().to_path_buf());
    let mut map = map_project(app_dir.path(), map_opts, None)
        .await
        .unwrap()
        .map;
    let vid = map.views.keys().next().unwrap().clone();
    let shot1 = map.views[&vid].shot.clone().expect("expected WebP shot");
    assert!(shot1.name.ends_with(".webp"), "full shot must be WebP: {}", shot1.name);
    assert!(
        shot1.height >= 1800,
        "full-page captureBeyondViewport must exceed 1800px height, got {}",
        shot1.height
    );
    let full_bytes = fs::read(shots_dir.path().join(&shot1.name)).unwrap();
    assert_eq!(&full_bytes[..4], b"RIFF", "shot file must be valid WebP");
    let thumb1_path = shots_dir.path().join(thumb_name_for(&shot1.name));
    assert!(thumb1_path.is_file(), "thumbnail WebP must be written alongside full shot");
    let thumb_bytes = fs::read(&thumb1_path).unwrap();
    assert!(
        thumb_bytes.len() < full_bytes.len(),
        "thumbnail ({} B) should be smaller than full-page WebP ({} B)",
        thumb_bytes.len(),
        full_bytes.len()
    );

    let mut session = WarmSession::start(map.project.clone(), None, Duration::from_secs(15), Some(1))
        .await
        .unwrap();

    // Item 12: Replace `badge.svg` content under the SAME URL without changing HTML!
    fs::write(app_dir.path().join("badge.svg"), svg_v2).unwrap();
    let mut check_opts = CheckOptions::default();
    check_opts.concurrency = Some(1);
    check_opts.save_screenshots_dir = Some(shots_dir.path().to_path_buf());
    check_opts.update_baseline = true;
    let r_asset = session.check(&mut map, &check_opts, None).await.unwrap();
    assert_eq!(r_asset.run.phase, FrontPhase::Done);
    assert_eq!(
        r_asset.run.changed, 1,
        "replacing badge.svg under the same URL must force screenshot diff and mark view changed"
    );
    let shot2 = map.views[&vid].shot.clone().unwrap();
    assert_ne!(shot2.name, shot1.name);

    // Item 13: Change ONLY border-color in HTML -> DOMSnapshot hash MUST change!
    let snap_before = capture_dom_snapshot_hash(&session.pages[0], session.server.port)
        .await
        .unwrap()
        .0;
    fs::write(app_dir.path().join("index.html"), make_html("#ef4444")).unwrap();
    fs::write(app_dir.path().join("badge.svg"), svg_v3).unwrap();
    let r_border = session.check(&mut map, &check_opts, None).await.unwrap();
    assert_eq!(r_border.run.changed, 1);
    let snap_after = capture_dom_snapshot_hash(&session.pages[0], session.server.port)
        .await
        .unwrap()
        .0;
    assert_ne!(
        snap_before, snap_after,
        "DOMSnapshot must detect border-color change"
    );
    let shot3 = map.views[&vid].shot.clone().unwrap();

    // Item 14: Retention cleanup — shot1 & thumb1 MUST be deleted; shot2 (before) + shot3 (newest) kept!
    assert!(!shots_dir.path().join(&shot1.name).exists(), "oldest shot1 must be pruned");
    assert!(!thumb1_path.exists(), "oldest thumb1 must be pruned");
    assert!(shots_dir.path().join(&shot2.name).exists(), "previous shot2 must be kept");
    assert!(shots_dir.path().join(&shot3.name).exists(), "newest shot3 must be kept");

    session.close().await;
}

/// Item 15: Embedded real `packages/front-check` bundle (with zero stub and zero target-dir lookup)
/// detects real rules like `contrast` and `no-name` that the old stub never had.
#[tokio::test]
async fn embedded_real_front_check_detects_contrast_and_no_name_without_stub() {
    let app_dir = create_temp_dir("test-b-item15-").unwrap();
    fs::write(
        app_dir.path().join("index.html"),
        r#"<!doctype html>
<html><body style="background:#ffffff;padding:24px;font-family:sans-serif">
  <h1>Accessibility Probe</h1>
  <p style="color:#e5e5e5;background:#ffffff;font-size:14px">Almost invisible low contrast text on white background.</p>
  <button style="width:40px;height:40px;background:#111;color:#fff;border:none"></button>
</body></html>"#,
    )
    .unwrap();

    let out = map_project(app_dir.path(), MapOptions::default(), None)
        .await
        .unwrap();
    assert!(
        out.problems.iter().any(|p| p.kind == FrontKind::Contrast),
        "embedded real packages/front-check must detect contrast defect; got {:?}",
        out.problems.iter().map(|p| (&p.kind, &p.title.en)).collect::<Vec<_>>()
    );
    assert!(
        out.problems.iter().any(|p| p.kind == FrontKind::NoName),
        "embedded real packages/front-check must detect unnamed button (`no-name`); got {:?}",
        out.problems.iter().map(|p| (&p.kind, &p.title.en)).collect::<Vec<_>>()
    );
}

/// Items 2 & 3 (merge dopisek):
/// - `Report.review` suspicions (e.g., pale text with `aria-hidden="true"` or text on background image)
///   are counted and returned separately in `outcome.review` / `outcome.review_count`, NEVER mixed into `problems`!
/// - `Report.settling > 0` triggers bounded re-checks (retrying until settled, and capping at `MAX_SETTLING_ATTEMPTS`).
#[tokio::test]
async fn review_list_kept_separate_and_settling_retries_with_attempt_limit() {
    let app_dir = create_temp_dir("test-review-settling-").unwrap();
    fs::write(
        app_dir.path().join("index.html"),
        r#"<!doctype html>
<html><body style="background:#ffffff;padding:24px;font-family:sans-serif">
  <h1>Review Separation</h1>
  <p aria-hidden="true" style="color:#d4d4d4;background:#ffffff;font-size:14px">Decorative pale hidden copy</p>
</body></html>"#,
    )
    .unwrap();

    // 1) Real packages/front-check puts pale `aria-hidden` text into `review`, NOT `problems`.
    let mapped = map_project(app_dir.path(), MapOptions::default(), None)
        .await
        .unwrap();
    assert_eq!(
        mapped.problems.len(),
        0,
        "aria-hidden pale text suspicion must NOT be mixed into problems; got {:?}",
        mapped.problems
    );
    assert!(
        mapped.review_count >= 1 && !mapped.review.is_empty(),
        "aria-hidden pale text must be counted & returned in review; got review={:?}",
        mapped.review
    );
    assert_eq!(mapped.run.problems, 0);

    // 2) Verify `settling > 0` retries in `run_probe` and respects `MAX_SETTLING_ATTEMPTS`.
    let project = FrontProject {
        root: app_dir.path().to_string_lossy().into(),
        dir: "".into(),
        label: "HTML".into(),
        start: "builtin:static".into(),
        screens: 1,
        sizes: vec![FrontSize::Desktop],
        themes: vec!["light".into()],
        languages: vec!["en".into()],
        data_modes: FrontDataMode::all(),
        allowed: true,
    };
    let (server, _, _) = RunningServer::start(&project, Duration::from_secs(10))
        .await
        .unwrap();
    let (chrome, _) = HeadlessChrome::launch(server.port).await.unwrap();
    let cdp = CdpBrowser::connect(&chrome.browser_ws_url).await.unwrap();
    let page = cdp
        .new_page(
            server.port,
            Arc::new(FrontConfig::default()),
            Arc::new(RwLock::new(FrontDataMode::Normal)),
        )
        .await
        .unwrap();
    page.call(
        "Page.navigate",
        serde_json::json!({ "url": format!("{}/", server.base_url) }),
        Duration::from_secs(5),
    )
    .await
    .unwrap();
    tokio::time::sleep(Duration::from_millis(200)).await;

    // Case A: settling drops 2 -> 1 -> 0 across 3 calls.
    let settling_then_ready_js = r#"
      globalThis.__calls = 0;
      globalThis.__frontCheck = {
        check() {
          globalThis.__calls++;
          const remaining = Math.max(0, 3 - globalThis.__calls);
          return { problems: [], review: [], settling: remaining, ms: 1, view: { width: 1280, height: 820, pageWidth: 1280, pageHeight: 820 } };
        }
      };
    "#;
    let (rep_a, _) = front_check::probe::run_probe(&page, settling_then_ready_js, false)
        .await
        .unwrap();
    assert_eq!(rep_a.settling, 0, "run_probe must retry until settling reaches 0");
    let calls_a = page
        .eval_json("globalThis.__calls", Duration::from_secs(2))
        .await
        .unwrap()
        .as_u64()
        .unwrap();
    assert_eq!(calls_a, 3);

    // Case B: settling stays > 0 forever -> must stop after MAX_SETTLING_ATTEMPTS retries!
    page.eval_json("delete globalThis.__frontCheck; globalThis.__calls = 0;", Duration::from_secs(2))
        .await
        .unwrap();
    let always_settling_js = r#"
      globalThis.__calls = 0;
      globalThis.__frontCheck = {
        check() {
          globalThis.__calls++;
          return { problems: [], review: [], settling: 2, ms: 1, view: { width: 1280, height: 820, pageWidth: 1280, pageHeight: 820 } };
        }
      };
    "#;
    let (rep_b, _) = front_check::probe::run_probe(&page, always_settling_js, false)
        .await
        .unwrap();
    assert_eq!(rep_b.settling, 2);
    let calls_b = page
        .eval_json("globalThis.__calls", Duration::from_secs(2))
        .await
        .unwrap()
        .as_u64()
        .unwrap() as usize;
    assert_eq!(
        calls_b,
        1 + front_check::probe::MAX_SETTLING_ATTEMPTS,
        "run_probe must cap settling retries at MAX_SETTLING_ATTEMPTS"
    );

    page.close().await;
    cdp.close().await;
    drop(chrome);
    drop(server);
}
