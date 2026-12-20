//! Persistent layout and options in `layout.json`: lanes (columns) of project
//! paths and their sizes, projects started with the app, hand-added folders.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

pub const DEFAULT_LANES: usize = 4;
pub const DEFAULT_MCP_DAILY_LIMIT: u32 = 50;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Layout {
    pub version: u32,
    /// Each lane is a column of tiles, top to bottom, identified by project path.
    pub lanes: Vec<Vec<String>>,
    /// Tabs closed by the user that still run on the shared tmux server.
    pub hidden_session_slugs: Vec<String>,
    /// Projects whose sessions are opened when the app starts.
    pub autostart: Vec<String>,
    pub tile_accounts: std::collections::BTreeMap<String, String>,
    pub project_accounts: std::collections::BTreeMap<String, String>,
    /// Folders added by hand, listed even when discovery does not find them.
    pub extra_folders: Vec<String>,
    pub notifications: bool,
    /// Color picked by hand per project path (index into the UI palette);
    /// projects not listed get a color derived from their path.
    pub colors: std::collections::BTreeMap<String, u32>,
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
            hidden_session_slugs: Vec::new(),
            autostart: Vec::new(),
            tile_accounts: Default::default(),
            project_accounts: Default::default(),
            extra_folders: Vec::new(),
            notifications: true,
            colors: Default::default(),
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
        }
    }
}

impl Layout {
    /// At least one lane, and no project in two places.
    pub fn normalized(mut self) -> Self {
        if self.lanes.is_empty() {
            self.lanes = vec![Vec::new(); DEFAULT_LANES];
        }
        let mut seen = std::collections::HashSet::new();
        for lane in &mut self.lanes {
            lane.retain(|p| seen.insert(p.clone()));
        }
        let mut seen = std::collections::HashSet::new();
        self.autostart.retain(|p| seen.insert(p.clone()));
        let mut seen = std::collections::HashSet::new();
        self.extra_folders.retain(|p| seen.insert(p.clone()));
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
    if fresh.exists() {
        return Ok(load(&fresh));
    }
    let old = support.join("layout.json");
    let Ok(data) = std::fs::read_to_string(old) else { return Ok(Layout::default()) };
    let Ok(mut layout) = serde_json::from_str::<Layout>(&data) else { return Ok(Layout::default()) };
    layout.keys = layout.keys.into_iter().map(|(id, combo)| {
        let id = match id.as_str() {
            "new" => "newProject",
            "sub" => "second",
            "sessions" => "recent",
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
    let layout = layout.normalized();
    save(&fresh, &layout)?;
    Ok(layout)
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
    ("recent", "⌘S"),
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
            autostart: vec!["/a".into()],
            extra_folders: vec!["/x".into()],
            notifications: false,
            colors: [("/a".to_string(), 3)].into(),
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
}
