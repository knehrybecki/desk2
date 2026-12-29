//! Noticing that Claude has something new, without reading the disk again and again. A look compares the dates of a few
//! files. Nothing is opened until one of them changes, and `~/.claude.json`, which Claude itself writes all the time,
//! counts only when the servers in it are other ones. A watch of the system would not be cheaper: that file lies straight
//! in the home folder, so Desk would wake up for every change in it.
use super::*;
use std::time::{Duration, Instant, SystemTime};

const EVERY: Duration = Duration::from_secs(30);
/// A folder that is just being copied gets the time to be whole.
const SETTLE: Duration = Duration::from_secs(3);
/// Looks between two searches for a newly installed agent.
const AGENTS_EVERY: u32 = 10;
const LONGEST: Duration = Duration::from_secs(3600);

type Dates = BTreeMap<PathBuf, Option<(SystemTime, u64)>>;

fn date(path: &Path) -> Option<(SystemTime, u64)> {
    let meta = path.metadata().ok()?;
    Some((meta.modified().ok()?, meta.len()))
}

fn inside(dir: &Path) -> impl Iterator<Item = PathBuf> {
    std::fs::read_dir(dir).into_iter().flatten().flatten().map(|entry| entry.path())
}

fn dates(support: &Path, home: &Path) -> Dates {
    let claude = home.join(".claude");
    let mut paths = vec![
        home.join(".claude.json"), claude.join("settings.json"), claude.join("plugins/installed_plugins.json"), claude.join("skills"),
        support.join("skills-hub.json"), support.join("accounts.json"),
    ];
    paths.extend(inside(&claude.join("plugins/synced")).map(|account| account.join("manifest.json")));
    for skill in inside(&claude.join("skills")) {
        // Where others have a copy and not a link, the files beside it count too.
        if cfg!(windows) { paths.extend(inside(&skill)); }
        paths.push(skill.join("SKILL.md"));
    }
    paths.into_iter().map(|path| { let date = date(&path); (path, date) }).collect()
}

/// A mark of the servers in the settings of Claude; nothing when the file cannot be read.
fn servers(home: &Path) -> Option<u64> {
    let root = read_json_object(&home.join(".claude.json")).ok()?;
    Some(claude_import::fnv1a_64(root.get("mcpServers").map(Value::to_string).unwrap_or_default().as_bytes()))
}

#[derive(Clone, Copy, PartialEq)]
enum Mode {
    /// Turned off, or the person said „not now”: not even the dates are looked at.
    Rest,
    /// Only the window has to know, so that it can ask.
    Ask,
    Keep,
}

pub(super) struct Watch {
    support: PathBuf,
    home: PathBuf,
    find: fn() -> Vec<&'static str>,
    mode: Mode,
    state: Option<(SystemTime, u64)>,
    dates: Dates,
    servers: Option<u64>,
    here: Vec<&'static str>,
    looks: u32,
    failed: u32,
    again: Option<Instant>,
}

impl Watch {
    pub fn new(support: PathBuf, home: PathBuf, find: fn() -> Vec<&'static str>) -> Self {
        Self { support, home, find, mode: Mode::Rest, state: None, dates: Dates::new(), servers: None, here: vec![], looks: 0, failed: 0, again: None }
    }

    /// The first look, on the start of Desk. Whether the window has something to show.
    pub fn start(&mut self, now: Instant) -> bool {
        self.read_mode();
        self.here = (self.find)();
        self.dates = dates(&self.support, &self.home);
        self.servers = servers(&self.home);
        self.work(now)
    }

    fn read_mode(&mut self) {
        self.state = date(&self.support.join(STATE));
        self.mode = match State::read(&self.support) {
            Ok(state) if state.same.is_some() => Mode::Keep,
            Ok(state) if !state.asked && !state.off => Mode::Ask,
            _ => Mode::Rest,
        };
    }

    fn changed(&mut self, now: &Dates) -> bool {
        if *now == self.dates { return false; }
        let file = self.home.join(".claude.json");
        let others = now.len() != self.dates.len() || now.iter().any(|(path, date)| *path != file && self.dates.get(path) != Some(date));
        let last = std::mem::replace(&mut self.servers, servers(&self.home));
        others || self.servers.is_none() || self.servers != last
    }

    pub fn look(&mut self, now: Instant, settle: impl Fn()) -> bool {
        if date(&self.support.join(STATE)) != self.state {
            let was = self.mode;
            self.read_mode();
            // Turned on just now: that click has already done the work.
            if was == Mode::Rest && self.mode != Mode::Rest {
                self.dates = dates(&self.support, &self.home);
                self.servers = servers(&self.home);
            }
        }
        if self.mode == Mode::Rest { return false; }
        self.looks = self.looks.wrapping_add(1);
        let mut other = self.again.is_some_and(|at| now >= at);
        if self.looks.is_multiple_of(AGENTS_EVERY) {
            let here = (self.find)();
            other |= here != self.here;
            self.here = here;
        }
        let mut seen = dates(&self.support, &self.home);
        if self.changed(&seen) {
            other = true;
            settle();
            seen = dates(&self.support, &self.home);
            self.servers = servers(&self.home);
        }
        self.dates = seen;
        other && self.work(now)
    }

    fn work(&mut self, now: Instant) -> bool {
        let done = same::run(&self.support, &self.home, &self.here);
        let again = match &done { Ok(done) => done.again, Err(_) => true };
        if again && self.mode == Mode::Keep {
            // Half a minute, two, eight, half an hour, and then once an hour.
            self.again = Some(now + EVERY.saturating_mul(4u32.saturating_pow(self.failed)).min(LONGEST));
            self.failed = self.failed.saturating_add(1);
        } else {
            (self.again, self.failed) = (None, 0);
        }
        if let Err(why) = &done && self.failed <= 1 { eprintln!("Shared skills: {why}"); }
        self.mode == Mode::Ask || done.is_ok_and(|done| done.news)
    }
}

/// Runs for as long as Desk does. `told`: the window has something to show.
pub(crate) fn watch(support: PathBuf, home: PathBuf, told: impl Fn()) {
    let mut watch = Watch::new(support, home, installed);
    if watch.start(Instant::now()) { told(); }
    loop {
        std::thread::sleep(EVERY);
        if watch.look(Instant::now(), || std::thread::sleep(SETTLE)) { told(); }
    }
}
