//! Bounded audit of actions Desk actually performed on its server inventory.
//! It does not inspect SSH traffic, claim connectivity, or store shell commands.
use serde::{Deserialize, Serialize};
use std::io::Write;
use std::path::Path;
use std::sync::{Mutex, atomic::{AtomicU64, Ordering}};
use crate::servers::ServerInventory;

const KEEP_MS: u64 = 30 * 24 * 60 * 60 * 1000;
const MAX_ENTRIES: usize = 500;
static LOCK: Mutex<()> = Mutex::new(());
static SEQ: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind { Saved, Removed, Scanned, Prepared, Mapped }
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Event {
    pub id: String,
    pub kind: Kind,
    pub host: String,
    pub ts_ms: u64,
    pub count: usize,
}

pub fn read(support: &Path, now: u64) -> Result<Vec<Event>, String> {
    let path = support.join("server-activity.json");
    let file = match std::fs::File::open(&path) {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(_) => return Err("server activity: read failed".into()),
    };
    if file.metadata().map_err(|_| "server activity: metadata failed")?.len() > 2 * 1024 * 1024 {
        return Err("server activity: journal too large".into());
    }
    let mut entries: Vec<Event> = serde_json::from_reader(file).map_err(|_| "server activity: invalid journal")?;
    entries.retain(|e| e.ts_ms <= now && now - e.ts_ms <= KEEP_MS);
    entries.truncate(MAX_ENTRIES);
    Ok(entries)
}

pub fn append(support: &Path, kind: Kind, host: &str, count: usize, now: u64) -> Result<Event, String> {
    if host.len() > 255 || host.chars().any(char::is_control) { return Err("server activity: invalid host".into()); }
    let _guard = LOCK.lock().map_err(|_| "server activity: lock failed")?;
    let mut entries = read(support, now)?;
    let event = Event { id: format!("{now}-{}", SEQ.fetch_add(1, Ordering::Relaxed)), kind, host: host.into(), ts_ms: now, count };
    entries.insert(0, event.clone());
    entries.truncate(MAX_ENTRIES);
    std::fs::create_dir_all(support).map_err(|_| "server activity: create directory failed")?;
    let mut file = tempfile::NamedTempFile::new_in(support).map_err(|_| "server activity: create journal failed")?;
    serde_json::to_writer(&mut file, &entries).map_err(|_| "server activity: write failed")?;
    file.flush().map_err(|_| "server activity: flush failed")?;
    file.as_file().sync_all().map_err(|_| "server activity: sync failed")?;
    file.persist(support.join("server-activity.json")).map_err(|_| "server activity: save failed")?;
    Ok(event)
}

/// Produces events only for actual changed/added/removed records.
pub fn inventory_changes(before: &ServerInventory, after: &ServerInventory) -> Vec<(Kind, String, usize)> {
    let mut events = Vec::new();
    for host in &after.hosts {
        if before.hosts.iter().find(|h| h.alias == host.alias) != Some(host) {
            events.push((Kind::Saved, host.alias.clone(), host.services.len()));
        }
    }
    for host in &before.hosts {
        if !after.hosts.iter().any(|h| h.alias == host.alias) {
            events.push((Kind::Removed, host.alias.clone(), 0));
        }
    }
    events
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn empty_backend_has_no_simulated_events() {
        let dir = tempfile::tempdir().unwrap();
        assert!(read(dir.path(), 42).unwrap().is_empty());
        assert!(!dir.path().join("server-activity.json").exists());
    }
    #[test]
    fn records_only_completed_operations_and_bounds_retention() {
        let dir = tempfile::tempdir().unwrap();
        append(dir.path(), Kind::Prepared, "fixture", 0, 1).unwrap();
        let event = append(dir.path(), Kind::Mapped, "fixture", 3, KEEP_MS + 2).unwrap();
        assert_eq!(read(dir.path(), KEEP_MS + 2).unwrap(), vec![event]);
        assert!(!std::fs::read_to_string(dir.path().join("server-activity.json")).unwrap().contains("ssh "));
    }
    #[test]
    fn inventory_polling_does_not_make_up_changes() {
        let mut a = ServerInventory::default();
        assert!(inventory_changes(&a, &a).is_empty());
        a.hosts = crate::servers::parse_ssh_config("Host fixture\n  HostName fixture.test").hosts;
        assert_eq!(inventory_changes(&ServerInventory::default(), &a), vec![(Kind::Saved, "fixture".into(), 0)]);
        assert!(inventory_changes(&a, &a).is_empty());
        assert_eq!(inventory_changes(&a, &ServerInventory::default()), vec![(Kind::Removed, "fixture".into(), 0)]);
    }
}
