//! Static frontend discovery without running any code or commands.
//! Starts from the `run_targets` approach in Desk's `src/project.rs` and extends it
//! for monorepos, framework/bundler recognition, static route estimation, themes and languages.

use crate::types::{FrontDataMode, FrontProject, FrontSize};
use serde_json::Value;
use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};

const SKIP_DIRS: &[&str] = &[
    "node_modules",
    "target",
    "dist",
    "build",
    ".next",
    ".nuxt",
    ".svelte-kit",
    ".git",
    "vendor",
    "__pycache__",
    "src-tauri",
    "fixtures",
];

/// Discover all web frontends inside `root` without executing any commands.
pub fn discover_fronts(root: &Path) -> Result<Vec<FrontProject>, String> {
    let root = root
        .canonicalize()
        .map_err(|e| format!("Cannot read project directory {}: {e}", root.display()))?;
    if !root.is_dir() {
        return Err(format!("{} is not a directory", root.display()));
    }

    let candidates = find_candidate_dirs(&root);
    let mut fronts = Vec::new();
    let mut seen_rel = BTreeSet::new();

    for dir in candidates {
        let rel = dir
            .strip_prefix(&root)
            .map(|p| p.to_string_lossy().replace('\\', "/"))
            .unwrap_or_default();
        if !seen_rel.insert(rel.clone()) {
            continue;
        }
        if let Some(proj) = inspect_front(&root, &dir, &rel) {
            fronts.push(proj);
        }
    }

    // Prefer concrete sub-app fronts in a monorepo over a root wrapper when root has no
    // direct frontend dependencies of its own.
    if fronts.len() > 1 {
        let has_sub_front = fronts.iter().any(|f| !f.dir.is_empty());
        if has_sub_front {
            fronts.retain(|f| {
                !f.dir.is_empty() || has_direct_web_app(&root)
            });
        }
    }

    // Stable order: web apps first, then alphabetical by dir.
    fronts.sort_by(|a, b| {
        front_priority(a)
            .cmp(&front_priority(b))
            .then_with(|| a.dir.cmp(&b.dir))
    });

    Ok(fronts)
}

fn front_priority(p: &FrontProject) -> u8 {
    if p.label.contains("Vite") || p.label.contains("Next") {
        0
    } else if p.label.contains("HTML") {
        1
    } else {
        2
    }
}

fn has_direct_web_app(root: &Path) -> bool {
    if root.join("index.html").is_file() {
        return true;
    }
    if root.join("next.config.js").is_file()
        || root.join("next.config.mjs").is_file()
        || root.join("next.config.ts").is_file()
        || root.join("vite.config.ts").is_file()
        || root.join("vite.config.js").is_file()
        || root.join("vite.config.mjs").is_file()
    {
        return true;
    }
    false
}

fn find_candidate_dirs(root: &Path) -> Vec<PathBuf> {
    let mut dirs = vec![root.to_path_buf()];

    // Check pnpm-workspace.yaml globs (simple line-based parser, no extra crate needed).
    if let Ok(yaml) = fs::read_to_string(root.join("pnpm-workspace.yaml")) {
        for line in yaml.lines() {
            let trimmed = line.trim().trim_start_matches('-').trim();
            let pattern = trimmed.trim_matches('"').trim_matches('\'');
            if pattern.is_empty() || pattern.starts_with('#') || pattern.contains(':') {
                continue;
            }
            expand_simple_glob(root, pattern, &mut dirs);
        }
    }

    // Check package.json workspaces.
    if let Some(pkg) = read_json(&root.join("package.json")) {
        let ws_list: Vec<&str> = match pkg.get("workspaces") {
            Some(Value::Array(arr)) => arr.iter().filter_map(Value::as_str).collect(),
            Some(Value::Object(obj)) => obj
                .get("packages")
                .and_then(Value::as_array)
                .map(|arr| arr.iter().filter_map(Value::as_str).collect())
                .unwrap_or_default(),
            _ => Vec::new(),
        };
        for pattern in ws_list {
            expand_simple_glob(root, pattern, &mut dirs);
        }
    }

    // Also probe common frontend folders up to depth 2.
    for common in ["apps", "packages", "web", "frontend", "client", "site", "ui"] {
        let sub = root.join(common);
        if sub.is_dir() {
            dirs.push(sub.clone());
            if let Ok(entries) = fs::read_dir(&sub) {
                for entry in entries.flatten() {
                    let p = entry.path();
                    if p.is_dir() {
                        let name = entry.file_name().to_string_lossy().to_string();
                        if !name.starts_with('.') && !SKIP_DIRS.contains(&name.as_str()) {
                            dirs.push(p);
                        }
                    }
                }
            }
        }
    }

    dirs
}

