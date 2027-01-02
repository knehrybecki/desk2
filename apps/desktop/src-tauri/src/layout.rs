//! Persistent layout and options in `layout-desk2.json`: lanes (columns) of project
//! paths and their sizes, projects started with the app, hand-added folders.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

pub const DEFAULT_LANES: usize = 4;
pub const DEFAULT_COLUMNS: u32 = 3;
pub const DEFAULT_NEST_LIMIT: u32 = 4;
pub const DEFAULT_MCP_DAILY_LIMIT: u32 = 50;
pub const DEFAULT_PERM_MODE: &str = "ask";
pub const DEFAULT_LEADER_AGENT: &str = "claude";
pub const DEFAULT_CLI_UPDATES: &str = "remind";

pub fn normalize_perm_default(mode: &str) -> String {
    match mode.trim().to_ascii_lowercase().as_str() {
        "ask" => "ask".into(),
        "edits" => "edits".into(),
        "auto" => "auto".into(),
        "yolo" => "yolo".into(),
        _ => DEFAULT_PERM_MODE.into(),
    }
}

pub fn normalize_cli_updates(mode: &str) -> String {
    match mode.trim().to_ascii_lowercase().as_str() {
        "off" => "off".into(),
        "remind" => "remind".into(),
        "auto" => "auto".into(),
        _ => DEFAULT_CLI_UPDATES.into(),
    }
}

