//! Signed application updates powered by `tauri-plugin-updater` (no `gh` CLI).
//!
//! Endpoint: `https://github.com/knehrybecki/desk2/releases/latest/download/latest.json`
//!
//! Prerelease builds (e.g. `2.0.0-alpha.1`) can also discover newer prerelease
//! manifests from the public GitHub Releases API because GitHub's
//! `/releases/latest` redirect skips releases flagged `prerelease: true`.
//! In every case, `tauri-plugin-updater` verifies the manifest and artifact
//! signature against the embedded `pubkey` before installing.
//!
//! If `TAURI_SIGNING_PRIVATE_KEY` was missing when this binary was built, or
//! `plugins.updater.pubkey` is still the placeholder, the updater reports
//! `unavailable` with an honest reason instead of crashing or pretending to be
//! up to date.

use base64::Engine;
use serde::Serialize;
use std::cmp::Ordering;
use std::fmt;
use std::path::PathBuf;
use tauri::{AppHandle, Emitter};
use url::Url;

pub const REPO: &str = "knehrybecki/desk2";
pub const PINNED_ENDPOINT_PREFIX: &str = "https://github.com/knehrybecki/desk2/";
pub const RELEASES_URL: &str = "https://github.com/knehrybecki/desk2/releases";
pub const LATEST_JSON_ENDPOINT: &str =
    "https://github.com/knehrybecki/desk2/releases/latest/download/latest.json";
pub const PUBKEY_PLACEHOLDER_PREFIX: &str = "REPLACE_WITH_TAURI_SIGNER_PUBKEY";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PreIdent {
    Numeric(u64),
    AlphaNum(String),
}

impl Ord for PreIdent {
    fn cmp(&self, other: &Self) -> Ordering {
        match (self, other) {
            (Self::Numeric(a), Self::Numeric(b)) => a.cmp(b),
            (Self::Numeric(_), Self::AlphaNum(_)) => Ordering::Less,
            (Self::AlphaNum(_), Self::Numeric(_)) => Ordering::Greater,
            (Self::AlphaNum(a), Self::AlphaNum(b)) => a.cmp(b),
        }
    }
}

impl PartialOrd for PreIdent {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl fmt::Display for PreIdent {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Numeric(n) => write!(f, "{n}"),
            Self::AlphaNum(s) => f.write_str(s),
        }
    }
}

/// SemVer 2.0.0 version (build metadata is validated and ignored for ordering).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SemVer {
    pub major: u64,
    pub minor: u64,
    pub patch: u64,
    pub pre: Vec<PreIdent>,
}

impl SemVer {
    pub fn is_prerelease(&self) -> bool {
        !self.pre.is_empty()
    }
}

impl Ord for SemVer {
    fn cmp(&self, other: &Self) -> Ordering {
        match (self.major, self.minor, self.patch).cmp(&(other.major, other.minor, other.patch)) {
            Ordering::Equal => {}
            ord => return ord,
        }
        match (self.pre.is_empty(), other.pre.is_empty()) {
            (true, true) => Ordering::Equal,
            (true, false) => Ordering::Greater,
            (false, true) => Ordering::Less,
            (false, false) => {
                for (a, b) in self.pre.iter().zip(other.pre.iter()) {
                    match a.cmp(b) {
                        Ordering::Equal => {}
                        ord => return ord,
                    }
                }
                self.pre.len().cmp(&other.pre.len())
            }
        }
    }
}

impl PartialOrd for SemVer {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl fmt::Display for SemVer {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}.{}.{}", self.major, self.minor, self.patch)?;
        if !self.pre.is_empty() {
            f.write_str("-")?;
            for (i, ident) in self.pre.iter().enumerate() {
                if i > 0 {
                    f.write_str(".")?;
                }
                write!(f, "{ident}")?;
            }
        }
        Ok(())
    }
}

fn parse_numeric(part: &str) -> Option<u64> {
    if part.is_empty() || !part.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    if part.len() > 1 && part.starts_with('0') {
        return None;
    }
    part.parse().ok()
}