fn expand_simple_glob(root: &Path, pattern: &str, out: &mut Vec<PathBuf>) {
    let pattern = pattern.trim_start_matches("./").trim_end_matches('/');
    if let Some(prefix) = pattern.strip_suffix("/*") {
        let base = root.join(prefix);
        if let Ok(entries) = fs::read_dir(&base) {
            for entry in entries.flatten() {
                let p = entry.path();
                if p.is_dir() {
                    let name = entry.file_name().to_string_lossy().to_string();
                    if !name.starts_with('.') && !SKIP_DIRS.contains(&name.as_str()) {
                        out.push(p);
                    }
                }
            }
        }
    } else if !pattern.contains('*') {
        let p = root.join(pattern);
        if p.is_dir() {
            out.push(p);
        }
    }
}

fn inspect_front(root: &Path, dir: &Path, rel: &str) -> Option<FrontProject> {
    let pkg = read_json(&dir.join("package.json"));
    let has_index_html = dir.join("index.html").is_file();

    let (label, start) = if let Some(ref pkg_json) = pkg {
        // Ignore pure React Native / Expo mobile apps (not web frontends unless web scripts exist).
        if is_non_web_package(pkg_json, dir) {
            return None;
        }
        let detected_label = detect_framework_label(pkg_json, dir)?;
        let detected_start = detect_start_command(root, dir, pkg_json)?;
        (detected_label, detected_start)
    } else if has_index_html {
        ("HTML".to_string(), "builtin:static".to_string())
    } else {
        return None;
    };

    let routes = discover_static_routes(dir);
    let screens = routes.len().max(1);
    let themes = detect_themes(dir);
    let languages = detect_languages(dir);
    let small = if smallest_window_width(dir).is_some_and(|width| width >= 600.0) {
        FrontSize::Window
    } else {
        FrontSize::Phone
    };
    let sizes = vec![FrontSize::Desktop, small];

    Some(FrontProject {
        root: root.to_string_lossy().to_string(),
        dir: rel.to_string(),
        label,
        start,
        screens,
        sizes,
        themes,
        languages,
        data_modes: FrontDataMode::all(),
        allowed: true,
    })
}

/// The narrowest window that a Tauri app lets its owner make, over all its windows. `None`: not such an app, or one of
/// its windows has no limit.
fn smallest_window_width(dir: &Path) -> Option<f64> {
    let conf = read_json(&dir.join("src-tauri/tauri.conf.json"))?;
    let windows = conf.get("app")?.get("windows")?.as_array()?;
    windows
        .iter()
        .map(|w| w.get("minWidth").and_then(Value::as_f64).unwrap_or(0.0))
        .reduce(f64::min)
}

fn is_non_web_package(pkg: &Value, dir: &Path) -> bool {
    let has_dep = |name: &str| has_pkg_dep(pkg, name);
    // Expo / React Native mobile app without Vite/Next/web HTML entry.
    if (has_dep("expo") || has_dep("react-native"))
        && !has_dep("vite")
        && !has_dep("next")
        && !dir.join("index.html").is_file()
    {
        return true;
    }
    false
}

fn has_pkg_dep(pkg: &Value, name: &str) -> bool {
    for section in ["dependencies", "devDependencies", "peerDependencies"] {
        if pkg
            .get(section)
            .and_then(Value::as_object)
            .is_some_and(|m| m.contains_key(name))
        {
            return true;
        }
    }
    false
}

