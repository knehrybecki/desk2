//! Settings files of agents as files: whether they can be read and written, and the copies that Desk keeps of them.
//! Every message names the agent and the place, because the screen shows many agents at once.
use super::*;

const COPIES: &str = "agent-settings-copies";
/// Copies of one settings file that are kept.
const KEPT: usize = 5;

/// The agent by the name that the person knows.
pub(super) fn label(agent: &str) -> &str {
    match agent {
        "claude" => "Claude",
        "codex" => "Codex",
        "agy" => "Antigravity",
        "opencode" => "OpenCode",
        "mistral-vibe" => "Vibe",
        "grok" => "Grok",
        "gemini" => "Gemini",
        other => other,
    }
}

fn say(text: &str, agent: &str, place: &Path) -> String {
    text.replace("{agent}", label(agent)).replace("{place}", &place.display().to_string())
}

pub(super) fn cannot_write(agent: &str, place: &Path) -> String {
    say(tr!("{agent}: Desk nie może tu nic zapisać ani usunąć: {place}. Sprawdź prawa zapisu i wolne miejsce na dysku.", "{agent}: Desk cannot save or remove anything here: {place}. Check the permission to write and the free space on the disk."), agent, place)
}

/// A link in the place of the file stays a link.
fn real(path: &Path) -> PathBuf { path.canonicalize().unwrap_or_else(|_| path.to_path_buf()) }

/// `write_atomic` puts a new file in the place of the old one, so by itself it does not notice that the old one is
/// read-only. Whoever locked a settings file wants it to stay as it is.
pub(super) fn check_writable(agent: &str, path: &Path) -> Result<(), String> {
    let real = real(path);
    for place in [Some(real.as_path()), real.parent()].into_iter().flatten() {
        let Some(there) = place.ancestors().find(|place| place.exists()) else { continue };
        let closed = there.metadata().map_or(true, |meta| if meta.is_dir() {
            // On Windows this mark of a folder says nothing about writing in it.
            cfg!(unix) && meta.permissions().readonly()
        } else {
            meta.permissions().readonly() || std::fs::OpenOptions::new().write(true).open(there).is_err()
        });
        if closed { return Err(cannot_write(agent, there)); }
    }
    Ok(())
}

fn copies(support: &Path, path: &Path) -> (String, Vec<PathBuf>) {
    let ending = format!("-{:016x}-{}", claude_import::fnv1a_64(normalize_key(path).as_bytes()), real(path).file_name().unwrap_or_default().to_string_lossy());
    let mut found: Vec<PathBuf> = std::fs::read_dir(support.join(COPIES)).into_iter().flatten().flatten().map(|entry| entry.path()).filter(|copy| copy.to_string_lossy().ends_with(&ending)).collect();
    found.sort();
    (ending, found)
}

/// Copies of this settings file. „Undo” does not read them: they are there for a person whose file went wrong.
pub(super) fn copies_of(support: &Path, path: &Path) -> Vec<PathBuf> { copies(support, path).1 }

/// A copy of the file as it is before a change, in the folder of Desk. It can hold keys, so nothing is left beside the file.
pub(super) fn keep_copy(support: &Path, agent: &str, path: &Path) -> Result<(), String> {
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(_) => return Err(cannot_read(agent, path)),
    };
    let (ending, _) = copies(support, path);
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_nanos();
    write_atomic(&support.join(COPIES).join(format!("{now:024}{ending}")), &bytes)
        .map_err(|_| say(tr!("{agent}: nie udało się zrobić kopii ustawień przed zmianą: {place}.", "{agent}: the settings could not be copied before the change: {place}."), agent, path))?;
    for old in copies(support, path).1.iter().rev().skip(KEPT) { let _ = std::fs::remove_file(old); }
    Ok(())
}

pub(super) fn put(agent: &str, path: &Path, bytes: &[u8]) -> Result<(), String> {
    write_atomic(&real(path), bytes).map_err(|_| cannot_write(agent, path))
}

/// The only way in which this screen changes a settings file of an agent.
pub(super) fn save(support: &Path, agent: &str, path: &Path, text: &str) -> Result<(), String> {
    check_writable(agent, path)?;
    keep_copy(support, agent, path)?;
    put(agent, path, text.as_bytes())
}

fn cannot_read(agent: &str, path: &Path) -> String {
    say(tr!("{agent}: Desk nie może odczytać pliku ustawień: {place}.", "{agent}: Desk cannot read the settings file: {place}."), agent, path)
}

fn damaged(agent: &str, path: &Path) -> String {
    say(tr!("{agent}: plik ustawień jest uszkodzony. Desk go nie ruszył, żeby niczego nie stracić: {place}.", "{agent}: the settings file is damaged. Desk left it alone so that nothing is lost: {place}."), agent, path)
}

/// Settings of an agent that Desk cannot use now: they are not read, not changed, and the other agents go on.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Damaged {
    pub agent: String,
    pub why: String,
    pub file: String,
}

fn readable(agent: &str, path: &Path, parses: impl Fn(&Path) -> bool) -> Result<(), Damaged> {
    let why = match std::fs::read_to_string(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) if e.kind() != std::io::ErrorKind::InvalidData => cannot_read(agent, path),
        _ if parses(path) => return Ok(()),
        _ => damaged(agent, path),
    };
    Err(Damaged { agent: agent.into(), why, file: path.display().to_string() })
}

pub(super) fn trouble(support: &Path, home: &Path, agent: &str) -> Result<Option<Damaged>, String> {
    Ok(mcp_entry::files(support, home, agent)?.iter().find_map(|path| readable(agent, path, |path| mcp_entry::opens(path, agent)).err()))
}

/// Before any change for this agent, so that nothing is half done.
pub(super) fn check(support: &Path, home: &Path, agent: &str) -> Result<(), String> {
    match trouble(support, home, agent)? { Some(damaged) => Err(damaged.why), None => Ok(()) }
}

/// Claude is the source of everything on the screen, so without its files there is nothing to compare.
pub(super) fn check_claude(home: &Path) -> Result<(), String> {
    [".claude.json", ".claude/settings.json", ".claude/plugins/installed_plugins.json"].iter()
        .try_for_each(|file| readable("claude", &home.join(file), |path| read_json_object(path).is_ok()))
        .map_err(|damaged| damaged.why)
}
