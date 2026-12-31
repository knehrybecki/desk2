//! Protocol types matching `packages/protocol/src/front.ts` 1:1 plus engine map/config structures.

use crate::snapshot::sha256_hex;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FrontSize {
    Phone,
    Tablet,
    /// The smallest window of a desktop app that cannot be made as narrow as a phone.
    Window,
    Desktop,
}

impl FrontSize {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Phone => "phone",
            Self::Tablet => "tablet",
            Self::Window => "window",
            Self::Desktop => "desktop",
        }
    }

    pub fn viewport(self) -> (u32, u32, bool) {
        match self {
            Self::Phone => (390, 844, true),
            Self::Tablet => (820, 1180, true),
            Self::Window => (800, 600, false),
            Self::Desktop => (1280, 820, false),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum FrontDataMode {
    #[default]
    Normal,
    Empty,
    Error,
    Long,
}

impl FrontDataMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Normal => "normal",
            Self::Empty => "empty",
            Self::Error => "error",
            Self::Long => "long",
        }
    }

    pub fn all() -> Vec<Self> {
        vec![Self::Normal, Self::Empty, Self::Error, Self::Long]
    }
}

/// A sentence for a person in both languages of Desk.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct FrontText {
    pub pl: String,
    pub en: String,
}

/// What Desk recognised in a folder before it started anything.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontProject {
    pub root: String,
    pub dir: String,
    pub label: String,
    pub start: String,
    pub screens: usize,
    pub sizes: Vec<FrontSize>,
    pub themes: Vec<String>,
    pub languages: Vec<String>,
    pub data_modes: Vec<FrontDataMode>,
    pub allowed: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FrontStepAct {
    Open,
    Click,
    Type,
    Key,
}

impl FrontStepAct {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Open => "open",
            Self::Click => "click",
            Self::Type => "type",
            Self::Key => "key",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontStep {
    pub act: FrontStepAct,
    pub target: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<String>,
}

/// Compute a stable, deterministic state ID from the route and step sequence so
/// re-mapping a project (even if screens are added or reordered) preserves every state's ID.
pub fn stable_state_id(steps: &[FrontStep]) -> String {
    let mut key = String::new();
    for s in steps {
        key.push_str(s.act.as_str());
        key.push(':');
        key.push_str(s.target.trim());
        if let Some(ref v) = s.value {
            key.push('=');
            key.push_str(v);
        }
        key.push('\n');
    }
    let hex = sha256_hex(key.as_bytes());
    format!("st_{}", &hex[..12])
}

/// The same state keeps its id in later runs, also when the project is mapped again.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontState {
    pub id: String,
    pub screen: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent: Option<String>,
    pub steps: Vec<FrontStep>,
    pub files: Vec<String>,
}