fn detect_framework_label(pkg: &Value, dir: &Path) -> Option<String> {
    let has = |name: &str| has_pkg_dep(pkg, name);
    let has_vite = has("vite")
        || dir.join("vite.config.ts").is_file()
        || dir.join("vite.config.js").is_file()
        || dir.join("vite.config.mjs").is_file();
    let has_next = has("next")
        || dir.join("next.config.js").is_file()
        || dir.join("next.config.mjs").is_file()
        || dir.join("next.config.ts").is_file();
    let has_nuxt = has("nuxt");
    let has_astro = has("astro");
    let has_sveltekit = has("@sveltejs/kit");
    let has_remix = has("@remix-run/react") || has("@remix-run/dev");
    let has_angular = has("@angular/core");
    let has_react = has("react");
    let has_vue = has("vue");
    let has_svelte = has("svelte");

    if has_next {
        return Some("Next.js".into());
    }
    if has_nuxt {
        return Some("Nuxt".into());
    }
    if has_sveltekit {
        return Some("SvelteKit".into());
    }
    if has_astro {
        return Some("Astro".into());
    }
    if has_remix {
        return Some("Remix".into());
    }
    if has_angular {
        return Some("Angular".into());
    }
    if has_vite {
        if has_react {
            return Some("React + Vite".into());
        }
        if has_vue {
            return Some("Vue + Vite".into());
        }
        if has_svelte {
            return Some("Svelte + Vite".into());
        }
        return Some("Vite".into());
    }
    if has_react && has("react-scripts") {
        return Some("React (CRA)".into());
    }
    if dir.join("index.html").is_file() {
        return Some("HTML".into());
    }
    None
}

/// Package manager detection modeled on `src/project.rs::package_manager`.
pub fn package_manager(root: &Path, dir: &Path) -> &'static str {
    for base in [dir, root] {
        if base.join("pnpm-lock.yaml").is_file() {
            return "pnpm";
        }
        if base.join("yarn.lock").is_file() {
            return "yarn";
        }
        if base.join("bun.lockb").is_file() || base.join("bun.lock").is_file() {
            return "bun";
        }
        if base.join("package-lock.json").is_file() {
            return "npm";
        }
    }
    "npm"
}

fn script_rank(name: &str, cmd: &str) -> u8 {
    let lower = cmd.to_ascii_lowercase();
    // Avoid launching desktop Tauri/Electron shells when we want the web frontend.
    if lower.contains("tauri") || lower.contains("electron") {
        return 50;
    }
    match name {
        "dev:web" | "web" => 0,
        "dev" => 1,
        "start:web" => 2,
        "start" => 3,
        "serve" | "preview" => 4,
        n if n.starts_with("dev:") => 5,
        _ => 10,
    }
}

fn detect_start_command(root: &Path, dir: &Path, pkg: &Value) -> Option<String> {
    let scripts = pkg.get("scripts").and_then(Value::as_object);
    if let Some(scripts) = scripts {
        let pm = package_manager(root, dir);
        let mut candidates: Vec<(&String, &str, u8)> = scripts
            .iter()
            .filter_map(|(name, val)| {
                let cmd = val.as_str()?;
                let rank = script_rank(name, cmd);
                if rank < 10 {
                    Some((name, cmd, rank))
                } else {
                    None
                }
            })
            .collect();
        candidates.sort_by_key(|(name, _, rank)| (*rank, (*name).clone()));
        if let Some((name, _, _)) = candidates.first() {
            let safe = script_arg(name);
            return Some(match pm {
                "npm" => format!("npm run {safe}"),
                _ => format!("{pm} {safe}"),
            });
        }
    }

    if dir.join("index.html").is_file() {
        return Some("builtin:static".into());
    }
    None
}

fn script_arg(name: &str) -> String {
    let plain = !name.is_empty()
        && !name.starts_with('-')
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || ":_.-/@".contains(c));
    if plain {
        name.to_string()
    } else {
        format!("'{}'", name.replace('\'', "'\\''"))
    }
}