fn valid_ident_chars(part: &str) -> bool {
    !part.is_empty()
        && part
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

/// Parses a SemVer 2.0.0 version tag, with optional leading `v`.
pub fn parse_version(raw: &str) -> Option<SemVer> {
    let trimmed = raw.trim();
    let without_v = trimmed.strip_prefix('v').unwrap_or(trimmed);
    let (without_build, build) = match without_v.split_once('+') {
        Some((left, meta)) => (left, Some(meta)),
        None => (without_v, None),
    };
    if let Some(meta) = build
        && (meta.is_empty() || !meta.split('.').all(valid_ident_chars))
    {
        return None;
    }
    let (core, pre_raw) = match without_build.split_once('-') {
        Some((left, pre)) => (left, Some(pre)),
        None => (without_build, None),
    };
    let mut parts = core.split('.');
    let major = parse_numeric(parts.next()?)?;
    let minor = parse_numeric(parts.next()?)?;
    let patch = parse_numeric(parts.next()?)?;
    if parts.next().is_some() {
        return None;
    }
    let mut pre = Vec::new();
    if let Some(raw_pre) = pre_raw {
        if raw_pre.is_empty() {
            return None;
        }
        for ident in raw_pre.split('.') {
            if !valid_ident_chars(ident) {
                return None;
            }
            if ident.bytes().all(|b| b.is_ascii_digit()) {
                pre.push(PreIdent::Numeric(parse_numeric(ident)?));
            } else {
                pre.push(PreIdent::AlphaNum(ident.to_string()));
            }
        }
    }
    Some(SemVer {
        major,
        minor,
        patch,
        pre,
    })
}

pub fn is_prerelease(version: &str) -> bool {
    parse_version(version).is_some_and(|v| v.is_prerelease())
}

/// True when `candidate` is a valid upgrade from `current`.
/// Stable builds never jump to prereleases; prerelease builds accept newer
/// prereleases as well as stable releases.
pub fn is_newer_version(current: &str, candidate: &str) -> bool {
    let (Some(cur), Some(cand)) = (parse_version(current), parse_version(candidate)) else {
        return false;
    };
    if !cur.is_prerelease() && cand.is_prerelease() {
        return false;
    }
    cand > cur
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Availability {
    Available,
    Unavailable { reason: String },
}

impl Availability {
    pub fn is_available(&self) -> bool {
        matches!(self, Self::Available)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum UpdateCheckResult {
    #[serde(rename_all = "camelCase")]
    Available {
        version: String,
        url: String,
        notes: Option<String>,
        pub_date: Option<String>,
        installable: bool,
        manual_reason: Option<String>,
    },
    UpToDate,
    #[serde(rename_all = "camelCase")]
    Unavailable {
        reason: String,
        releases_url: String,
    },
}

/// Interprets `DESK_UPDATER_SIGNING_MISSING` (fail-closed, matching `build.rs`).
pub fn is_signing_missing_flag(raw: Option<&str>) -> bool {
    !matches!(raw.map(str::trim), Some("0") | Some("false"))
}

/// True unless this binary was explicitly built with `DESK_UPDATER_SIGNING_MISSING=0|false` (set by `build.rs`).
pub fn signing_secret_missing() -> bool {
    is_signing_missing_flag(option_env!("DESK_UPDATER_SIGNING_MISSING"))
}

/// Validates that `pubkey` is a real base64-encoded minisign public key, not empty or a placeholder.
pub fn is_valid_pubkey(pubkey: &str) -> bool {
    let trimmed = pubkey.trim();
    if trimmed.is_empty()
        || trimmed.contains(PUBKEY_PLACEHOLDER_PREFIX)
        || trimmed.contains("PLACEHOLDER")
    {
        return false;
    }
    let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(trimmed) else {
        return false;
    };
    std::str::from_utf8(&bytes).is_ok_and(|text| {
        let lines: Vec<&str> = text
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .collect();
        lines.len() >= 2 && lines[0].starts_with("untrusted comment:") && !lines[1].is_empty()
    })
}

/// Decides whether in-app signed update checks are usable, or why they are unavailable.
pub fn updater_availability(pubkey: &str, signing_secret_missing: bool) -> Availability {
    if signing_secret_missing {
        return Availability::Unavailable {
            reason: tr!(
                "To wydanie zostało zbudowane bez klucza podpisu aktualizacji (TAURI_SIGNING_PRIVATE_KEY). Automatyczne aktualizacje są niedostępne — pobierz nową wersję z wydań GitHub.",
                "This release was built without the updater signing secret (TAURI_SIGNING_PRIVATE_KEY). In-app updates are unavailable — download new versions from GitHub releases."
            )
            .to_string(),
        };
    }
    if !is_valid_pubkey(pubkey) {
        return Availability::Unavailable {
            reason: tr!(
                "Klucz publiczny podpisu aktualizacji (plugins.updater.pubkey w tauri.conf.json) nie jest skonfigurowany. Pobierz nową wersję z wydań GitHub.",
                "The updater public signing key (plugins.updater.pubkey in tauri.conf.json) is not configured yet. Download new versions from GitHub releases."
            )
            .to_string(),
        };
    }
    Availability::Available
}

pub fn release_tag_url(version: &str) -> String {
    let clean = version.trim().trim_start_matches('v');
    format!("{RELEASES_URL}/tag/v{clean}")
}

/// Whether this running instance supports in-place replacement; otherwise returns an honest reason.
pub fn install_support(
    os: &str,
    in_app_bundle: bool,
    is_appimage: bool,
    is_dev: bool,
) -> (bool, Option<String>) {
    if is_dev {
        return (
            false,
            Some(
                tr!(
                    "Wersja deweloperska (Desk Dev) nie aktualizuje się w miejscu. Pobierz wydanie z GitHub Releases.",
                    "Development builds (Desk Dev) do not update in place. Download a release from GitHub Releases."
                )
                .to_string(),
            ),
        );
    }
    match os {
        "macos" => {
            if in_app_bundle {
                (true, None)
            } else {
                (
                    false,
                    Some(
                        tr!(
                            "Desk nie działa z pakietu .app — pobierz nową wersję ze strony wydań GitHub.",
                            "Desk is not running from an .app bundle — download the new version from GitHub releases."
                        )
                        .to_string(),
                    ),
                )
            }
        }
        "windows" => (true, None),
        "linux" => {
            if is_appimage {
                (true, None)
            } else {
                (
                    false,
                    Some(
                        tr!(
                            "Instalacja .deb/pakiet systemowy nie wspiera aktualizacji w miejscu — pobierz nową wersję ze strony wydań GitHub.",
                            "This Linux install (.deb/system package) does not support in-place updates — download the new version from GitHub releases."
                        )
                        .to_string(),
                    ),
                )
            }
        }
        _ => (
            false,
            Some(
                tr!(
                    "Aktualizacja w miejscu nie jest wspierana na tym systemie — pobierz nową wersję ze strony wydań GitHub.",
                    "In-place updates are not supported on this platform — download the new version from GitHub releases."
                )
                .to_string(),
            ),
        ),
    }
}

/// The running AppImage file (Linux).
fn appimage() -> Option<PathBuf> {
    std::env::var_os("APPIMAGE")
        .map(PathBuf::from)
        .filter(|p| p.is_file())
}

fn in_app_bundle() -> bool {
    if !cfg!(target_os = "macos") {
        return false;
    }
    std::env::current_exe()
        .ok()
        .is_some_and(|exe| exe.ancestors().any(|p| p.extension().is_some_and(|e| e == "app")))
}

/// True only for clean HTTPS URLs under `https://github.com/knehrybecki/desk2/`.
pub fn is_allowed_endpoint_url(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.bytes().any(|b| b.is_ascii_control()) {
        return false;
    }
    let Ok(url) = Url::parse(trimmed) else {
        return false;
    };
    let expected_prefix = format!("/{REPO}/");
    url.scheme() == "https"
        && url.host_str() == Some("github.com")
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.path().starts_with(&expected_prefix)
        && !url.path().contains("..")
        && !url.path().contains('\\')
        && !url.path().contains("%2e")
        && !url.path().contains("%2E")
        && !url.path().contains("%2f")
        && !url.path().contains("%2F")
        && !url.path().contains("%5c")
        && !url.path().contains("%5C")
        && url.query().is_none()
        && url.fragment().is_none()
}

pub fn parse_pinned_endpoint(raw: &str) -> Result<Url, String> {
    let trimmed = raw.trim();
    if !is_allowed_endpoint_url(trimmed) {
        return Err(tr!(
            format!(
                "Odrzucono niedozwolony adres endpointu aktualizacji (dozwolony wyłącznie {PINNED_ENDPOINT_PREFIX}): {trimmed}"
            ),
            format!(
                "Refused disallowed updater endpoint (must start with {PINNED_ENDPOINT_PREFIX}): {trimmed}"
            )
        ));
    }
    Url::parse(trimmed).map_err(|e| e.to_string())
}

/// Validates every configured updater endpoint against the pinned GitHub repository prefix.
pub fn pin_configured_endpoints(raw: &[String]) -> Result<Vec<Url>, String> {
    if raw.is_empty() {
        return Ok(vec![parse_pinned_endpoint(LATEST_JSON_ENDPOINT)?]);
    }
    let mut pinned = Vec::with_capacity(raw.len());
    for entry in raw {
        pinned.push(parse_pinned_endpoint(entry)?);
    }
    Ok(pinned)
}

fn is_allowed_manifest_url(raw: &str) -> bool {
    if !is_allowed_endpoint_url(raw) {
        return false;
    }
    let Ok(url) = Url::parse(raw.trim()) else {
        return false;
    };
    let expected_prefix = format!("/{REPO}/releases/download/");
    url.path().starts_with(&expected_prefix) && url.path().ends_with("/latest.json")
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ManifestLookup {
    Found(String),
    NoNewer { saw_manifest: bool },
}

fn select_prerelease_manifest_from_items(
    items: &[serde_json::Value],
    current: &str,
) -> ManifestLookup {
    let mut saw_manifest = false;
    let mut best: Option<(SemVer, String)> = None;
    for item in items {
        if item.get("draft").and_then(|v| v.as_bool()).unwrap_or(false) {
            continue;
        }
        let Some(tag) = item.get("tag_name").and_then(|v| v.as_str()) else {
            continue;
        };
        let Some(version) = parse_version(tag) else {
            continue;
        };
        let Some(manifest_url) = item
            .get("assets")
            .and_then(|v| v.as_array())
            .and_then(|assets| {
                assets.iter().find_map(|a| {
                    if a.get("name").and_then(|v| v.as_str()) != Some("latest.json") {
                        return None;
                    }
                    let url = a.get("browser_download_url").and_then(|v| v.as_str())?;
                    is_allowed_manifest_url(url).then(|| url.to_string())
                })
            })
        else {
            continue;
        };
        saw_manifest = true;
        if !is_newer_version(current, tag) {
            continue;
        }
        if best.as_ref().is_none_or(|(b, _)| version > *b) {
            best = Some((version, manifest_url));
        }
    }
    match best {
        Some((_, url)) => ManifestLookup::Found(url),
        None => ManifestLookup::NoNewer { saw_manifest },
    }
}

/// Selects the highest SemVer non-draft release containing a verified GitHub `latest.json` asset.
pub fn select_prerelease_manifest(releases_json: &str, current: &str) -> ManifestLookup {
    let Ok(serde_json::Value::Array(items)) = serde_json::from_str(releases_json) else {
        return ManifestLookup::NoNewer {
            saw_manifest: false,
        };
    };
    select_prerelease_manifest_from_items(&items, current)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EndpointPlan {
    Check(Vec<Url>),
    UpToDate,
}

/// Resolves updater endpoints for `current` without ever falling back from
/// prerelease discovery to `/releases/latest`, and pins every URL to the
/// official GitHub repository.
pub fn plan_endpoints(
    current: &str,
    configured: &[String],
    releases_result: Option<Result<String, String>>,
) -> Result<EndpointPlan, String> {
    if is_prerelease(current) {
        let json = match releases_result {
            Some(Ok(body)) => body,
            Some(Err(err)) => {
                return Err(tr!(
                    format!(
                        "Nie można sprawdzić aktualizacji prerelease w GitHub Releases API: {}",
                        err.trim()
                    ),
                    format!(
                        "Cannot check for prerelease updates via GitHub Releases API: {}",
                        err.trim()
                    )
                ));
            }
            None => {
                return Err(tr!(
                    "Nie można sprawdzić aktualizacji prerelease (brak odpowiedzi GitHub Releases API).",
                    "Cannot check for prerelease updates (no response from GitHub Releases API)."
                )
                .to_string());
            }
        };
        let items: Vec<serde_json::Value> = serde_json::from_str(&json).map_err(|err| {
            tr!(
                format!(
                    "Nie można sprawdzić aktualizacji prerelease (niepoprawna odpowiedź GitHub API: {err})."
                ),
                format!(
                    "Cannot check for prerelease updates (invalid GitHub API response: {err})."
                )
            )
        })?;
        return match select_prerelease_manifest_from_items(&items, current) {
            ManifestLookup::Found(url) => {
                let pinned = parse_pinned_endpoint(&url)?;
                Ok(EndpointPlan::Check(vec![pinned]))
            }
            ManifestLookup::NoNewer { saw_manifest: true } => Ok(EndpointPlan::UpToDate),
            ManifestLookup::NoNewer {
                saw_manifest: false,
            } => Err(tr!(
                "Nie znaleziono podpisanego manifestu latest.json w wydaniach GitHub — nie można sprawdzić aktualizacji.",
                "No signed latest.json manifest was found in GitHub releases — cannot check for updates."
            )
            .to_string()),
        };
    }
    let urls = pin_configured_endpoints(configured)?;
    Ok(EndpointPlan::Check(urls))
}

pub fn format_updater_error(err: &str) -> String {
    let lower = err.to_ascii_lowercase();
    if lower.contains("404") || lower.contains("not found") {
        return tr!(
            "Nie znaleziono pliku latest.json w wydaniach GitHub (wydanie mogło nie być podpisane).",
            "latest.json was not found in the GitHub releases (the release may be unsigned)."
        )
        .to_string();
    }
    if lower.contains("signature") || lower.contains("decode") {
        return tr!(
            format!("Błąd weryfikacji podpisu aktualizacji: {}", err.trim()),
            format!("Update signature verification failed: {}", err.trim())
        );
    }
    err.trim().to_string()
}

pub fn configured_pubkey(app: &AppHandle) -> String {
    serde_json::to_value(&app.config().plugins)
        .ok()
        .and_then(|v| {
            v.get("updater")?
                .get("pubkey")?
                .as_str()
                .map(str::to_string)
        })
        .unwrap_or_default()
}

pub fn configured_endpoints(app: &AppHandle) -> Vec<String> {
    let list = serde_json::to_value(&app.config().plugins)
        .ok()
        .and_then(|v| {
            v.get("updater")?
                .get("endpoints")?
                .as_array()
                .map(|arr| {
                    arr.iter()
                        .filter_map(|e| e.as_str().map(str::to_string))
                        .collect::<Vec<_>>()
                })
        })
        .unwrap_or_default();
    if list.is_empty() {
        vec![LATEST_JSON_ENDPOINT.to_string()]
    } else {
        list
    }
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn fetch_releases_json() -> Result<String, String> {
    let url = format!("https://api.github.com/repos/{REPO}/releases?per_page=20");
    let ua = format!("desk2-updater/{}", env!("CARGO_PKG_VERSION"));
    let resp = ureq::get(&url)
        .set("Accept", "application/vnd.github+json")
        .set("User-Agent", &ua)
        .timeout(std::time::Duration::from_secs(10))
        .call()
        .map_err(|e| e.to_string())?;
    resp.into_string().map_err(|e| e.to_string())
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
async fn resolve_endpoints(app: &AppHandle) -> Result<EndpointPlan, String> {
    let current = env!("CARGO_PKG_VERSION");
    let configured = configured_endpoints(app);
    let releases_result = if is_prerelease(current) {
        let fetched = tauri::async_runtime::spawn_blocking(fetch_releases_json)
            .await
            .map_err(|e| e.to_string())
            .and_then(|res| res);
        Some(fetched)
    } else {
        None
    };
    plan_endpoints(current, &configured, releases_result)
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub async fn check(app: &AppHandle) -> UpdateCheckResult {
    use tauri_plugin_updater::UpdaterExt;

    let pubkey = configured_pubkey(app);
    if let Availability::Unavailable { reason } =
        updater_availability(&pubkey, signing_secret_missing())
    {
        return UpdateCheckResult::Unavailable {
            reason,
            releases_url: RELEASES_URL.to_string(),
        };
    }
    let urls = match resolve_endpoints(app).await {
        Ok(EndpointPlan::Check(urls)) => urls,
        Ok(EndpointPlan::UpToDate) => return UpdateCheckResult::UpToDate,
        Err(reason) => {
            return UpdateCheckResult::Unavailable {
                reason,
                releases_url: RELEASES_URL.to_string(),
            };
        }
    };
    let updater = match app
        .updater_builder()
        .endpoints(urls)
        .and_then(|b| {
            b.version_comparator(|current, remote| {
                is_newer_version(&current.to_string(), &remote.version.to_string())
            })
            .build()
        }) {
        Ok(u) => u,
        Err(e) => {
            return UpdateCheckResult::Unavailable {
                reason: format_updater_error(&e.to_string()),
                releases_url: RELEASES_URL.to_string(),
            };
        }
    };
    match updater.check().await {
        Ok(Some(update)) => {
            let version = update.version.trim().trim_start_matches('v').to_string();
            let notes = update
                .body
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            let pub_date = update
                .raw_json
                .get("pub_date")
                .and_then(|v| v.as_str())
                .map(str::to_string);
            let (installable, manual_reason) = install_support(
                std::env::consts::OS,
                in_app_bundle(),
                appimage().is_some(),
                crate::env::is_dev(),
            );
            UpdateCheckResult::Available {
                url: release_tag_url(&version),
                version,
                notes,
                pub_date,
                installable,
                manual_reason,
            }
        }
        Ok(None) => UpdateCheckResult::UpToDate,
        Err(e) => UpdateCheckResult::Unavailable {
            reason: format_updater_error(&e.to_string()),
            releases_url: RELEASES_URL.to_string(),
        },
    }
}

#[cfg(any(target_os = "android", target_os = "ios"))]
pub async fn check(_app: &AppHandle) -> UpdateCheckResult {
    UpdateCheckResult::Unavailable {
        reason: tr!(
            "Aktualizacje desktopowe nie są dostępne na tej platformie.",
            "Desktop updates are not available on this platform."
        )
        .to_string(),
        releases_url: RELEASES_URL.to_string(),
    }
}

pub const PROGRESS_EVENT: &str = "update://progress";

/// The state of the download, for the progress bar.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct UpdateProgress {
    pub downloaded: u64,
    pub total: Option<u64>,
    pub finished: bool,
}

/// Adds up the chunks and lets through one report per percent (per 1 MB when the
/// size is unknown), so a fast download does not flood the window with events.
#[derive(Debug, Default)]
struct ProgressMeter {
    downloaded: u64,
    total: Option<u64>,
    last_step: Option<u64>,
}

impl ProgressMeter {
    fn chunk(&mut self, len: usize, total: Option<u64>) -> Option<UpdateProgress> {
        self.downloaded += len as u64;
        self.total = total.filter(|t| *t > 0);
        let step = match self.total {
            Some(total) => self.downloaded.saturating_mul(100) / total,
            None => self.downloaded / 1_000_000,
        };
        if self.last_step == Some(step) {
            return None;
        }
        self.last_step = Some(step);
        Some(self.report(false))
    }

    fn report(&self, finished: bool) -> UpdateProgress {
        UpdateProgress { downloaded: self.downloaded, total: self.total, finished }
    }
}

/// Downloads, verifies, installs `version`, and restarts Desk.
/// Must only be called after explicit user confirmation.
#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub async fn install(app: &AppHandle, version: &str) -> Result<(), String> {
    use tauri_plugin_updater::UpdaterExt;

    let Some(requested) = parse_version(version) else {
        return Err(tr!(
            format!("zła wersja {version}"),
            format!("bad version {version}")
        ));
    };
    let pubkey = configured_pubkey(app);
    if let Availability::Unavailable { reason } =
        updater_availability(&pubkey, signing_secret_missing())
    {
        return Err(reason);
    }
    let (installable, manual_reason) = install_support(
        std::env::consts::OS,
        in_app_bundle(),
        appimage().is_some(),
        crate::env::is_dev(),
    );
    if !installable {
        return Err(manual_reason.unwrap_or_else(|| {
            tr!(
                "Ta instalacja nie wspiera aktualizacji w miejscu.",
                "This install does not support in-place updates."
            )
            .to_string()
        }));
    }
    let urls = match resolve_endpoints(app).await? {
        EndpointPlan::Check(urls) => urls,
        EndpointPlan::UpToDate => {
            return Err(tr!(
                "Nie znaleziono nowszej wersji do zainstalowania.",
                "No newer version is available to install."
            )
            .to_string());
        }
    };
    let updater = app
        .updater_builder()
        .endpoints(urls)
        .and_then(|b| {
            b.version_comparator(|current, remote| {
                is_newer_version(&current.to_string(), &remote.version.to_string())
            })
            .build()
        })
        .map_err(|e| format_updater_error(&e.to_string()))?;
    let update = updater
        .check()
        .await
        .map_err(|e| format_updater_error(&e.to_string()))?
        .ok_or_else(|| {
            tr!(
                "Nie znaleziono nowszej wersji do zainstalowania.",
                "No newer version is available to install."
            )
            .to_string()
        })?;
    let found = parse_version(&update.version).ok_or_else(|| {
        tr!(
            format!("niepoprawna wersja w manifeście: {}", update.version),
            format!("invalid version in manifest: {}", update.version)
        )
    })?;
    if found != requested {
        return Err(tr!(
            format!("najnowsza wersja to {found}, nie {requested}"),
            format!("the latest version is {found}, not {requested}")
        ));
    }
    let meter = std::sync::Mutex::new(ProgressMeter::default());
    update
        .download_and_install(
            |len, total| {
                if let Some(progress) = meter.lock().unwrap_or_else(|e| e.into_inner()).chunk(len, total) {
                    let _ = app.emit(PROGRESS_EVENT, progress);
                }
            },
            || {
                crate::routing_runtime::downloaded(Some(version.to_string()));
                let _ = app.emit(PROGRESS_EVENT, meter.lock().unwrap_or_else(|e| e.into_inner()).report(true));
            },
        )
        .await
        .map_err(|e| format_updater_error(&e.to_string()))?;
    let (handle, version) = (app.clone(), version.to_string());
    std::thread::spawn(move || restart(&handle, version.trim_start_matches('v')));
    Ok(())
}

/// The new version is in place. The agents of the chats end with Desk, and it goes on with those that work now.
pub(crate) fn restart(app: &AppHandle, version: &str) {
    crate::after_update::prepare(app, version);
    crate::artifacts::host::goodbye(app);
    std::thread::sleep(std::time::Duration::from_millis(200));
    app.restart();
}

#[cfg(any(target_os = "android", target_os = "ios"))]
pub async fn install(_app: &AppHandle, _version: &str) -> Result<(), String> {
    Err(tr!(
        "Aktualizacje desktopowe nie są dostępne na tej platformie.",
        "Desktop updates are not available on this platform."
    )
    .to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fake_minisign_pubkey() -> String {
        let raw = "untrusted comment: minisign public key DEADBEEFCAFEBABE\nRWRlYWRiZWVmY2FmZWJhYmU0MjQyNDI0MjQyNDI0MjQyNDI0MjQyNDI0MjQyNDI0Mg==\n";
        base64::engine::general_purpose::STANDARD.encode(raw.as_bytes())
    }

    #[test]
    fn reports_the_download_once_per_percent() {
        let mut meter = ProgressMeter::default();
        let sent: Vec<_> = (0..1000).filter_map(|_| meter.chunk(1_000, Some(1_000_000))).collect();
        assert_eq!(sent.len(), 101);
        assert_eq!(sent[100], UpdateProgress { downloaded: 1_000_000, total: Some(1_000_000), finished: false });
        assert!(meter.report(true).finished);
    }

    #[test]
    fn reports_the_download_without_a_known_size() {
        let mut meter = ProgressMeter::default();
        assert_eq!(meter.chunk(10, Some(0)).unwrap().total, None);
        assert!(meter.chunk(10, None).is_none());
        assert_eq!(meter.chunk(1_000_000, None).unwrap().downloaded, 1_000_020);
    }

    #[test]
    fn parses_semver_and_rejects_invalid() {
        assert_eq!(
            parse_version("v2.0.0-alpha.1"),
            Some(SemVer {
                major: 2,
                minor: 0,
                patch: 0,
                pre: vec![PreIdent::AlphaNum("alpha".into()), PreIdent::Numeric(1)],
            })
        );
        assert_eq!(parse_version("2.0.0-alpha.1+build.42").unwrap().to_string(), "2.0.0-alpha.1");
        assert_eq!(parse_version("1.10.0").unwrap().to_string(), "1.10.0");
        assert!(parse_version("v0.1.2-beta").is_some());
        for bad in [
            "",
            "abc",
            "v0.1",
            "v0.1.2.3",
            "01.2.3",
            "2.0.0-",
            "2.0.0-alpha..1",
            "2.0.0-alpha.01",
            "2.0.0+",
            "2.0.0-alpha!",
        ] {
            assert_eq!(parse_version(bad), None, "expected None for {bad:?}");
        }
    }

    #[test]
    fn orders_prereleases_according_to_semver() {
        let ordered = [
            "2.0.0-alpha",
            "2.0.0-alpha.1",
            "2.0.0-alpha.2",
            "2.0.0-alpha.10",
            "2.0.0-alpha.beta",
            "2.0.0-beta",
            "2.0.0-beta.2",
            "2.0.0-beta.11",
            "2.0.0-rc.1",
            "2.0.0",
            "2.0.1-alpha.1",
            "2.0.1",
        ];
        for pair in ordered.windows(2) {
            let a = parse_version(pair[0]).unwrap();
            let b = parse_version(pair[1]).unwrap();
            assert!(a < b, "expected {} < {}", pair[0], pair[1]);
        }
        assert_eq!(
            parse_version("2.0.0-alpha.1+a"),
            parse_version("2.0.0-alpha.1+b")
        );
        assert!(is_newer_version("2.0.0-alpha.1", "2.0.0-alpha.2"));
        assert!(is_newer_version("2.0.0-alpha.2", "2.0.0-alpha.10"));
        assert!(is_newer_version("2.0.0-alpha.1", "2.0.0-beta.1"));
        assert!(is_newer_version("2.0.0-alpha.1", "2.0.0"));
        assert!(!is_newer_version("2.0.0-alpha.2", "2.0.0-alpha.1"));
        assert!(!is_newer_version("2.0.0-alpha.1", "2.0.0-alpha.1"));
        assert!(!is_newer_version("2.0.0-alpha.1+a", "2.0.0-alpha.1+b"));
        assert!(!is_newer_version("2.0.0", "2.0.1-alpha.1"));
        assert!(is_newer_version("2.0.0", "2.0.1"));
    }

    #[test]
    fn reports_unavailable_when_secret_or_pubkey_missing() {
        let valid_key = fake_minisign_pubkey();
        let no_secret = updater_availability(&valid_key, true);
        match no_secret {
            Availability::Unavailable { reason } => {
                assert!(reason.contains("TAURI_SIGNING_PRIVATE_KEY"), "{reason}");
            }
            Availability::Available => panic!("expected unavailable when secret is missing"),
        }
        for bad_key in [
            "",
            "   ",
            PUBKEY_PLACEHOLDER_PREFIX,
            "PLACEHOLDER_KEY",
            "not-base64!!!",
        ] {
            assert!(
                !updater_availability(bad_key, false).is_available(),
                "expected unavailable for {bad_key:?}"
            );
        }
        assert_eq!(
            updater_availability(&valid_key, false),
            Availability::Available
        );
    }

    #[test]
    fn selects_highest_prerelease_manifest_and_ignores_drafts_or_foreign_urls() {
        let releases = serde_json::json!([
            {
                "tag_name": "v2.0.0-alpha.99",
                "draft": true,
                "prerelease": true,
                "assets": [{
                    "name": "latest.json",
                    "browser_download_url": "https://github.com/knehrybecki/desk2/releases/download/v2.0.0-alpha.99/latest.json"
                }]
            },
            {
                "tag_name": "v2.0.0-alpha.50",
                "draft": false,
                "prerelease": true,
                "assets": [{
                    "name": "latest.json",
                    "browser_download_url": "https://evil.example/knehrybecki/desk2/releases/download/v2.0.0-alpha.50/latest.json"
                }]
            },
            {
                "tag_name": "v2.0.0-alpha.2",
                "draft": false,
                "prerelease": true,
                "assets": [{
                    "name": "latest.json",
                    "browser_download_url": "https://github.com/knehrybecki/desk2/releases/download/v2.0.0-alpha.2/latest.json"
                }]
            },
            {
                "tag_name": "v2.0.0-alpha.10",
                "draft": false,
                "prerelease": true,
                "assets": [{
                    "name": "latest.json",
                    "browser_download_url": "https://github.com/knehrybecki/desk2/releases/download/v2.0.0-alpha.10/latest.json"
                }]
            }
        ])
        .to_string();
        assert_eq!(
            select_prerelease_manifest(&releases, "2.0.0-alpha.1"),
            ManifestLookup::Found(
                "https://github.com/knehrybecki/desk2/releases/download/v2.0.0-alpha.10/latest.json"
                    .into()
            )
        );
        assert_eq!(
            select_prerelease_manifest(&releases, "2.0.0-alpha.10"),
            ManifestLookup::NoNewer { saw_manifest: true }
        );
        assert_eq!(
            select_prerelease_manifest(&releases, "2.0.0"),
            ManifestLookup::NoNewer { saw_manifest: true }
        );
        assert_eq!(
            select_prerelease_manifest("[]", "2.0.0-alpha.1"),
            ManifestLookup::NoNewer {
                saw_manifest: false
            }
        );
    }

    #[test]
    fn install_support_matches_platform_and_dev_mode() {
        let (ok, reason) = install_support(std::env::consts::OS, true, true, true);
        assert!(!ok);
        assert!(reason.unwrap().contains("Desk Dev"));

        let (ok_deb, reason_deb) = install_support("linux", false, false, false);
        assert!(!ok_deb);
        assert!(reason_deb.unwrap().contains(".deb"));
        assert_eq!(install_support("linux", false, true, false), (true, None));

        assert_eq!(install_support("macos", true, false, false), (true, None));
        assert!(!install_support("macos", false, false, false).0);

        assert_eq!(install_support("windows", false, false, false), (true, None));
    }

    #[test]
    fn serializes_update_check_result_as_camel_case_tagged_json() {
        let avail = serde_json::to_value(UpdateCheckResult::Available {
            version: "2.0.0-alpha.2".into(),
            url: release_tag_url("2.0.0-alpha.2"),
            notes: Some("Real notes".into()),
            pub_date: Some("2026-12-20T10:00:00Z".into()),
            installable: false,
            manual_reason: Some("deb".into()),
        })
        .unwrap();
        assert_eq!(avail["status"], "available");
        assert_eq!(avail["pubDate"], "2026-12-20T10:00:00Z");
        assert_eq!(avail["manualReason"], "deb");

        let current = serde_json::to_value(UpdateCheckResult::UpToDate).unwrap();
        assert_eq!(current, serde_json::json!({ "status": "upToDate" }));

        let unavail = serde_json::to_value(UpdateCheckResult::Unavailable {
            reason: "no secret".into(),
            releases_url: RELEASES_URL.into(),
        })
        .unwrap();
        assert_eq!(unavail["status"], "unavailable");
        assert_eq!(unavail["reason"], "no secret");
        assert_eq!(unavail["releasesUrl"], RELEASES_URL);
    }

    #[test]
    fn cargo_version_and_tauri_conf_match() {
        let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let raw = std::fs::read_to_string(manifest_dir.join("tauri.conf.json")).unwrap();
        let conf: serde_json::Value = serde_json::from_str(&raw).unwrap();
        let cargo_ver = env!("CARGO_PKG_VERSION");
        assert!(parse_version(cargo_ver).is_some());
        assert_eq!(conf["version"].as_str(), Some(cargo_ver));

        let endpoints = conf["plugins"]["updater"]["endpoints"]
            .as_array()
            .unwrap();
        assert!(
            endpoints
                .iter()
                .any(|e| e.as_str() == Some(LATEST_JSON_ENDPOINT))
        );
        let targets: Vec<&str> = conf["bundle"]["targets"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|v| v.as_str())
            .collect();
        for want in ["app", "dmg", "deb", "appimage", "nsis", "msi"] {
            assert!(targets.contains(&want), "missing target {want}");
        }
    }

    #[test]
    fn prerelease_discovery_never_falls_back_to_latest_and_reports_error() {
        let configured = vec![LATEST_JSON_ENDPOINT.to_string()];

        let api_err = plan_endpoints(
            "2.0.0-alpha.1",
            &configured,
            Some(Err("rate limit 403".into())),
        );
        let msg = api_err.expect_err("API failure must not fall back to /releases/latest");
        assert!(msg.contains("rate limit 403"), "{msg}");

        assert!(plan_endpoints("2.0.0-alpha.1", &configured, None).is_err());

        let bad_json = plan_endpoints(
            "2.0.0-alpha.1",
            &configured,
            Some(Ok(r#"{"message":"API rate limit exceeded"}"#.into())),
        );
        assert!(bad_json.is_err());

        let empty = plan_endpoints("2.0.0-alpha.1", &configured, Some(Ok("[]".into())));
        assert!(empty.is_err());

        let newer_manifest = serde_json::json!([{
            "tag_name": "v2.0.0-alpha.2",
            "draft": false,
            "prerelease": true,
            "assets": [{
                "name": "latest.json",
                "browser_download_url": "https://github.com/knehrybecki/desk2/releases/download/v2.0.0-alpha.2/latest.json"
            }]
        }])
        .to_string();
        let foreign_cfg = vec!["https://evil.example/latest.json".to_string()];
        assert_eq!(
            plan_endpoints("2.0.0-alpha.1", &foreign_cfg, Some(Ok(newer_manifest.clone()))),
            Ok(EndpointPlan::Check(vec![
                Url::parse(
                    "https://github.com/knehrybecki/desk2/releases/download/v2.0.0-alpha.2/latest.json"
                )
                .unwrap()
            ]))
        );
        assert_eq!(
            plan_endpoints("2.0.0-alpha.2", &configured, Some(Ok(newer_manifest))),
            Ok(EndpointPlan::UpToDate)
        );

        let cargo_toml = std::fs::read_to_string(
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("Cargo.toml"),
        )
        .unwrap();
        assert!(
            !cargo_toml.contains("dep:ureq"),
            "ureq must not be gated behind the voice feature"
        );
        let ureq_line = cargo_toml
            .lines()
            .find(|l| l.trim_start().starts_with("ureq ="))
            .expect("missing ureq dependency");
        assert!(
            !ureq_line.contains("optional"),
            "ureq must be unconditional: {ureq_line}"
        );
    }

    #[test]
    fn signing_flag_defaults_to_missing_unless_explicitly_signed() {
        assert!(is_signing_missing_flag(None));
        assert!(is_signing_missing_flag(Some("")));
        assert!(is_signing_missing_flag(Some("1")));
        assert!(is_signing_missing_flag(Some("true")));
        assert!(is_signing_missing_flag(Some("yes")));
        assert!(!is_signing_missing_flag(Some("0")));
        assert!(!is_signing_missing_flag(Some("false")));
        assert!(!is_signing_missing_flag(Some(" 0 ")));

        let build_rs = std::fs::read_to_string(
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("build.rs"),
        )
        .unwrap();
        assert!(build_rs.contains(r#"Some("0") | Some("false") => "0""#));
        assert!(build_rs.contains(r#"_ => "1""#));
        assert!(!build_rs.contains(r#"_ => "0""#));
    }

    #[test]
    fn updater_endpoint_is_pinned_to_official_github_repo() {
        for ok in [
            LATEST_JSON_ENDPOINT,
            "https://github.com/knehrybecki/desk2/releases/download/v2.0.0/latest.json",
        ] {
            assert!(is_allowed_endpoint_url(ok), "expected allowed: {ok}");
            assert!(parse_pinned_endpoint(ok).is_ok());
        }
        for bad in [
            "",
            "http://github.com/knehrybecki/desk2/releases/latest/download/latest.json",
            "https://evil.example/knehrybecki/desk2/releases/latest/download/latest.json",
            "https://github.com.evil.example/knehrybecki/desk2/releases/latest/download/latest.json",
            "https://github.com/other/desk2/releases/latest/download/latest.json",
            "https://github.com/knehrybecki/desk2-fork/releases/latest/download/latest.json",
            "https://github.com:8443/knehrybecki/desk2/releases/latest/download/latest.json",
            "https://user:pass@github.com/knehrybecki/desk2/releases/latest/download/latest.json",
            "https://github.com/knehrybecki/desk2/releases/latest/download/latest.json?x=1",
            "https://github.com/knehrybecki/desk2/releases/latest/download/latest.json#frag",
            "https://github.com/knehrybecki/desk2/../other/desk2/releases/latest/download/latest.json",
        ] {
            assert!(!is_allowed_endpoint_url(bad), "expected rejected: {bad}");
            assert!(parse_pinned_endpoint(bad).is_err());
        }

        assert_eq!(
            pin_configured_endpoints(&[]),
            Ok(vec![Url::parse(LATEST_JSON_ENDPOINT).unwrap()])
        );
        let mixed = vec![
            LATEST_JSON_ENDPOINT.to_string(),
            "https://evil.example/latest.json".to_string(),
        ];
        assert!(pin_configured_endpoints(&mixed).is_err());
        assert!(plan_endpoints("2.0.0", &mixed, None).is_err());
    }
}