/// A picture of a view. A new picture has a new name, so what was loaded under a name never goes stale.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontShot {
    pub name: String,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FrontViewStatus {
    Waiting,
    Checking,
    Ok,
    Problem,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontView {
    pub id: String,
    pub state: String,
    pub size: FrontSize,
    pub theme: String,
    pub language: String,
    pub data: FrontDataMode,
    pub status: FrontViewStatus,
    pub changed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shot: Option<FrontShot>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub before: Option<FrontShot>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FrontPhase {
    Starting,
    Mapping,
    Checking,
    Done,
    Stopped,
    Failed,
}

/// Why a run did not start or ended early. The app has the words for each.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FrontReason {
    Packages,
    Command,
    Code,
    Timeout,
    Browser,
    Lost,
    Limit,
    Person,
    /// The agent of the session got the next message.
    Turn,
    /// Desk or the session was closed.
    Closed,
}

impl FrontReason {
    /// The run was called off, and nothing went wrong in it.
    pub fn called_off(self) -> bool {
        matches!(self, Self::Person | Self::Turn | Self::Closed)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SkipWhy {
    Login,
    Server,
    Time,
    Unreachable,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontSkipped {
    pub what: String,
    pub why: SkipWhy,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FrontRunScope {
    Map,
    All,
    Changed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontRun {
    pub id: String,
    pub scope: FrontRunScope,
    pub changed_files: Vec<String>,
    pub phase: FrontPhase,
    pub started_at: u64,
    pub ms: u64,
    pub states: usize,
    pub views: usize,
    pub checked: usize,
    pub changed: usize,
    pub problems: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<FrontReason>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub log: Option<String>,
    pub skipped: Vec<FrontSkipped>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum FrontKind {
    PageWide,
    TextCut,
    TextSpill,
    TextEllipsis,
    Overlap,
    OffScreen,
    Contrast,
    TouchTarget,
    BrokenImage,
    Blank,
    Loading,
    Leak,
    NoName,
    OddOne,
    JsError,
    RequestFailed,
    DeadClick,
}

impl FrontKind {
    pub fn from_str_opt(s: &str) -> Option<Self> {
        match s {
            "page-wide" => Some(Self::PageWide),
            "text-cut" => Some(Self::TextCut),
            "text-spill" => Some(Self::TextSpill),
            "text-ellipsis" => Some(Self::TextEllipsis),
            "overlap" => Some(Self::Overlap),
            "off-screen" => Some(Self::OffScreen),
            "contrast" => Some(Self::Contrast),
            "touch-target" => Some(Self::TouchTarget),
            "broken-image" => Some(Self::BrokenImage),
            "blank" => Some(Self::Blank),
            "loading" => Some(Self::Loading),
            "leak" => Some(Self::Leak),
            "no-name" => Some(Self::NoName),
            "odd-one" | "squashed" => Some(Self::OddOne),
            "js-error" => Some(Self::JsError),
            "request-failed" => Some(Self::RequestFailed),
            "dead-click" => Some(Self::DeadClick),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::PageWide => "page-wide",
            Self::TextCut => "text-cut",
            Self::TextSpill => "text-spill",
            Self::TextEllipsis => "text-ellipsis",
            Self::Overlap => "overlap",
            Self::OffScreen => "off-screen",
            Self::Contrast => "contrast",
            Self::TouchTarget => "touch-target",
            Self::BrokenImage => "broken-image",
            Self::Blank => "blank",
            Self::Loading => "loading",
            Self::Leak => "leak",
            Self::NoName => "no-name",
            Self::OddOne => "odd-one",
            Self::JsError => "js-error",
            Self::RequestFailed => "request-failed",
            Self::DeadClick => "dead-click",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontProblemPlace {
    pub view: String,
    pub rects: Vec<FrontRect>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FrontSeverity {
    High,
    Medium,
    Low,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FrontProblemStatus {
    New,
    Fixing,
    Checking,
    Fixed,
    Back,
    Kept,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontProblem {
    pub id: String,
    pub kind: FrontKind,
    pub severity: FrontSeverity,
    pub title: FrontText,
    pub places: Vec<FrontProblemPlace>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub steps: Option<Vec<FrontStep>>,
    pub status: FrontProblemStatus,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum FrontEvent {
    Run {
        run: FrontRun,
    },
    States {
        run: String,
        states: Vec<FrontState>,
    },
    Views {
        run: String,
        views: Vec<FrontView>,
    },
    Problems {
        run: String,
        problems: Vec<FrontProblem>,
    },
    Gone {
        run: String,
        states: Vec<String>,
        views: Vec<String>,
        problems: Vec<String>,
    },
}

/// All that is known about one front. A window that has just opened or reconnected starts from it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontSnapshot {
    pub project: FrontProject,
    pub run: Option<FrontRun>,
    pub states: Vec<FrontState>,
    pub views: Vec<FrontView>,
    pub problems: Vec<FrontProblem>,
}

/// Engine-internal cached baseline for a single view (snapshot hash + versioned screenshot).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ViewBaseline {
    pub snapshot_hash: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub screenshot_hash: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shot: Option<FrontShot>,
}

/// Engine-internal metadata for a discovered state (stored alongside `FrontState` in map.json).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StateMeta {
    pub fingerprint: String,
    pub url: String,
    /// Concrete CSS/selector hints parallel to `FrontState::steps` for reliable replay.
    #[serde(default)]
    pub selectors: Vec<String>,
    /// Structural action slot keys observed on this state so `check` can discover NEW buttons.
    #[serde(default)]
    pub known_actions: Vec<String>,
}

/// Suspected dead-click (no observable DOM/URL/storage/network/focus/clipboard/download/print/popup
/// side effect after a real CDP click). Kept separately from `FrontMap.problems` per spec item 2.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SuspectedDeadClick {
    pub state_id: String,
    pub label: String,
    pub selector: String,
    pub slot: String,
}

/// Request that had no mock or failed/blocked while exploring, recorded so AI can prepare mocks later.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnansweredRequest {
    pub method: String,
    pub url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<u16>,
    pub reason: String,
}

/// Serializable frontier action saved in `FrontMap.pending_frontier` so interrupted/limited maps resume cleanly.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontierAction {
    pub act: String,
    pub label: String,
    pub selector: String,
    pub slot: String,
    #[serde(default)]
    pub group_key: String,
    #[serde(default)]
    pub href: Option<String>,
    #[serde(default)]
    pub value: Option<String>,
    #[serde(default)]
    pub is_link: bool,
}

/// Pending BFS exploration node saved on disk for resumable mapping.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontierNode {
    pub state_id: String,
    pub depth: usize,
    pub actions: Vec<FrontierAction>,
}

/// Persisted project state written by `map` and updated by `check`.
/// Keeps the full latest views, problems, and newest run so `FrontSnapshot` works across restarts.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontMap {
    pub version: u32,
    pub project: FrontProject,
    #[serde(default)]
    pub last_run: Option<FrontRun>,
    pub states: Vec<FrontState>,
    #[serde(default)]
    pub views: BTreeMap<String, FrontView>,
    #[serde(default)]
    pub problems: BTreeMap<String, FrontProblem>,
    /// Suspicions (`Report.review`) from `packages/front-check`, kept strictly separate from `problems`.
    #[serde(default)]
    pub review: BTreeMap<String, FrontProblem>,
    pub meta: BTreeMap<String, StateMeta>,
    pub baselines: BTreeMap<String, ViewBaseline>,
    pub skipped: Vec<FrontSkipped>,
    #[serde(default)]
    pub shared_files: Vec<String>,
    /// Suspected dead clicks kept separately from confirmed `problems`.
    #[serde(default)]
    pub suspected_dead_clicks: Vec<SuspectedDeadClick>,
    /// Unanswered / blocked API requests recorded so AI can later build mocks.
    #[serde(default)]
    pub unanswered_requests: Vec<UnansweredRequest>,
    /// Observed JSON response shapes from `normal` mode (keyed by `"METHOD /path"`).
    #[serde(default)]
    pub observed_api_shapes: BTreeMap<String, serde_json::Value>,
    /// Unexplored BFS frontier persisted so the next map run resumes where the last one stopped.
    #[serde(default)]
    pub pending_frontier: Vec<FrontierNode>,
    pub mapped_at: u64,
    pub timing_ms: MapTiming,
}

impl FrontMap {
    /// Produce the protocol `FrontSnapshot` representing everything known about this front.
    pub fn to_snapshot(&self) -> FrontSnapshot {
        FrontSnapshot {
            project: self.project.clone(),
            run: self.last_run.clone(),
            states: self.states.clone(),
            views: self.views.values().cloned().collect(),
            problems: self.problems.values().cloned().collect(),
        }
    }

    /// Count open problems across the whole project (statuses other than `Fixed` and `Kept`).
    pub fn open_problem_count(&self) -> usize {
        self.problems
            .values()
            .filter(|p| !matches!(p.status, FrontProblemStatus::Fixed | FrontProblemStatus::Kept))
            .count()
    }

    /// Count open review suspicions across the whole project (kept separate from `open_problem_count`).
    pub fn open_review_count(&self) -> usize {
        self.review
            .values()
            .filter(|p| !matches!(p.status, FrontProblemStatus::Fixed | FrontProblemStatus::Kept))
            .count()
    }

    /// Persist this `FrontMap` to disk as pretty JSON.
    pub fn save(&self, path: &std::path::Path) -> Result<(), String> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("Cannot create {}: {e}", parent.display()))?;
        }
        let body = serde_json::to_string_pretty(self)
            .map_err(|e| format!("Cannot serialize FrontMap: {e}"))?;
        std::fs::write(path, body)
            .map_err(|e| format!("Cannot write {}: {e}", path.display()))
    }

    /// Load a persisted `FrontMap` from disk.
    pub fn load(path: &std::path::Path) -> Result<Self, String> {
        let text = std::fs::read_to_string(path)
            .map_err(|e| format!("Cannot read {}: {e}", path.display()))?;
        serde_json::from_str(&text)
            .map_err(|e| format!("Invalid FrontMap JSON in {}: {e}", path.display()))
    }
}

/// Load a `FrontSnapshot` from a saved map JSON file (works across restarts).
pub fn load_snapshot(map_path: &std::path::Path) -> Result<FrontSnapshot, String> {
    Ok(FrontMap::load(map_path)?.to_snapshot())
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MapTiming {
    pub discover_ms: u64,
    pub copy_ms: u64,
    pub server_start_ms: u64,
    pub browser_start_ms: u64,
    pub crawl_ms: u64,
    pub coverage_ms: u64,
    pub snapshot_ms: u64,
    pub screenshot_ms: u64,
    pub probe_ms: u64,
    pub total_ms: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckTiming {
    pub impact_ms: u64,
    pub replay_ms: u64,
    pub snapshot_ms: u64,
    pub screenshot_ms: u64,
    pub probe_ms: u64,
    pub total_ms: u64,
    pub states_total: usize,
    pub states_selected: usize,
    pub views_checked: usize,
    pub views_changed: usize,
    pub screenshots_taken: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VariantSpec {
    pub size: FrontSize,
    pub theme: String,
    pub language: String,
    pub data: FrontDataMode,
}

impl VariantSpec {
    pub fn key(&self) -> String {
        format!(
            "{}-{}-{}-{}",
            self.size.as_str(),
            self.theme,
            self.language,
            self.data.as_str()
        )
    }

    pub fn default_desktop() -> Self {
        Self {
            size: FrontSize::Desktop,
            theme: "light".into(),
            language: "en".into(),
            data: FrontDataMode::Normal,
        }
    }
}

pub fn now_unix_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stable_state_id_depends_only_on_route_and_steps() {
        let steps_a = vec![
            FrontStep {
                act: FrontStepAct::Open,
                target: "/pricing".into(),
                value: None,
            },
            FrontStep {
                act: FrontStepAct::Click,
                target: "Buy".into(),
                value: None,
            },
        ];
        let steps_b = steps_a.clone();
        let steps_c = vec![FrontStep {
            act: FrontStepAct::Open,
            target: "/about".into(),
            value: None,
        }];
        let id_a = stable_state_id(&steps_a);
        assert_eq!(id_a, stable_state_id(&steps_b));
        assert_ne!(id_a, stable_state_id(&steps_c));
        assert!(id_a.starts_with("st_"));
        assert!(!id_a.starts_with("s00"));
    }

    #[test]
    fn snapshot_and_events_serialize_matching_front_ts_contract() {
        let shot = FrontShot {
            name: "st_abc-123456.png".into(),
            width: 1280,
            height: 820,
        };
        let view = FrontView {
            id: "st_abc:desktop-light-en-normal".into(),
            state: "st_abc".into(),
            size: FrontSize::Desktop,
            theme: "light".into(),
            language: "en".into(),
            data: FrontDataMode::Normal,
            status: FrontViewStatus::Ok,
            changed: false,
            shot: Some(shot),
            before: None,
        };
        let v_json = serde_json::to_value(&view).unwrap();
        assert_eq!(v_json["data"], "normal");
        assert_eq!(v_json["shot"]["width"], 1280);

        let evt = FrontEvent::Gone {
            run: "r1".into(),
            states: vec!["st_old".into()],
            views: vec!["st_old:desktop-light-en-normal".into()],
            problems: vec![],
        };
        let e_json = serde_json::to_value(&evt).unwrap();
        assert_eq!(e_json["type"], "gone");
        assert_eq!(e_json["states"][0], "st_old");

        let prob = FrontProblem {
            id: "js-error|boom".into(),
            kind: FrontKind::JsError,
            severity: FrontSeverity::High,
            title: FrontText {
                pl: "Na stronie wystąpił błąd programu: Boom".into(),
                en: "A program error happened on the page: Boom".into(),
            },
            places: vec![],
            file: None,
            line: None,
            steps: None,
            status: FrontProblemStatus::New,
        };
        let p_json = serde_json::to_value(&prob).unwrap();
        assert_eq!(p_json["kind"], "js-error");
        assert!(p_json.get("why").is_none());
        assert!(p_json.get("file").is_none());
        assert_eq!(p_json["title"]["en"], "A program error happened on the page: Boom");
    }
}