/// Statically discover routes/screens inside a frontend directory without executing code.
pub fn discover_static_routes(dir: &Path) -> Vec<String> {
    let mut routes = BTreeSet::new();
    routes.insert("/".to_string());

    // 1. Plain multi-page HTML files at root of `dir`.
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_file()
                && path.extension().and_then(|e| e.to_str()) == Some("html")
                && let Some(stem) = path.file_stem().and_then(|s| s.to_str())
            {
                if stem == "index" {
                    routes.insert("/".into());
                } else if !stem.starts_with('_') && !matches!(stem, "404" | "500") {
                    routes.insert(format!("/{stem}.html"));
                }
            }
        }
    }

    // 2. Next.js / Nuxt file-system routing (`app/**/page.*`, `src/app/**/page.*`, `pages/**/*`, `src/pages/**/*`).
    for app_dir in [dir.join("app"), dir.join("src/app")] {
        if app_dir.is_dir() {
            collect_next_app_routes(&app_dir, &app_dir, 0, &mut routes);
        }
    }
    for pages_dir in [dir.join("pages"), dir.join("src/pages")] {
        if pages_dir.is_dir() {
            collect_pages_routes(&pages_dir, &pages_dir, 0, &mut routes);
        }
    }

    // 3. Static route literals inside router/navigation files (React Router, TanStack Router, Vue Router).
    let mut source_files = Vec::new();
    collect_source_files(dir, 0, &mut source_files);
    let mut uses_hash_router = false;
    let mut router_contents = Vec::new();
    let mut nav_contents = Vec::new();
    for file in source_files {
        let name = file
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let is_router = name.contains("router")
            || name.contains("routes")
            || name == "app.tsx"
            || name == "app.jsx"
            || name == "app.vue"
            || name == "main.tsx"
            || name == "main.ts";
        let is_nav = name == "nav.ts"
            || name == "nav.tsx"
            || name == "nav.js"
            || name == "navigation.ts"
            || name == "navigation.tsx"
            || name == "routes.ts"
            || name == "routes.tsx";
        if !is_router && !is_nav {
            continue;
        }
        if let Ok(content) = fs::read_to_string(&file) {
            if content.contains("createHashHistory") || content.contains("HashRouter") {
                uses_hash_router = true;
            }
            if is_router {
                router_contents.push(content.clone());
            }
            if is_nav {
                nav_contents.push(content);
            }
        }
    }
    for content in &router_contents {
        extract_route_literals(content, uses_hash_router, &mut routes);
    }
    for content in &nav_contents {
        extract_nav_route_map(content, uses_hash_router, &mut routes);
    }

    routes.into_iter().collect()
}

/// Discover parameterized / dynamic routes (`[slug]`, `[id]`, `:id`, `$id`) that cannot be
/// opened directly without a concrete link — reported in `skipped` when no link reaches them.
pub fn discover_dynamic_routes(dir: &Path) -> Vec<String> {
    let mut dynamic = BTreeSet::new();

    for app_dir in [dir.join("app"), dir.join("src/app")] {
        if app_dir.is_dir() {
            collect_next_dynamic_app_routes(&app_dir, &app_dir, 0, &mut dynamic);
        }
    }
    for pages_dir in [dir.join("pages"), dir.join("src/pages")] {
        if pages_dir.is_dir() {
            collect_dynamic_pages_routes(&pages_dir, &pages_dir, 0, &mut dynamic);
        }
    }

    let mut source_files = Vec::new();
    collect_source_files(dir, 0, &mut source_files);
    for file in source_files {
        let name = file
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if !(name.contains("router")
            || name.contains("routes")
            || name == "app.tsx"
            || name == "app.jsx"
            || name == "app.vue"
            || name == "main.tsx"
            || name == "main.ts")
        {
            continue;
        }
        if let Ok(content) = fs::read_to_string(&file) {
            extract_dynamic_route_literals(&content, &mut dynamic);
        }
    }

    dynamic.into_iter().collect()
}

fn collect_next_dynamic_app_routes(
    base: &Path,
    dir: &Path,
    depth: usize,
    out: &mut BTreeSet<String>,
) {
    if depth > 6 {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if path.is_dir() {
            if name == "api" || name.starts_with('_') || name.starts_with('.') {
                continue;
            }
            collect_next_dynamic_app_routes(base, &path, depth + 1, out);
        } else if matches!(
            name.as_str(),
            "page.tsx" | "page.jsx" | "page.ts" | "page.js"
        ) {
            let rel = dir.strip_prefix(base).unwrap_or(Path::new(""));
            let mut segs = Vec::new();
            let mut has_dynamic = false;
            for comp in rel.components() {
                let s = comp.as_os_str().to_string_lossy();
                if s.starts_with('(') && s.ends_with(')') {
                    continue;
                }
                if s.contains('[') {
                    has_dynamic = true;
                }
                segs.push(s.to_string());
            }
            if has_dynamic && !segs.is_empty() {
                out.insert(format!("/{}", segs.join("/")));
            }
        }
    }
}