const DEFAULT_DELEGATED_EFFORT: &str = "low";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LaunchMode {
    Chat,
    Cli,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Layout {
    pub version: u32,
    /// Each lane is a column of tiles, top to bottom, identified by project path.
    pub lanes: Vec<Vec<String>>,
    /// Projects (paths) in the order given by dragging; the others follow.
    pub project_order: Vec<String>,
    /// Column of a project in the grid, by path, once it was dragged there.
    pub project_lanes: std::collections::BTreeMap<String, u32>,
    /// Layout of the sessions in the tiles of the grid: "stack", "row" or "tabs"; empty means "stack".
    pub tile_layout: String,
    /// The same for single projects, by path; it goes before `tile_layout`.
    pub tile_layouts: std::collections::BTreeMap<String, String>,
    /// Sessions (slugs) in the order given by dragging.
    pub session_order: Vec<String>,
    /// Tabs closed by the user that still run on the shared tmux server.
    pub hidden_session_slugs: Vec<String>,
    /// Projects whose sessions are opened when the app starts.
    pub autostart: Vec<String>,
    pub tile_accounts: std::collections::BTreeMap<String, String>,
    pub project_accounts: std::collections::BTreeMap<String, String>,
    /// Folders added by hand, listed even when discovery does not find them.
    pub extra_folders: Vec<String>,
    pub notifications: bool,
    pub status_bar: bool,
    /// Color picked by hand per project path (index into the UI palette);
    /// projects not listed get a color derived from their path.
    pub colors: std::collections::BTreeMap<String, u32>,
    /// Colors that are not in the palette, "#RRGGBB" per project path; they go before
    /// `colors`, which stays numbers only: an older desk would take a text there for a broken file.
    pub project_colors: std::collections::BTreeMap<String, String>,
    /// Icon picked by hand per project path (an id of projectIcons.ts).
    pub project_icons: std::collections::BTreeMap<String, String>,
    /// Agents added by hand (built-ins are always available).
    pub agents: Vec<crate::agents::CustomAgent>,
    /// Command of each "run" session (⌘U), by session key, to start it again.
    pub runs: std::collections::BTreeMap<String, String>,
    /// Card a session sits in when it is not its own project's, by key (none are
    /// set now; ⌘R conversations used to join the active card).
    pub cards: std::collections::BTreeMap<String, String>,
    /// Where "new project" creates folders; None = a usual folder such as
    /// ~/Projects if one exists, else ~ (new_project::default_parent).
    pub projects_dir: Option<String>,
    /// desk places newly opened projects (a lane of their own while there is
    /// room) and drops empty lanes; off = a fixed number of lanes, set by hand.
    pub auto_layout: bool,
    /// Width of each lane, as a weight (index = lane); missing ones are 1.
    pub widths: Vec<f64>,
    /// Height of each project's card in its lane, as a weight, by card (project
    /// path); cards not listed follow their sessions.
    pub heights: std::collections::BTreeMap<String, f64>,
    /// Room of each session in its card, as a weight, by session key; agents
    /// not listed get 1, shells and ⌘U commands less.
    pub sizes: std::collections::BTreeMap<String, f64>,
    /// How a card shows its sessions, by card: "row" side by side, "tabs" one
    /// at a time; not listed = one under another.
    pub modes: std::collections::BTreeMap<String, String>,
    /// The session a card in tabs shows, by card.
    pub tabs: std::collections::BTreeMap<String, String>,
    /// Color theme id (see src/themes.ts).
    pub theme: String,
    /// Where web pages open outside desk: "auto" (Brave, then Chrome),
    /// "brave", "chrome" or "system" (see browser.rs).
    pub browser: String,
    /// Terminal font size in px (⌘= / ⌘- / ⌘0, Options).
    pub font_size: f64,
    /// Session keys whose tiles are folded to their header (⌘J).
    pub minimized: Vec<String>,
    /// Names given to tiles by hand, by session key.
    pub titles: std::collections::BTreeMap<String, String>,
    /// Claude conversations saved under a name (a named tile), by project
    /// path, then by conversation id: ⌘S lists them first, however old.
    pub saved: std::collections::BTreeMap<String, std::collections::BTreeMap<String, String>>,
    /// ⌘` slides the window down from the top of the screen (see dropdown.rs).
    pub dropdown: bool,
    /// Height of the dropped-down window, in percent of the screen.
    pub dropdown_height: u32,
    /// The dropdown goes up when another app takes the focus.
    pub dropdown_autohide: bool,
    /// Its shortcut, as "Super+Backquote" (see dropdown::DEFAULT_HOTKEY).
    pub dropdown_hotkey: String,
    /// How long it slides, in ms (0: no slide).
    pub dropdown_animation: u32,
    /// desk's shortcuts changed in Options, by binding id (src/keys.ts).
    pub keys: std::collections::BTreeMap<String, String>,
    /// A right click in a terminal opens tmux's menu (split, swap, kill...)
    /// when the program in it does not take the mouse.
    pub tmux_menu: bool,
    /// Remember the main window's monitor, position and size across restarts.
    pub win_place: bool,
    /// Insert paths of files dropped on a session tile into that session.
    pub drop_path: bool,
    /// Interface language, "pl" or "en" (src/i18n.ts). Empty until the first
    /// launch takes the system's; layouts from before it stay Polish.
    pub language: String,
    /// Ctrl+G in Claude rewrites the prompt with the company LLM (prompt_ai.rs).
    pub prompt_ai: PromptAi,
    /// Expose Desk's local loopback MCP server ("desk") to launched agent sessions.
    pub mcp_enabled: bool,
    /// Per-agent daily limit of MCP write actions (0 disables writes).
    pub mcp_daily_limit: u32,
    /// Native tables, trees and badges for common command output. On by default.
    pub lenses: bool,
    /// Session slugs whose command lenses are turned off.
    pub lenses_off: Vec<String>,
    /// Default presentation for newly opened/restored tiles, not a permission setting.
    pub chat_ui: bool,
    /// Inline graphic cards (`desk-karta`) in chat view and agent prompt. On by default.
    pub chat_cards: bool,
    /// Agents may have pictures made by Antigravity or Codex, on the person's own limit. On by default.
    pub pictures: bool,
    /// How many of them one conversation may have.
    pub pictures_per_chat: u32,
    pub launch_modes: std::collections::BTreeMap<String, LaunchMode>,
    pub chat_match_terminal: bool,
    pub chat_contrast: u32,
    /// Manual column count when `auto_layout` is false (1..=8).
    pub columns: u32,
    /// Default permission mode passed to launched agents: "ask" | "edits" | "auto" | "yolo".
    pub perm_default: String,
    /// Per-agent permission mode overrides (empty / absent = inherit `perm_default`).
    pub agent_perms: std::collections::BTreeMap<String, String>,
    /// Agent CLI update policy: "off" | "remind" | "auto".
    pub agent_cli_updates: String,
    /// Show a 5-minute Claude prompt cache expiration countdown in the sidebar when idle.
    pub prompt_cache_timer: bool,
    /// Dictation provider used globally (`Fn` / `⌥⇧D`) and in chats:
    /// `""` / `"local"` (TinyASR), `"claude"`, `"codex"`, or `"antigravity"`.
    pub dictation_provider: String,
    /// Speech recognition language chosen manually in Voice settings: `""` / `"pl"` (Polish, default)
    /// or `"en"` (English). Independent of UI/OS language and preserved across restarts and updates.
    pub speech_language: String,
    /// Preferred local TTS engine: `""` / `"auto"` / `"zonos3"` (default ZONOS3-Mini),
    /// `"reverb"` (macOS non-commercial opt-in), `"piper"`, or `"off"`.
    pub tts_engine: String,
    /// Selected ZONOS3-Mini Polish voice profile: `""` / `"piotr"` (default), `"marek"`, `"anna"`, or `"kasia"`.
    pub tts_voice: String,
    /// Phone call voice engine: `"auto"` (default: ChatGPT via Codex when ready, else local),
    /// `"codex"` (ChatGPT via Codex), or `"local"` (Whisper + Reverb on this computer).
    pub call_voice: String,
    /// Remembered answer to the one-time OpenAI call audio consent prompt:
    /// `""` (not answered yet — calls stay local), `"allow"` (ChatGPT allowed), or `"deny"` (stay local).
    pub call_voice_consent: String,
    /// Personal bots whose calls may send audio or words to OpenAI.
    pub bot_call_openai: Vec<String>,
    /// Automatically switch to the next eligible account when a usage limit is reached.
    pub auto_switch_accounts: bool,
    /// Allow live computer control (input events) from Options.
    pub computer_use: bool,
    /// Ask before clicking or typing during live computer control.
    pub computer_ask: bool,
    /// Voice click approval policy ("3c. Zgody klikania"): `""` / `"free"` (default), `"safe"`, `"ask"`, or `"dry-run"`.
    pub click_approval: String,
    /// Pause live computer control when the user moves the mouse or types.
    pub computer_pause: bool,
    /// Default leader/coordinator agent id for orchestration.
    pub leader_agent: String,
    /// Maximum new Desk MCP child-session nesting depth (1..=8), not workflow sequence length.
    pub nest_limit: u32,
    /// Effort of a session that another one gives work to: "low" ... "max", "" leaves it to its agent.
    pub delegated_effort: String,
    /// Automatically close completed workflow worker chats after 2 minutes.
    pub auto_close_workers: bool,
    /// A Manager with YOLO opens, instructs and closes its own sessions without a question (`mcp/manager.rs`).
    pub manager_yolo: bool,
    /// Agents whose work costs nothing here, by the owner's word (a model of one's own, for example). A Manager gives
    /// them work without a question about money, and first where they can do it.
    pub free_agents: Vec<String>,
    /// Legacy compatibility field, always false: only a person can approve requests.
    pub coord_approve: bool,
    /// Last app version whose CHANGELOG entries the user acknowledged in "What's new".
    pub last_seen_version: String,
    /// Session slugs and project paths pinned to the top of Sesje.
    pub pinned: Vec<String>,
    pub unread: Vec<String>,
    pub muted: Vec<String>,
    /// What each kind of news does here, on the Mac and on the phones (`inbox.rs`).
    pub notices: Notices,
    pub slept: Vec<SleptSession>,
    /// Projects removed from Desk; discovery still finds the folder on disk.
    pub hidden_projects: Vec<String>,
    pub statuses: std::collections::BTreeMap<String, String>,
    pub project_groups: Vec<ProjectGroup>,
    pub project_group_of: std::collections::BTreeMap<String, String>,
    /// Optional local 24/7 guardian model settings (off by default).
    pub guardian: GuardianSettings,
    /// What desk does when the processor is hot: "off", "slow", "together" or "fans" (thermal::Mode).
    pub thermal_mode: String,
    /// The sessions are slowed from this average, °C.
    pub thermal_limit: u32,
    /// The fan steps of the modes with fans (thermal::Step).
    pub fan_steps: Vec<crate::thermal::Step>,
    /// How a fan step comes down (thermal::StepDown).
    pub fan_margin: u32,
    pub fan_wait: u32,
    /// The emergency stop: the work in every session freezes from `emergency_at`, °C.
    pub emergency_on: bool,
    pub emergency_at: u32,
    /// The colours of the temperature; None: they follow the limits (src/lib/thermal.ts).
    pub thermal_colors: Option<ThermalColors>,
    /// How many builds and test suites run at once (heavy/).
    pub smooth: crate::heavy::Smooth,
    /// Hidden parts of the processor panel (src/lib/thermal.ts, CPU_PARTS).
    pub cpu_hidden: Vec<String>,
}

pub const DEFAULT_GUARDIAN_MODEL_ID: &str = "qwen3.5-0.8b-q4_k_m";
pub const DEFAULT_GUARDIAN_IDLE_UNLOAD_SECS: u64 = 180;
pub const DEFAULT_GUARDIAN_STUCK_AFTER_SECS: u64 = 300;
pub const DEFAULT_GUARDIAN_DAILY_LLM_LIMIT: u32 = 200;
pub const DEFAULT_GUARDIAN_LIMIT_ALERT_PERCENT: f64 = 90.0;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct GuardianSettings {
    /// Off by default; spawns no background worker or runtime until enabled.
    pub enabled: bool,
    /// Model id from `guardian::model::CATALOG`.
    pub model_id: String,
    /// Terminate `llama-server` after this many idle seconds (0 = keep warm).
    pub idle_unload_secs: u64,
    /// Seconds without hook changes in `Working` before running a stuck check.
    pub stuck_after_secs: u64,
    /// Daily cap on local LLM inferences (deterministic rules are uncapped).
    pub daily_llm_calls_limit: u32,
    /// Forward `"hej desk"` / `"desk"` voice commands to the local router.
    pub auto_route_voice: bool,
    /// Allow the guardian to propose MCP write tools (still gated by owner approval).
    pub allow_propose_writes: bool,
    /// Emit `limit_hit` alert when an account rate-limit window reaches this percent.
    pub limit_alert_percent: f64,
}

impl Default for GuardianSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            model_id: DEFAULT_GUARDIAN_MODEL_ID.into(),
            idle_unload_secs: DEFAULT_GUARDIAN_IDLE_UNLOAD_SECS,
            stuck_after_secs: DEFAULT_GUARDIAN_STUCK_AFTER_SECS,
            daily_llm_calls_limit: DEFAULT_GUARDIAN_DAILY_LLM_LIMIT,
            auto_route_voice: false,
            allow_propose_writes: false,
            limit_alert_percent: DEFAULT_GUARDIAN_LIMIT_ALERT_PERCENT,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct SleptSession {
    pub slug: String,
    pub path: String,
    pub agent: String,
    pub instance: u32,
    pub account: Option<String>,
    /// Conversation of its terminal, to go on with when it wakes up.
    pub session_id: Option<String>,
    /// When the session began, Unix ms; absent in older saved layouts.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub born: Option<u64>,
    /// Command of a run; absent in layouts saved by 2.0.14 and older.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ProjectGroup {
    pub id: String,
    pub name: String,
}

/// Work up to so many seconds gives a short answer, whose card leaves by itself.
const DEFAULT_LONG_AFTER: u32 = 120;

/// The kinds are the names of `owner_events::What`; one that this Desk does not know changes nothing.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Notices {
    pub desk_off: Vec<String>,
    pub mac_off: Vec<String>,
    pub phone_off: Vec<String>,
    /// Seconds; 0: every end of a piece of work hangs until it is read.
    pub long_after: u32,
    /// The phones ring also while the owner works in Desk, except for the conversation on its screen.
    pub phone_while_here: bool,
    /// Muted sessions still ask for approval and answers: without them the agent stands.
    pub muted_asks: bool,
}