fn collect_dynamic_pages_routes(
    base: &Path,
    dir: &Path,
    depth: usize,
    out: &mut BTreeSet<String>,
) {
    if depth > 6 {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if path.is_dir() {
            if name == "api" || name.starts_with('_') || name.starts_with('.') {
                continue;
            }
            collect_dynamic_pages_routes(base, &path, depth + 1, out);
        } else if let Some(ext) = path.extension().and_then(|e| e.to_str())
            && matches!(ext, "tsx" | "jsx" | "ts" | "js" | "vue")
        {
            let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("");
            if stem.starts_with('_') || matches!(stem, "404" | "500") {
                continue;
            }
            let rel_dir = dir.strip_prefix(base).unwrap_or(Path::new(""));
            let mut segs: Vec<String> = rel_dir
                .components()
                .map(|c| c.as_os_str().to_string_lossy().to_string())
                .collect();
            if stem != "index" {
                segs.push(stem.to_string());
            }
            if segs.iter().any(|s| s.contains('[')) {
                out.insert(format!("/{}", segs.join("/")));
            }
        }
    }
}

fn extract_dynamic_route_literals(content: &str, out: &mut BTreeSet<String>) {
    for line in content.lines() {
        for needle in ["path: \"/", "path: '/", "path=\"/", "path='/"] {
            let mut rest = line;
            while let Some(pos) = rest.find(needle) {
                let start = pos + needle.len() - 1;
                let quote = if needle.ends_with("\"/") { '"' } else { '\'' };
                if let Some(end) = rest[start + 1..].find(quote) {
                    let route = &rest[start..start + 1 + end];
                    if route.starts_with('/')
                        && route.len() <= 80
                        && !route.contains(' ')
                        && !route.contains('*')
                        && (route.contains(':') || route.contains('[') || route.contains('$'))
                    {
                        out.insert(route.to_string());
                    }
                    rest = &rest[start + 1 + end + 1..];
                } else {
                    break;
                }
            }
        }
    }
}

/// Checks whether a concrete URL pathname (e.g. `"/products/42"`) matches a parameterized
/// route pattern (e.g. `"/products/[slug]"` or `"/products/:id"`).
pub fn concrete_route_matches_dynamic(pattern: &str, concrete: &str) -> bool {
    let p_segs: Vec<&str> = pattern.trim_matches('/').split('/').collect();
    let c_segs: Vec<&str> = concrete
        .split('#')
        .next()
        .unwrap_or(concrete)
        .split('?')
        .next()
        .unwrap_or(concrete)
        .trim_matches('/')
        .split('/')
        .collect();
    if p_segs.len() != c_segs.len() {
        return false;
    }
    p_segs.iter().zip(c_segs.iter()).all(|(p, c)| {
        if p.starts_with('[') || p.starts_with(':') || p.starts_with('$') {
            !c.is_empty()
        } else {
            p == c
        }
    })
}

fn collect_next_app_routes(base: &Path, dir: &Path, depth: usize, out: &mut BTreeSet<String>) {
    if depth > 6 {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if path.is_dir() {
            if name == "api" || name.starts_with('_') || name.starts_with('.') {
                continue;
            }
            collect_next_app_routes(base, &path, depth + 1, out);
        } else if matches!(
            name.as_str(),
            "page.tsx" | "page.jsx" | "page.ts" | "page.js"
        ) {
            let rel = dir.strip_prefix(base).unwrap_or(Path::new(""));
            let mut segs = Vec::new();
            let mut has_dynamic = false;
            for comp in rel.components() {
                let s = comp.as_os_str().to_string_lossy();
                if s.starts_with('(') && s.ends_with(')') {
                    // Next.js route group, omitted from URL.
                    continue;
                }
                if s.contains('[') {
                    has_dynamic = true;
                    break;
                }
                segs.push(s.to_string());
            }
            if !has_dynamic {
                let route = if segs.is_empty() {
                    "/".to_string()
                } else {
                    format!("/{}", segs.join("/"))
                };
                out.insert(route);
            }
        }
    }
}

fn collect_pages_routes(base: &Path, dir: &Path, depth: usize, out: &mut BTreeSet<String>) {
    if depth > 6 {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if path.is_dir() {
            if name == "api" || name.starts_with('_') || name.starts_with('.') {
                continue;
            }
            collect_pages_routes(base, &path, depth + 1, out);
        } else if let Some(ext) = path.extension().and_then(|e| e.to_str())
            && matches!(ext, "tsx" | "jsx" | "ts" | "js" | "vue")
        {
            let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("");
            if stem.starts_with('_') || stem.contains('[') || matches!(stem, "404" | "500") {
                continue;
            }
            let rel_dir = dir.strip_prefix(base).unwrap_or(Path::new(""));
            let mut segs: Vec<String> = rel_dir
                .components()
                .map(|c| c.as_os_str().to_string_lossy().to_string())
                .collect();
            if segs.iter().any(|s| s.contains('[')) {
                continue;
            }
            if stem != "index" {
                segs.push(stem.to_string());
            }
            let route = if segs.is_empty() {
                "/".to_string()
            } else {
                format!("/{}", segs.join("/"))
            };
            out.insert(route);
        }
    }
}

fn extract_route_literals(content: &str, uses_hash_router: bool, out: &mut BTreeSet<String>) {
    for line in content.lines() {
        for needle in ["path: \"/", "path: '/", "path=\"/", "path='/"] {
            let mut rest = line;
            while let Some(pos) = rest.find(needle) {
                let start = pos + needle.len() - 1;
                let quote = if needle.ends_with("\"/") { '"' } else { '\'' };
                if let Some(end) = rest[start + 1..].find(quote) {
                    let route = &rest[start..start + 1 + end];
                    if is_static_route(route) {
                        insert_route(route, uses_hash_router, out);
                    }
                    rest = &rest[start + 1 + end + 1..];
                } else {
                    break;
                }
            }
        }
    }
}

fn extract_nav_route_map(content: &str, uses_hash_router: bool, out: &mut BTreeSet<String>) {
    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("//") || trimmed.starts_with("import ") {
            continue;
        }
        // Match object entries like `settings: "/settings",` or `home: '/'`.
        if let Some((_, rhs)) = trimmed.split_once(':') {
            let rhs = rhs.trim();
            for quote in ['"', '\''] {
                if let Some(after) = rhs.strip_prefix(quote)
                    && let Some(end) = after.find(quote)
                {
                    let val = &after[..end];
                    if is_static_route(val) && !val.contains('.') {
                        insert_route(val, uses_hash_router, out);
                    }
                }
            }
        }
    }
}

fn insert_route(route: &str, uses_hash_router: bool, out: &mut BTreeSet<String>) {
    if uses_hash_router && route != "/" {
        out.insert(format!("/#{route}"));
    } else {
        out.insert(route.to_string());
    }
}

fn is_static_route(route: &str) -> bool {
    !route.is_empty()
        && route.starts_with('/')
        && !route.contains(':')
        && !route.contains('$')
        && !route.contains('*')
        && !route.contains('[')
        && !route.contains(' ')
        && route.len() <= 80
}

fn collect_source_files(dir: &Path, depth: usize, out: &mut Vec<PathBuf>) {
    if depth > 4 || out.len() > 2500 {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if path.is_dir() {
            if !name.starts_with('.') && !SKIP_DIRS.contains(&name.as_str()) {
                collect_source_files(&path, depth + 1, out);
            }
        } else if !name.contains(".test.")
            && !name.contains(".spec.")
            && let Some(ext) = path.extension().and_then(|e| e.to_str())
            && matches!(ext, "ts" | "tsx" | "js" | "jsx" | "vue" | "css" | "html")
        {
            out.push(path);
        }
    }
}

fn detect_themes(dir: &Path) -> Vec<String> {
    let mut files = Vec::new();
    collect_source_files(dir, 0, &mut files);
    let mut has_dark = false;
    for f in files.iter().take(120) {
        if let Ok(text) = fs::read_to_string(f)
            && (text.contains("prefers-color-scheme")
                || text.contains("data-theme")
                || text.contains("windowTheme")
                || text.contains(".dark")
                || text.contains("dark:"))
        {
            has_dark = true;
            break;
        }
    }
    if has_dark {
        vec!["light".into(), "dark".into()]
    } else {
        vec!["light".into()]
    }
}