impl Default for Notices {
    fn default() -> Self {
        Self { desk_off: vec![], mac_off: vec![], phone_off: vec!["short".into()], long_after: DEFAULT_LONG_AFTER, phone_while_here: true, muted_asks: true }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Place {
    Desk,
    Mac,
    Phone,
}

impl Layout {
    /// `chat` as in `owner_events::News`, `project`: the path of its folder, or "".
    pub fn is_muted(&self, chat: &str, project: &str) -> bool {
        self.muted.iter().any(|key| key == chat || (!project.is_empty() && key == project) || chat.strip_prefix("bot:") == Some(key))
    }

    /// Whether news of this kind is shown in this place at all.
    pub fn tells(&self, place: Place, what: crate::owner_events::What, chat: &str, project: &str) -> bool {
        let off = match place {
            Place::Desk => &self.notices.desk_off,
            Place::Mac if !self.notifications => return false,
            Place::Mac => &self.notices.mac_off,
            Place::Phone => &self.notices.phone_off,
        };
        !off.iter().any(|kind| kind == what.name()) && (!self.is_muted(chat, project) || (self.notices.muted_asks && what.asks()))
    }
}

/// Desktop notifications stay off when the owner muted this session or its project.
pub fn notifications_allowed(layout: &Layout, session: &str, project: Option<&str>) -> bool {
    if !layout.notifications {
        return false;
    }
    if layout.muted.iter().any(|key| key == session) {
        return false;
    }
    if let Some(path) = project {
        if layout.muted.iter().any(|key| key == path) {
            return false;
        }
    }
    true
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PromptAi {
    pub enabled: bool,
    /// OpenAI-compatible server: base, `/v1` or the full chat endpoint. No
    /// default: desk is open source, each user enters their own.
    pub url: String,
    pub model: String,
}


impl Default for Layout {
    fn default() -> Self {
        Self {
            version: 1,
            lanes: vec![Vec::new(); DEFAULT_LANES],
            project_order: Vec::new(),
            project_lanes: Default::default(),
            tile_layout: String::new(),
            tile_layouts: Default::default(),
            session_order: Vec::new(),
            hidden_session_slugs: Vec::new(),
            autostart: Vec::new(),
            tile_accounts: Default::default(),
            project_accounts: Default::default(),
            extra_folders: Vec::new(),
            notifications: true,
            status_bar: true,
            colors: Default::default(),
            project_colors: Default::default(),
            project_icons: Default::default(),
            agents: Vec::new(),
            runs: Default::default(),
            cards: Default::default(),
            projects_dir: None,
            auto_layout: true,
            widths: Vec::new(),
            heights: Default::default(),
            sizes: Default::default(),
            modes: Default::default(),
            tabs: Default::default(),
            theme: "desk".into(),
            browser: "auto".into(),
            font_size: 11.5,
            minimized: Vec::new(),
            titles: Default::default(),
            saved: Default::default(),
            // Ctrl+` belongs to editors' terminals on Windows and Linux: opt in there.
            dropdown: cfg!(target_os = "macos"),
            dropdown_height: 50,
            dropdown_autohide: true,
            dropdown_hotkey: crate::dropdown::DEFAULT_HOTKEY.into(),
            dropdown_animation: 200,
            keys: Default::default(),
            tmux_menu: false,
            win_place: true,
            drop_path: true,
            language: String::new(),
            prompt_ai: PromptAi::default(),
            mcp_enabled: true,
            mcp_daily_limit: DEFAULT_MCP_DAILY_LIMIT,
            lenses: true,
            lenses_off: Vec::new(),
            chat_ui: true,
            chat_cards: true,
            pictures: true,
            pictures_per_chat: crate::pictures::DEFAULT_PER_CHAT,
            launch_modes: [("claude".into(), LaunchMode::Chat)].into(),
            chat_match_terminal: false,
            chat_contrast: 100,
            columns: DEFAULT_COLUMNS,
            perm_default: DEFAULT_PERM_MODE.into(),
            agent_perms: Default::default(),
            agent_cli_updates: DEFAULT_CLI_UPDATES.into(),
            prompt_cache_timer: false,
            dictation_provider: String::new(),
            speech_language: String::new(),
            tts_engine: String::new(),
            tts_voice: String::new(),
            call_voice: crate::remote_audio_codex::CALL_VOICE_AUTO.into(),
            call_voice_consent: crate::remote_audio_codex::CALL_VOICE_CONSENT_UNSET.into(),
            bot_call_openai: Vec::new(),
            auto_switch_accounts: false,
            computer_use: false,
            computer_ask: true,
            click_approval: String::new(),
            computer_pause: true,
            leader_agent: DEFAULT_LEADER_AGENT.into(),
            nest_limit: DEFAULT_NEST_LIMIT,
            delegated_effort: DEFAULT_DELEGATED_EFFORT.into(),
            auto_close_workers: false,
            manager_yolo: true,
            free_agents: Vec::new(),
            coord_approve: false,
            last_seen_version: String::new(),
            pinned: Vec::new(),
            unread: Vec::new(),
            muted: Vec::new(),
            notices: Notices::default(),
            slept: Vec::new(),
            hidden_projects: Vec::new(),
            statuses: Default::default(),
            project_groups: Vec::new(),
            project_group_of: Default::default(),
            guardian: GuardianSettings::default(),
            thermal_mode: "slow".into(),
            thermal_limit: crate::thermal::DEFAULT_LIMIT,
            fan_steps: crate::thermal::default_steps(),
            fan_margin: crate::thermal::DEFAULT_FAN_MARGIN,
            fan_wait: crate::thermal::DEFAULT_FAN_WAIT,
            emergency_on: false,
            emergency_at: crate::thermal::DEFAULT_EMERGENCY,
            thermal_colors: None,
            smooth: Default::default(),
            cpu_hidden: Vec::new(),
        }
    }
}

/// The temperature turns yellow and red from these, °C.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct ThermalColors {
    pub warm: u32,
    pub hot: u32,
}

/// Strips the Windows verbatim disk prefix (`\\?\C:\...`) from a stored path or
/// session key (`agent#n:\\?\C:\...`, `project:\\?\C:\...`, `account:["\\?\C:\...",...]`).
fn strip_verbatim_stored_key(key: &str) -> String {
    let strip = crate::discovery::strip_verbatim_path_str;
    if let Some(rest) = key.strip_prefix("project:") {
        return format!("project:{}", strip(rest));
    }
    if let Some(json) = key.strip_prefix("account:")
        && let Ok(mut row) = serde_json::from_str::<Vec<serde_json::Value>>(json)
        && let Some(first) = row.first_mut().and_then(|v| v.as_str()).map(str::to_string)
    {
        let clean = strip(&first);
        if clean.len() != first.len() {
            row[0] = serde_json::Value::String(clean.to_string());
            if let Ok(encoded) = serde_json::to_string(&row) {
                return format!("account:{encoded}");
            }
        }
    }
    if let Some((prefix, path)) = key.split_once(':')
        && prefix.contains('#')
    {
        let clean = strip(path);
        if clean.len() != path.len() {
            return format!("{prefix}:{clean}");
        }
    }
    strip(key).to_string()
}

fn normalize_path_map<V>(map: std::collections::BTreeMap<String, V>, key_fn: impl Fn(&str) -> String) -> std::collections::BTreeMap<String, V> {
    let mut clean = std::collections::BTreeMap::new();
    let mut migrated = Vec::new();
    for (k, v) in map {
        let nk = key_fn(&k);
        if nk == k {
            clean.insert(nk, v);
        } else {
            migrated.push((nk, v));
        }
    }
    for (nk, v) in migrated {
        clean.entry(nk).or_insert(v);
    }
    clean
}

impl Layout {
    /// Permission setting for a specific agent: per-agent override if valid, else `perm_default`.
    pub fn perm_for(&self, agent: &str) -> &str {
        self.agent_perms
            .get(&agent.trim().to_ascii_lowercase())
            .map(String::as_str)
            .unwrap_or(self.perm_default.as_str())
    }

    /// A session with this number sleeps. Its slug keeps its chat and hides it, so no other session may get the number.
    pub fn sleeps(&self, path: &str, agent: &str, instance: u32) -> bool {
        let norm = crate::discovery::strip_verbatim_path_str(path);
        self.slept.iter().any(|s| {
            crate::discovery::strip_verbatim_path_str(&s.path) == norm
                && s.agent == agent
                && s.instance == instance
        })
    }

    /// At least one lane, and no project in two places.
    pub fn normalized(mut self) -> Self {
        use crate::thermal::{MAX_EMERGENCY, MAX_LIMIT, MIN_EMERGENCY, MIN_LIMIT, Mode, StepDown, normalize_steps};
        let strip_path = |s: &str| crate::discovery::strip_verbatim_path_str(s).to_string();
        self.thermal_mode = Mode::parse(&self.thermal_mode).name().into();
        self.thermal_limit = self.thermal_limit.clamp(MIN_LIMIT, MAX_LIMIT);
        self.fan_steps = normalize_steps(std::mem::take(&mut self.fan_steps));
        let down = StepDown::new(self.fan_margin, self.fan_wait);
        (self.fan_margin, self.fan_wait) = (down.margin, down.wait);
        self.emergency_at = self.emergency_at.clamp(MIN_EMERGENCY, MAX_EMERGENCY);
        self.smooth = std::mem::take(&mut self.smooth).normalized();
        if self.lanes.is_empty() {
            self.lanes = vec![Vec::new(); DEFAULT_LANES];
        }
        let mut seen = std::collections::HashSet::new();
        for lane in &mut self.lanes {
            for entry in lane.iter_mut() {
                *entry = strip_verbatim_stored_key(entry);
            }
            lane.retain(|p| seen.insert(p.clone()));
        }
        let mut seen = std::collections::HashSet::new();
        for entry in &mut self.project_order {
            *entry = strip_path(entry);
        }
        self.project_order.retain(|p| seen.insert(p.clone()));
        let mut seen = std::collections::HashSet::new();
        for entry in &mut self.autostart {
            *entry = strip_verbatim_stored_key(entry);
        }
        self.autostart.retain(|p| seen.insert(p.clone()));
        let mut seen = std::collections::HashSet::new();
        for entry in &mut self.extra_folders {
            *entry = strip_path(entry);
        }
        self.extra_folders.retain(|p| seen.insert(p.clone()));
        self.projects_dir = self.projects_dir.map(|d| strip_path(&d));
        for entry in &mut self.minimized {
            *entry = strip_verbatim_stored_key(entry);
        }
        self.project_lanes = normalize_path_map(std::mem::take(&mut self.project_lanes), strip_path);
        self.tile_layouts = normalize_path_map(std::mem::take(&mut self.tile_layouts), strip_path);
        self.tile_accounts = normalize_path_map(std::mem::take(&mut self.tile_accounts), strip_verbatim_stored_key);
        self.project_accounts = normalize_path_map(std::mem::take(&mut self.project_accounts), strip_path);
        self.colors = normalize_path_map(std::mem::take(&mut self.colors), strip_path);
        self.project_colors = normalize_path_map(std::mem::take(&mut self.project_colors), strip_path);
        self.project_icons = normalize_path_map(std::mem::take(&mut self.project_icons), strip_path);
        self.runs = normalize_path_map(std::mem::take(&mut self.runs), strip_verbatim_stored_key);
        self.cards = normalize_path_map(
            std::mem::take(&mut self.cards)
                .into_iter()
                .map(|(k, v)| (k, strip_path(&v)))
                .collect(),
            strip_verbatim_stored_key,
        );
        self.heights = normalize_path_map(std::mem::take(&mut self.heights), strip_path);
        self.sizes = normalize_path_map(std::mem::take(&mut self.sizes), strip_verbatim_stored_key);
        self.modes = normalize_path_map(std::mem::take(&mut self.modes), strip_path);
        self.tabs = normalize_path_map(std::mem::take(&mut self.tabs), strip_path);
        self.titles = normalize_path_map(std::mem::take(&mut self.titles), strip_verbatim_stored_key);
        self.saved = normalize_path_map(std::mem::take(&mut self.saved), strip_path);
        self.project_group_of = normalize_path_map(std::mem::take(&mut self.project_group_of), strip_path);
        self.chat_contrast = self.chat_contrast.clamp(50, 100);
        self.columns = self.columns.clamp(1, 8);
        self.nest_limit = self.nest_limit.clamp(1, 8);
        if !matches!(self.delegated_effort.as_str(), "" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max") {
            self.delegated_effort = DEFAULT_DELEGATED_EFFORT.into();
        }
        self.call_voice = crate::remote_audio_codex::normalize_call_voice(&self.call_voice).into();
        self.call_voice_consent =
            crate::remote_audio_codex::normalize_call_voice_consent(&self.call_voice_consent).into();
        let mut seen = std::collections::HashSet::new();
        self.free_agents.retain(|id| !id.trim().is_empty() && seen.insert(id.clone()));
        self.perm_default = normalize_perm_default(&self.perm_default);
        self.agent_perms = self
            .agent_perms
            .into_iter()
            .filter_map(|(k, v)| {
                let key = k.trim().to_ascii_lowercase();
                let val = v.trim().to_ascii_lowercase();
                (!key.is_empty() && matches!(val.as_str(), "ask" | "edits" | "auto" | "yolo"))
                    .then_some((key, val))
            })
            .collect();
        self.agent_cli_updates = normalize_cli_updates(&self.agent_cli_updates);
        // Only the person can answer permission requests. Old settings cannot change that.
        self.coord_approve = false;
        if self.leader_agent.trim().is_empty() {
            self.leader_agent = DEFAULT_LEADER_AGENT.into();
        }
        let mut seen = std::collections::HashSet::new();
        for entry in &mut self.pinned {
            *entry = strip_path(entry);
        }
        self.pinned.retain(|p| seen.insert(p.clone()));
        let mut seen = std::collections::HashSet::new();
        for entry in &mut self.unread {
            *entry = strip_path(entry);
        }
        self.unread.retain(|p| seen.insert(p.clone()));
        let mut seen = std::collections::HashSet::new();
        for entry in &mut self.muted {
            *entry = strip_path(entry);
        }
        self.muted.retain(|p| seen.insert(p.clone()));
        let mut seen = std::collections::HashSet::new();
        for entry in &mut self.hidden_projects {
            *entry = strip_path(entry);
        }
        self.hidden_projects.retain(|p| seen.insert(p.clone()));
        let mut seen = std::collections::HashSet::new();
        for s in &mut self.slept {
            s.path = strip_path(&s.path);
        }
        self.slept.retain(|s| seen.insert(s.slug.clone()));
        self.project_groups.retain(|g| !g.id.is_empty() && !g.name.trim().is_empty());
        let known: std::collections::HashSet<_> = self.project_groups.iter().map(|g| g.id.clone()).collect();
        self.project_group_of.retain(|_, group| known.contains(group));
        self
    }
}

/// Missing file gives the default; an unreadable one is kept as
/// `layout.json.bak` and replaced by the default rather than failing startup.
pub fn load(path: &Path) -> Layout {
    let Ok(text) = std::fs::read_to_string(path) else {
        return Layout::default();
    };
    match serde_json::from_str::<Layout>(&text) {
        Ok(mut l) => {
            if l.language.is_empty() {
                l.language = "pl".into(); // saved before languages: desk spoke Polish
            }
            l.normalized()
        }
        Err(_) => {
            let _ = std::fs::rename(path, path.with_extension("json.bak"));
            Layout::default()
        }
    }
}

pub fn desk2_path(support: &Path) -> PathBuf {
    support.join("layout-desk2.json")
}

/// Import compatible settings once. The older layout remains read-only:
/// its key IDs/values belong to Desk 1, and its loader owns any recovery.
pub fn load_for_startup(support: &Path) -> std::io::Result<Layout> {
    let mut layout = load_startup_layout(support)?;
    crate::accounts::import_classic(support, &crate::env::home(), &mut layout).map_err(std::io::Error::other)?;
    Ok(layout)
}

fn load_startup_layout(support: &Path) -> std::io::Result<Layout> {
    let fresh = desk2_path(support);
    let old = support.join("layout.json");
    if fresh.exists() {
        let mut layout = load(&fresh);
        if !has_heat(&fresh) {
            import_heat(&old, &mut layout);
        }
        return Ok(layout);
    }
    let Ok(data) = std::fs::read_to_string(&old) else { return Ok(Layout::default()) };
    let Ok(mut layout) = serde_json::from_str::<Layout>(&data) else { return Ok(Layout::default()) };
    layout.keys = layout.keys.into_iter().map(|(id, combo)| {
        let id = match id.as_str() {
            "new" => "newProject",
            "sub" => "second",
            "settings" => "options",
            "fullscreen" => "full",
            "minimize" => "fold",
            "reopen" => "restore",
            _ => &id,
        };
        (id.to_string(), legacy_combo(&combo))
    }).collect();
    if layout.language.is_empty() {
        layout.language = "pl".into();
    }
    let mut layout = layout.normalized();
    import_heat(&old, &mut layout);
    save(&fresh, &layout)?;
    Ok(layout)
}

fn json(path: &Path) -> Option<serde_json::Value> {
    serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()
}

/// The file was saved by a version that knows the temperature settings.
fn has_heat(path: &Path) -> bool {
    json(path).is_none_or(|v| v.get("thermalMode").is_some())
}

/// The temperature settings of the classic desk, taken over once: Desk 2 had none
/// before 2.0.7. Files from before its fan steps had one threshold for full speed.
fn import_heat(classic: &Path, layout: &mut Layout) {
    use crate::thermal::{DEFAULT_EMERGENCY, OLD_DEFAULT_EMERGENCY, Step};
    let Some(raw) = json(classic) else { return };
    let Ok(old) = serde_json::from_value::<Layout>(raw.clone()) else { return };
    layout.thermal_mode = old.thermal_mode;
    layout.thermal_limit = old.thermal_limit;
    layout.fan_steps = old.fan_steps;
    layout.fan_margin = old.fan_margin;
    layout.fan_wait = old.fan_wait;
    layout.emergency_on = old.emergency_on;
    layout.emergency_at = old.emergency_at;
    layout.thermal_colors = old.thermal_colors;
    layout.cpu_hidden = old.cpu_hidden;
    if raw.get("fanSteps").is_none() {
        let from = match layout.thermal_mode.as_str() {
            "fansFirst" => Some(raw["fanLimit"].as_u64().map_or(70, |c| c as u32).min(layout.thermal_limit)),
            "together" | "fans" => Some(layout.thermal_limit),
            _ => None,
        };
        layout.fan_steps = from.map(|celsius| Step { celsius, percent: 100 }).into_iter().collect();
    }
    if layout.thermal_limit == 0 {
        // Before the modes, 0 meant "never slow".
        layout.thermal_mode = "off".into();
        layout.thermal_limit = crate::thermal::DEFAULT_LIMIT;
    }
    if raw.get("emergencyForCores").is_none() && layout.emergency_at == OLD_DEFAULT_EMERGENCY {
        layout.emergency_at = DEFAULT_EMERGENCY;
    }
    *layout = std::mem::take(layout).normalized();
}

/// Desk 1 stored physical accelerators (e.g. Super+Shift+KeyQ).
fn legacy_combo(combo: &str) -> String {
    let parts: Vec<_> = combo.split('+').collect();
    if parts.len() < 2 || !parts[..parts.len() - 1].iter().all(|p| matches!(*p, "Super" | "Control" | "Alt" | "Shift")) {
        return combo.to_string();
    }
    let mut out = String::new();
    for modifier in ["Super", "Control", "Alt", "Shift"] {
        if parts[..parts.len() - 1].contains(&modifier) {
            out.push_str(match modifier {
                "Super" => "⌘",
                "Control" => "Ctrl+",
                "Alt" => "⌥",
                _ => "⇧",
            });
        }
    }
    let key = parts[parts.len() - 1];
    let key = key.strip_prefix("Key").or_else(|| key.strip_prefix("Digit")).unwrap_or(key);
    out.push_str(match key {
        "Enter" => "↵",
        "Backspace" => "⌫",
        "Escape" => "⎋",
        "Equal" => "=",
        "Minus" => "-",
        "Backquote" => "`",
        "BracketLeft" => "[",
        "BracketRight" => "]",
        "Backslash" => "\\",
        "Semicolon" => ";",
        "Quote" => "'",
        "Comma" => ",",
        "Period" => ".",
        "Slash" => "/",
        _ => key,
    });
    out
}

/// Default macOS bindings matching `apps/desktop/src/lib/keys.ts`.
const MAC_DEFAULT_BINDINGS: &[(&str, &str)] = &[
    ("palette", "⌘P"),
    ("newProject", "⌘N"),
    ("second", "⌘D"),
    ("terminal", "⌘T"),
    ("files", "⌘F"),
    ("run", "⌘U"),
    ("chat", "⌘R"),
    ("sidebar", "⌘S"),
    ("bots", "⌘⌥B"),
    ("mockups", "⌘⌥M"),
    ("account", "⌘⇧A"),
    ("preview", "⌘W"),
    ("coffee", "⌘K"),
    ("lock", "⌘B"),
    ("dropdown", "⌘`"),
    ("options", "⌘O"),
    ("full", "⌘E"),
    ("fold", "⌘J"),
    ("close", "⌘Q"),
    ("kill", "⌘⇧Q"),
    ("arrange", "⌘L"),
    ("restore", "⌘⇧T"),
    ("quit", ""),
];

/// Returns the binding id currently assigned to a macOS chord such as `"⌘Q"` or `"⌘⇧Q"`,
/// or `None` when rebound elsewhere / unbound (so mac_keys does not swallow it).
pub fn mac_shortcut_action(
    pressed: &str,
    keys: &std::collections::BTreeMap<String, String>,
) -> Option<&'static str> {
    MAC_DEFAULT_BINDINGS.iter().find_map(|&(id, default)| {
        let active = keys.get(id).map(String::as_str).unwrap_or(default);
        (!active.is_empty() && active.eq_ignore_ascii_case(pressed)).then_some(id)
    })
}

/// Atomic write: temp file in the same directory, then rename.
pub fn save(path: &Path, layout: &Layout) -> std::io::Result<()> {
    // Threads share the temporary file.
    static WRITING: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _writing = WRITING.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("json.tmp");
    let text = serde_json::to_string_pretty(&layout.clone().normalized())?;
    std::fs::write(&tmp, text)?;
    std::fs::rename(&tmp, path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn account_shortcut_matches_only_when_bound() {
        let mut keys = std::collections::BTreeMap::new();
        assert_eq!(mac_shortcut_action("⌘⇧A", &keys), Some("account"));
        assert_eq!(mac_shortcut_action("⌘A", &keys), None);
        keys.insert("account".into(), "⌘⇧Y".into());
        assert_eq!(mac_shortcut_action("⌘⇧A", &keys), None);
        assert_eq!(mac_shortcut_action("⌘⇧Y", &keys), Some("account"));
        keys.insert("account".into(), "".into());
        assert_eq!(mac_shortcut_action("⌘⇧A", &keys), None);
    }

    #[test]
    fn missing_file_gives_default_with_four_lanes_and_no_autostart() {
        let tmp = tempfile::tempdir().unwrap();
        let l = load(&tmp.path().join("layout.json"));
        assert_eq!(l.lanes.len(), 4);
        assert!(l.autostart.is_empty());
    }

    #[test]
    fn old_layout_has_chat_defaults_without_changing_classic_file() {
        let tmp = tempfile::tempdir().unwrap();
        let classic = tmp.path().join("layout.json");
        let old = r#"{"lanes":[[]],"fontSize":13}"#;
        std::fs::write(&classic, old).unwrap();
        let layout = load_startup_layout(tmp.path()).unwrap();
        let json = serde_json::to_value(&layout).unwrap();
        assert_eq!(json["chatUi"], true);
        assert_eq!(json["launchModes"]["claude"], "chat");
        assert_eq!(json["chatMatchTerminal"], false);
        assert_eq!(json["chatContrast"], 100);
        save(&desk2_path(tmp.path()), &layout).unwrap();
        assert_eq!(std::fs::read_to_string(classic).unwrap(), old);
    }

    #[test]
    fn chat_options_round_trip_through_desk2_layout() {
        let tmp = tempfile::tempdir().unwrap();
        let layout: Layout = serde_json::from_str(r#"{"chatUi":false,"launchModes":{"claude":"cli","codex":"cli"},"chatMatchTerminal":true,"chatContrast":70}"#).unwrap();
        let path = desk2_path(tmp.path());
        save(&path, &layout).unwrap();
        let json = serde_json::to_value(load(&path)).unwrap();
        assert_eq!(json["chatUi"], false);
        assert_eq!(json["launchModes"]["claude"], "cli");
        assert_eq!(json["chatMatchTerminal"], true);
        assert_eq!(json["chatContrast"], 70);
    }

    #[test]
    fn imports_classic_prefs_once_without_touching_original() {
        let tmp = tempfile::tempdir().unwrap();
        let old = tmp.path().join("layout.json");
        let data = r#"{"autostart":["/sample"],"keys":{"reopen":"Super+Shift+KeyU","kill":"Control+Shift+Backspace"},"promptAi":{"enabled":true,"model":"chosen"}}"#;
        std::fs::write(&old, data).unwrap();
        let mut layout = load_for_startup(tmp.path()).unwrap();
        assert_eq!(layout.autostart, ["/sample"]);
        assert_eq!(layout.keys["restore"], "⌘⇧U");
        assert_eq!(layout.keys["kill"], "Ctrl+⇧⌫");
        assert_eq!(legacy_combo("Ctrl+Shift+Alt+T"), "Ctrl+Shift+Alt+T");
        assert_eq!(layout.prompt_ai.model, "chosen");
        layout.autostart.clear();
        save(&desk2_path(tmp.path()), &layout).unwrap();
        assert!(load_for_startup(tmp.path()).unwrap().autostart.is_empty());
        assert_eq!(std::fs::read_to_string(old).unwrap(), data);
    }

    #[test]
    fn round_trip() {
        let tmp = tempfile::tempdir().unwrap();
        let p = tmp.path().join("sub/layout.json");
        let l = Layout {
            lanes: vec![vec!["/a".into(), "/b".into()], vec![], vec!["/c".into()]],
            project_order: vec!["/b".into(), "/a".into()],
            project_lanes: [("/a".to_string(), 1)].into(),
            tile_layout: "row".into(),
            tile_layouts: [("/a".to_string(), "tabs".to_string())].into(),
            session_order: vec!["a-claude1".into()],
            autostart: vec!["/a".into()],
            extra_folders: vec!["/x".into()],
            notifications: false,
            colors: [("/a".to_string(), 3)].into(),
            project_colors: [("/a".to_string(), "#12AB34".to_string())].into(),
            project_icons: [("/a".to_string(), "rocket".to_string())].into(),
            language: "en".into(),
            widths: vec![1.5, 1.0, 0.5],
            heights: [("/a".to_string(), 2.0)].into(),
            sizes: [("shell#0:/a".to_string(), 0.4)].into(),
            modes: [("/a".to_string(), "tabs".to_string())].into(),
            tabs: [("/a".to_string(), "shell#0:/a".to_string())].into(),
            ..Layout::default()
        };
        save(&p, &l).unwrap();
        assert_eq!(load(&p), l);
        assert!(!p.with_extension("json.tmp").exists());
    }

    #[test]
    fn corrupt_file_is_backed_up() {
        let tmp = tempfile::tempdir().unwrap();
        let p = tmp.path().join("layout.json");
        std::fs::write(&p, "{not json").unwrap();
        assert_eq!(load(&p), Layout::default());
        assert!(p.with_extension("json.bak").exists());
    }

    #[test]
    fn partial_file_fills_defaults_and_dedupes() {
        let tmp = tempfile::tempdir().unwrap();
        let p = tmp.path().join("layout.json");
        std::fs::write(
            &p,
            r#"{"lanes":[["/a","/b"],["/a"]],"autostart":["/a","/a"]}"#,
        )
        .unwrap();
        let l = load(&p);
        assert_eq!(l.lanes, vec![vec!["/a".to_string(), "/b".into()], vec![]]);
        assert_eq!(l.autostart, vec!["/a".to_string()]);
        assert!(l.notifications);
        assert_eq!(l.dropdown, cfg!(target_os = "macos"));
        assert_eq!((l.dropdown_height, l.dropdown_autohide), (50, true));
        assert_eq!(l.language, "pl");
    }

    #[test]
    fn first_launch_has_no_language_yet() {
        let tmp = tempfile::tempdir().unwrap();
        assert_eq!(load(&tmp.path().join("layout.json")).language, "");
    }

    #[test]
    fn mac_shortcut_action_respects_rebinds_and_unbinds() {
        let mut keys = std::collections::BTreeMap::new();
        assert_eq!(mac_shortcut_action("⌘Q", &keys), Some("close"));
        assert_eq!(mac_shortcut_action("⌘⇧Q", &keys), Some("kill"));

        keys.insert("close".into(), "⌘⌥Q".into());
        assert_eq!(mac_shortcut_action("⌘Q", &keys), None);
        assert_eq!(mac_shortcut_action("⌘⇧Q", &keys), Some("kill"));

        keys.insert("kill".into(), "".into());
        assert_eq!(mac_shortcut_action("⌘⇧Q", &keys), None);

        keys.insert("files".into(), "⌘Q".into());
        assert_eq!(mac_shortcut_action("⌘Q", &keys), Some("files"));
    }

    #[test]
    fn win_place_and_drop_path_default_true_and_round_trip_false() {
        let tmp = tempfile::tempdir().unwrap();
        let p = tmp.path().join("layout.json");
        std::fs::write(&p, r#"{"lanes":[]}"#).unwrap();
        let loaded = load(&p);
        assert!(loaded.win_place);
        assert!(loaded.drop_path);

        let updated = Layout {
            win_place: false,
            drop_path: false,
            ..loaded
        };
        save(&p, &updated).unwrap();
        let raw = std::fs::read_to_string(&p).unwrap();
        assert!(raw.contains("\"winPlace\": false"), "{raw}");
        assert!(raw.contains("\"dropPath\": false"), "{raw}");
        let round_tripped = load(&p);
        assert!(!round_tripped.win_place);
        assert!(!round_tripped.drop_path);
    }

    #[test]
    fn lenses_default_on_and_round_trip_off() {
        let tmp = tempfile::tempdir().unwrap();
        let p = tmp.path().join("layout.json");
        std::fs::write(&p, r#"{"lanes":[]}"#).unwrap();
        let loaded = load(&p);
        assert!(loaded.lenses);
        assert!(loaded.lenses_off.is_empty());

        let updated = Layout {
            lenses: false,
            lenses_off: vec!["shell#0:/tmp/project".into()],
            ..loaded
        };
        save(&p, &updated).unwrap();
        let raw = std::fs::read_to_string(&p).unwrap();
        assert!(raw.contains("\"lenses\": false"), "{raw}");
        assert!(raw.contains("shell#0:/tmp/project"), "{raw}");
        let round_tripped = load(&p);
        assert!(!round_tripped.lenses);
        assert_eq!(round_tripped.lenses_off, vec!["shell#0:/tmp/project".to_string()]);
    }
    #[test]
    fn options_fields_round_trip_and_clamp() {
        let tmp = tempfile::tempdir().unwrap();
        let p = tmp.path().join("layout.json");
        std::fs::write(&p, r#"{"columns":99,"nestLimit":0,"permDefault":"bogus","leaderAgent":"","delegatedEffort":"bogus"}"#).unwrap();
        let l = load(&p);
        assert_eq!((l.delegated_effort.as_str(), Layout::default().delegated_effort.as_str()), ("low", "low"));
        assert_eq!(l.columns, 8);
        assert_eq!(l.nest_limit, 1);
        assert_eq!(l.perm_default, DEFAULT_PERM_MODE);
        assert_eq!(l.leader_agent, DEFAULT_LEADER_AGENT);
        assert!(!l.computer_use);
        assert!(l.computer_ask);
        assert!(l.computer_pause);
        assert!(!l.auto_close_workers);
        assert!(l.manager_yolo, "on also in a file from before");
        assert!(l.free_agents.is_empty(), "only the owner says what is free");
        assert!(!l.coord_approve);
        assert_eq!(l.last_seen_version, "");

        let updated = Layout {
            columns: 5,
            perm_default: "edits".into(),
            computer_use: true,
            computer_ask: false,
            computer_pause: false,
            leader_agent: "codex".into(),
            nest_limit: 2,
            delegated_effort: String::new(),
            auto_close_workers: true,
            coord_approve: true,
            last_seen_version: "2.0.0-alpha.1".into(),
            ..l
        };
        save(&p, &updated).unwrap();
        assert_eq!(load(&p), updated.normalized());
    }
    #[test]
    fn context_menu_fields_round_trip_and_default_empty() {
        let tmp = tempfile::tempdir().unwrap();
        let p = tmp.path().join("layout.json");
        std::fs::write(&p, r#"{"lanes":[]}"#).unwrap();
        let loaded = load(&p);
        assert!(loaded.pinned.is_empty());
        assert!(loaded.unread.is_empty());
        assert!(loaded.muted.is_empty());
        assert!(loaded.slept.is_empty());
        assert!(loaded.hidden_projects.is_empty());
        assert!(loaded.statuses.is_empty());
        assert!(loaded.project_groups.is_empty());
        assert!(loaded.project_group_of.is_empty());

        let updated = Layout {
            pinned: vec!["/p/crm".into()],
            unread: vec!["/p/crm".into()],
            muted: vec!["crm-claude-0".into()],
            slept: vec![SleptSession {
                slug: "crm-claude-0".into(),
                path: "/p/crm".into(),
                agent: "claude".into(),
                instance: 0,
                account: None,
                session_id: Some("sess-1".into()),
                born: Some(1_700_000_000_000),
                command: None,
            }, SleptSession {
                slug: "crm-run-1".into(),
                path: "/p/crm".into(),
                agent: "run".into(),
                instance: 1,
                command: Some("pnpm dev".into()),
                ..Default::default()
            }],
            hidden_projects: vec!["/p/old".into()],
            statuses: [("/p/crm".to_string(), "doing".to_string())].into(),
            project_groups: vec![ProjectGroup {
                id: "shop".into(),
                name: "Sklep".into(),
            }],
            project_group_of: [("/p/crm".to_string(), "shop".to_string())].into(),
            ..loaded
        };
        save(&p, &updated).unwrap();
        let round_tripped = load(&p);
        assert_eq!(round_tripped.pinned, vec!["/p/crm".to_string()]);
        assert_eq!(round_tripped.slept, updated.slept);
        assert_eq!(round_tripped.hidden_projects, vec!["/p/old".to_string()]);
        assert_eq!(round_tripped.statuses["/p/crm"], "doing");
        assert_eq!(round_tripped.project_groups[0].name, "Sklep");
        assert_eq!(round_tripped.project_group_of["/p/crm"], "shop");

        // Older saved layouts without `born` and `command` still deserialize cleanly.
        let legacy: Layout = serde_json::from_str(
            r#"{"slept":[{"slug":"s-1","path":"/p/a","agent":"claude","instance":0,"account":null,"sessionId":"c-1"}]}"#,
        )
        .unwrap();
        assert_eq!(legacy.slept.len(), 1);
        assert_eq!((legacy.slept[0].born, legacy.slept[0].command.as_deref()), (None, None));
    }
    #[test]
    fn each_kind_of_news_has_a_switch_for_each_place() {
        use crate::owner_events::What;
        let mut l = Layout::default();
        assert!(l.tells(Place::Desk, What::Short, "s", "") && l.tells(Place::Mac, What::Short, "s", "") && !l.tells(Place::Phone, What::Short, "s", ""));
        l.notices.mac_off = vec!["finished".into(), "from a newer Desk".into()];
        assert!(!l.tells(Place::Mac, What::Finished, "s", "") && l.tells(Place::Phone, What::Finished, "s", ""));
        l.notifications = false;
        assert!(!l.tells(Place::Mac, What::Approval, "s", ""), "switched off before there were kinds");
        l.muted = vec!["bot:1".into(), "2".into(), "/p".into()];
        for (chat, project) in [("bot:1", ""), ("bot:2", ""), ("s", "/p")] {
            assert!(l.is_muted(chat, project) && !l.tells(Place::Desk, What::BotReply, chat, project) && l.tells(Place::Desk, What::Question, chat, project));
        }
        assert!(!l.is_muted("s", ""));
        let old: Layout = serde_json::from_str("{}").unwrap();
        assert_eq!(old.notices, Notices::default());
        assert_eq!(serde_json::from_str::<Layout>(r#"{"notices":{"longAfter":0}}"#).unwrap().notices, Notices { long_after: 0, ..Notices::default() });
    }

    #[test]
    fn options_never_turn_unknown_or_old_defaults_into_unattended_access() {
        assert_eq!(Layout::default().perm_default, "ask");
        assert_eq!(normalize_perm_default("unknown"), "ask");
        assert_eq!(normalize_cli_updates("unknown"), "remind");
        // Legacy layout files with the removed `proofMode` field still deserialize cleanly.
        let with_legacy_proof_mode: Layout = serde_json::from_str(r#"{"proofMode":"ask","permDefault":"edits"}"#).unwrap();
        assert_eq!(with_legacy_proof_mode.perm_default, "edits");
        assert!(!Layout { coord_approve: true, ..Layout::default() }.normalized().coord_approve);
        let l = Layout {
            perm_default: "ask".into(),
            agent_perms: [
                ("claude".into(), "yolo".into()),
                ("codex".into(), "root".into()),
            ]
            .into(),
            agent_cli_updates: "auto".into(),
            prompt_cache_timer: true,
            auto_switch_accounts: true,
            ..Layout::default()
        }
        .normalized();
        assert_eq!(l.perm_for("claude"), "yolo");
        assert_eq!(l.perm_for("codex"), "ask");
        assert_eq!(l.agent_cli_updates, "auto");
        assert!(l.prompt_cache_timer);
        assert!(l.auto_switch_accounts);
    }

    #[test]
    fn guardian_defaults_off_and_round_trips() {
        let tmp = tempfile::tempdir().unwrap();
        let p = tmp.path().join("layout.json");
        std::fs::write(&p, r#"{"lanes":[]}"#).unwrap();
        let loaded = load(&p);
        assert!(!loaded.guardian.enabled);
        assert_eq!(loaded.guardian.model_id, DEFAULT_GUARDIAN_MODEL_ID);
        assert_eq!(loaded.guardian.idle_unload_secs, DEFAULT_GUARDIAN_IDLE_UNLOAD_SECS);
        assert!(!loaded.guardian.allow_propose_writes);
        assert!(!loaded.guardian.auto_route_voice);

        let updated = Layout {
            guardian: GuardianSettings {
                enabled: true,
                model_id: "qwen3-0.6b-q4_k_m".into(),
                idle_unload_secs: 60,
                stuck_after_secs: 180,
                daily_llm_calls_limit: 50,
                auto_route_voice: true,
                allow_propose_writes: false,
                limit_alert_percent: 85.0,
            },
            ..loaded
        };
        save(&p, &updated).unwrap();
        let back = load(&p);
        assert_eq!(back.guardian, updated.guardian);
    }

    #[test]
    fn takes_the_temperature_settings_of_the_classic_desk_once() {
        use crate::thermal::Step;
        let tmp = tempfile::tempdir().unwrap();
        let classic = tmp.path().join("layout.json");
        std::fs::write(&classic, r#"{"thermalMode":"together","thermalLimit":80,"fanSteps":[{"celsius":60,"percent":60},{"celsius":85,"percent":100}],"fanMargin":5,"fanWait":120,"emergencyOn":true,"emergencyAt":95,"emergencyForCores":true,"thermalColors":{"warm":55,"hot":75},"cpuHidden":["load"]}"#).unwrap();
        // Desk 2 has been in use, but from before these settings.
        std::fs::write(desk2_path(tmp.path()), r#"{"language":"en","columns":2}"#).unwrap();
        let l = load_startup_layout(tmp.path()).unwrap();
        assert_eq!((l.language.as_str(), l.columns), ("en", 2));
        assert_eq!((l.thermal_mode.as_str(), l.thermal_limit, l.fan_margin, l.fan_wait), ("together", 80, 5, 120));
        assert_eq!(l.fan_steps, [Step { celsius: 60, percent: 60 }, Step { celsius: 85, percent: 100 }]);
        assert_eq!((l.emergency_on, l.emergency_at), (true, 95));
        assert_eq!(l.thermal_colors, Some(ThermalColors { warm: 55, hot: 75 }));
        assert_eq!(l.cpu_hidden, ["load"]);

        // Changed here since: the classic desk's no longer count.
        save(&desk2_path(tmp.path()), &Layout { thermal_mode: "off".into(), ..l }).unwrap();
        assert_eq!(load_startup_layout(tmp.path()).unwrap().thermal_mode, "off");
    }

    #[test]
    fn older_classic_temperature_settings_keep_their_meaning() {
        use crate::thermal::Step;
        let tmp = tempfile::tempdir().unwrap();
        let classic = tmp.path().join("layout.json");
        let import = |text: &str| {
            std::fs::write(&classic, text).unwrap();
            let mut l = Layout::default();
            import_heat(&classic, &mut l);
            l
        };
        let l = import(r#"{"thermalMode":"fansFirst","thermalLimit":80,"fanLimit":65,"emergencyAt":90}"#);
        assert_eq!((l.thermal_mode.as_str(), l.fan_steps, l.emergency_at), ("together", vec![Step { celsius: 65, percent: 100 }], 105));
        let l = import(r#"{"thermalLimit":0}"#);
        assert_eq!((l.thermal_mode.as_str(), l.thermal_limit), ("off", 75));
    }

    #[test]
    fn call_voice_defaults_to_auto_and_normalizes_choices_and_consent() {
        assert_eq!(Layout::default().call_voice, "auto");
        assert_eq!(Layout::default().call_voice_consent, "");
        let codex = Layout {
            call_voice: "codex".into(),
            call_voice_consent: "allow".into(),
            ..Layout::default()
        }
        .normalized();
        assert_eq!(codex.call_voice, "codex");
        assert_eq!(codex.call_voice_consent, "allow");
        let local = Layout {
            call_voice: "local".into(),
            call_voice_consent: "deny".into(),
            ..Layout::default()
        }
        .normalized();
        assert_eq!(local.call_voice, "local");
        assert_eq!(local.call_voice_consent, "deny");
        let unknown = Layout {
            call_voice: "other".into(),
            call_voice_consent: "maybe".into(),
            ..Layout::default()
        }
        .normalized();
        assert_eq!(unknown.call_voice, "auto");
        assert_eq!(unknown.call_voice_consent, "");
    }

    #[test]
    fn normalizes_and_deduplicates_windows_verbatim_project_paths() {
        let mut l = Layout::default();
        l.lanes = vec![vec![
            r"\\?\C:\Users\tester\proba-git".into(),
            r"C:\Users\tester\proba-git".into(),
            r"shell#0:\\?\C:\Users\tester\proba-git".into(),
            r#"account:["\\\\?\\C:\\Users\\tester\\proba-git","claude",0,"work"]"#.into(),
        ]];
        l.autostart = vec![r"\\?\C:\Users\tester\proba-git".into(), r"C:\Users\tester\proba-git".into()];
        l.extra_folders = vec![r"\\?\C:\Users\tester\proba-git".into()];
        l.projects_dir = Some(r"\\?\C:\Users\tester".into());
        l.titles.insert(r"project:\\?\C:\Users\tester\proba-git".into(), "Moja nazwa".into());
        l.slept.push(SleptSession {
            slug: "s1".into(),
            path: r"\\?\C:\Users\tester\proba-git".into(),
            agent: "shell".into(),
            instance: 0,
            ..Default::default()
        });
        let n = l.normalized();
        assert_eq!(
            n.lanes[0],
            vec![
                r"C:\Users\tester\proba-git",
                r"shell#0:C:\Users\tester\proba-git",
                r#"account:["C:\\Users\\tester\\proba-git","claude",0,"work"]"#,
            ]
        );
        assert_eq!(n.autostart, vec![r"C:\Users\tester\proba-git"]);
        assert_eq!(n.extra_folders, vec![r"C:\Users\tester\proba-git"]);
        assert_eq!(n.projects_dir.as_deref(), Some(r"C:\Users\tester"));
        assert_eq!(n.titles.get(r"project:C:\Users\tester\proba-git").map(String::as_str), Some("Moja nazwa"));
        assert_eq!(n.slept[0].path, r"C:\Users\tester\proba-git");
        assert!(n.sleeps(r"C:\Users\tester\proba-git", "shell", 0));
    }
}