fn detect_languages(dir: &Path) -> Vec<String> {
    let mut langs = BTreeSet::new();
    for folder in ["lang", "locales", "i18n", "src/locales", "src/i18n", "src/lang"] {
        let p = dir.join(folder);
        if let Ok(entries) = fs::read_dir(&p) {
            for entry in entries.flatten() {
                let stem = entry
                    .path()
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("")
                    .to_ascii_lowercase();
                if matches!(stem.as_str(), "pl" | "en" | "de" | "fr" | "es") {
                    langs.insert(stem);
                }
            }
        }
    }
    if langs.is_empty() {
        // Also scan for bilingual `pl`/`en` toggles (like Desk's `lang === "pl"`).
        let mut files = Vec::new();
        collect_source_files(dir, 0, &mut files);
        for f in files.iter().take(60) {
            if let Ok(text) = fs::read_to_string(f)
                && (text.contains("\"pl\"") && text.contains("\"en\""))
            {
                langs.insert("pl".into());
                langs.insert("en".into());
                break;
            }
        }
    }
    if langs.is_empty() {
        vec!["en".into()]
    } else {
        langs.into_iter().collect()
    }
}

fn read_json(path: &Path) -> Option<Value> {
    serde_json::from_str(&fs::read_to_string(path).ok()?).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn discovers_static_html_project() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("index.html"), "<html><body>Hi</body></html>").unwrap();
        fs::write(dir.path().join("about.html"), "<html><body>About</body></html>").unwrap();
        let fronts = discover_fronts(dir.path()).unwrap();
        assert_eq!(fronts.len(), 1);
        assert_eq!(fronts[0].label, "HTML");
        assert_eq!(fronts[0].start, "builtin:static");
        assert_eq!(fronts[0].screens, 2);
    }

    #[test]
    fn a_desktop_app_is_checked_in_its_smallest_window_and_not_as_a_phone() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("index.html"), "<html><body>Hi</body></html>").unwrap();
        let sizes = || discover_fronts(dir.path()).unwrap()[0].sizes.clone();
        assert_eq!(sizes(), [FrontSize::Desktop, FrontSize::Phone]);

        fs::create_dir_all(dir.path().join("src-tauri")).unwrap();
        let conf = dir.path().join("src-tauri/tauri.conf.json");
        fs::write(&conf, r#"{"app":{"windows":[{"label":"main","minWidth":800}]}}"#).unwrap();
        assert_eq!(sizes(), [FrontSize::Desktop, FrontSize::Window]);
        // Without a limit the window can be as narrow as a phone.
        fs::write(&conf, r#"{"app":{"windows":[{"label":"main","minWidth":800},{"label":"bar"}]}}"#).unwrap();
        assert_eq!(sizes(), [FrontSize::Desktop, FrontSize::Phone]);
    }

    #[test]
    fn discovers_monorepo_react_vite_and_next_fronts() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(
            dir.path().join("pnpm-workspace.yaml"),
            "packages:\n  - \"apps/*\"\n",
        )
        .unwrap();
        fs::write(dir.path().join("pnpm-lock.yaml"), "").unwrap();

        let web = dir.path().join("apps/web");
        fs::create_dir_all(web.join("src")).unwrap();
        fs::write(
            web.join("package.json"),
            r#"{"name":"web","scripts":{"dev":"vite"},"dependencies":{"react":"19.0.0"},"devDependencies":{"vite":"6.0.0"}}"#,
        )
        .unwrap();
        fs::write(
            web.join("src/App.tsx"),
            r#"<Route path="/cart" /><Route path="/settings" />"#,
        )
        .unwrap();

        let ssr = dir.path().join("apps/site");
        fs::create_dir_all(ssr.join("app/pricing")).unwrap();
        fs::write(
            ssr.join("package.json"),
            r#"{"name":"site","scripts":{"dev":"next dev"},"dependencies":{"next":"15.0.0","react":"19.0.0"}}"#,
        )
        .unwrap();
        fs::write(ssr.join("app/page.tsx"), "export default function Home(){}").unwrap();
        fs::write(
            ssr.join("app/pricing/page.tsx"),
            "export default function Pricing(){}",
        )
        .unwrap();

        let fronts = discover_fronts(dir.path()).unwrap();
        assert_eq!(fronts.len(), 2);
        let site = fronts.iter().find(|f| f.dir == "apps/site").unwrap();
        assert_eq!(site.label, "Next.js");
        assert_eq!(site.start, "pnpm dev");
        assert_eq!(site.screens, 2);

        let react_front = fronts.iter().find(|f| f.dir == "apps/web").unwrap();
        assert_eq!(react_front.label, "React + Vite");
        assert_eq!(react_front.start, "pnpm dev");
        assert_eq!(react_front.screens, 3); // /, /cart, /settings
    }
}
