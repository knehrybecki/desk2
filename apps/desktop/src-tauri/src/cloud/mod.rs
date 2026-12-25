//! Where an agent works: on this computer or in the cloud of its provider.
//!
//! The cloud takes work off the computer, it never adds any: the same account pays
//! for both. So this computer is the default, and Desk picks the cloud only when
//! every condition of `decide` holds.
//!
//! The code of a project leaves the computer only with the owner's consent, given
//! per project and per service and off until then. Consent is changed by the
//! owner's click alone: never expose `Consents::set` to agents (mcp.rs).

pub mod claude;
pub mod measure;
pub mod runner;
pub mod runs;

use crate::accounts::AccountUsage;
use crate::heavy;
use crate::usage::Window;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};

/// The cloud may cost this much more of the limit than the same work here.
pub const MOST_EXTRA: f32 = 0.10;
/// % of a limit that stays free after the task.
pub const DEFAULT_RESERVE: u8 = 20;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Service {
    Claude,
    Codex,
    Antigravity,
    /// Test suites without an agent.
    Colab,
}

impl Service {
    pub fn from_agent(agent: &str) -> Option<Self> {
        match agent {
            "claude" => Some(Self::Claude),
            "codex" => Some(Self::Codex),
            "antigravity" | "agy" => Some(Self::Antigravity),
            "colab" => Some(Self::Colab),
            _ => None,
        }
    }

    pub fn agent_id(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
            Self::Antigravity => "antigravity",
            Self::Colab => "colab",
        }
    }

    /// Key used by `accounts::usage` / `usage::usage`.
    pub fn usage_agent(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
            Self::Antigravity => "agy",
            Self::Colab => "colab",
        }
    }
}

/// The owner's settings, in `cloud.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Consents {
    /// Desk may pick the cloud by itself when the computer is busy.
    pub auto: bool,
    pub reserve: u8,
    pub at_once: u8,
    /// The folder of a project and the services that may get its code. Another name than in Desk 2.0.11: a yes
    /// given there did not say yet that Desk will answer the questions of Claude Code, so it does not count.
    #[serde(rename = "consents")]
    projects: BTreeMap<PathBuf, BTreeSet<Service>>,
}

impl Default for Consents {
    fn default() -> Self {
        Self { auto: true, reserve: DEFAULT_RESERVE, at_once: 2, projects: BTreeMap::new() }
    }
}

pub fn file(support: &Path) -> PathBuf {
    support.join("cloud.json")
}

/// Resolves a linked git worktree to the folder of its main project.
pub fn project_root(folder: &Path) -> PathBuf {
    crate::discovery::project_of(folder)
}

/// The rules, ready providers, and the services each of the asked projects allows, in the same order.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub auto: bool,
    pub reserve: u8,
    pub at_once: u8,
    /// Providers that work on this computer now. Empty keeps everything about the cloud hidden.
    pub available: BTreeSet<Service>,
    pub projects: Vec<BTreeSet<Service>>,
}

/// A change counts only once it is on the disk: a consent taken back must not return after a restart.
pub fn change(kept: &Mutex<Consents>, file: &Path, edit: impl FnOnce(&mut Consents) -> Result<(), String>) -> Result<(), String> {
    let mut kept = kept.lock().unwrap();
    let mut next = kept.clone();
    edit(&mut next)?;
    next.save(file)?;
    *kept = next;
    Ok(())
}

/// One folder, one consent, however its path is written. A folder that is not there has none.
fn key(project: &Path) -> Option<PathBuf> {
    project.canonicalize().ok()
}

impl Consents {
    /// A missing or unreadable file means no consent.
    pub fn load(file: &Path) -> Self {
        let mut read: Self = std::fs::read(file).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default();
        read.rules(read.auto, read.reserve, read.at_once);
        read
    }

    pub fn rules(&mut self, auto: bool, reserve: u8, at_once: u8) {
        (self.auto, self.reserve, self.at_once) = (auto, reserve.clamp(10, 50), at_once.clamp(1, 8));
    }

    pub fn view(&self, projects: &[PathBuf], available: BTreeSet<Service>) -> View {
        let of = |p: &PathBuf| key(p).and_then(|k| self.projects.get(&k)).cloned().unwrap_or_default();
        View { auto: self.auto, reserve: self.reserve, at_once: self.at_once, available, projects: projects.iter().map(of).collect() }
    }

    pub fn save(&self, file: &Path) -> Result<(), String> {
        let bytes = serde_json::to_vec_pretty(self).map_err(|e| e.to_string())?;
        crate::accounts::write_atomic(file, &bytes)
    }

    /// Only this very folder: consent for a parent folder says nothing about the projects in it.
    pub fn allows(&self, project: &Path, service: Service) -> bool {
        key(project).and_then(|k| self.projects.get(&k)).is_some_and(|s| s.contains(&service))
    }

    /// The owner's click. An empty list takes the consent back.
    pub fn set(&mut self, project: &Path, services: BTreeSet<Service>) -> Result<(), String> {
        let k = key(project).ok_or_else(|| tr!("Nie ma folderu tego projektu", "The folder of this project does not exist"))?;
        if services.is_empty() {
            self.projects.remove(&k);
        } else {
            self.projects.insert(k, services);
        }
        Ok(())
    }
}

/// One limit of the account (5 hours, a week). All in % of that limit.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Budget {
    pub used: f32,
    /// What such a task takes here and in the cloud. None: never measured.
    pub here: Option<f32>,
    pub cloud: Option<f32>,
}

/// What Desk knows before the session starts.
#[derive(Debug, Clone)]
pub struct Task {
    pub service: Service,
    /// Every place for heavy work on this computer is taken.
    pub busy: bool,
    /// Needs this computer: macOS, an iPhone, windows, the local network, secrets, a local database.
    pub needs_computer: bool,
    /// Empty: the limits are not known.
    pub budgets: Vec<Budget>,
    /// Cloud tasks that run now.
    pub in_cloud: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Why {
    /// The owner chose the place for this session.
    Chosen,
    Free,
    NeedsComputer,
    AutoOff,
    NoConsent,
    NotMeasured,
    CostsMore,
    LittleLeft,
    CloudFull,
    /// No verified provider is ready for this service yet.
    Unavailable,
    /// The one reason for the cloud: busy here, suited, allowed, with limit to spare.
    Relief,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Place {
    Here,
    /// Here, once a place is free.
    Queue,
    Cloud,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Wish {
    Auto,
    Here,
    Cloud,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Decision {
    pub place: Place,
    pub why: Why,
}

/// One account limit window paired with Desk's measured local/cloud cost estimates.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BudgetEstimate {
    pub label: String,
    pub used: f32,
    pub here: Option<f32>,
    pub cloud: Option<f32>,
    pub resets_at: u64,
}

/// Full pre-launch evaluation returned to the UI and used before starting a cloud run.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Assessment {
    pub project: PathBuf,
    pub service: Service,
    pub wish: Wish,
    pub busy: bool,
    pub allowed: bool,
    pub available: bool,
    pub place: Option<Place>,
    pub why: Why,
    pub refused: bool,
    pub budgets: Vec<BudgetEstimate>,
}

/// The place of a new session. Err: the owner asked for the cloud and it cannot be.
pub fn decide(wish: Wish, project: &Path, task: &Task, rules: &Consents) -> Result<Decision, Why> {
    let here = |why| Decision { place: if task.busy { Place::Queue } else { Place::Here }, why };
    let allowed = rules.allows(project, task.service);
    match wish {
        Wish::Here => return Ok(here(Why::Chosen)),
        // The owner may spend the reserve, but not skip the consent.
        Wish::Cloud if task.needs_computer => return Err(Why::NeedsComputer),
        Wish::Cloud if !allowed => return Err(Why::NoConsent),
        Wish::Cloud => return Ok(Decision { place: Place::Cloud, why: Why::Chosen }),
        Wish::Auto => {}
    }
    let stays = if !task.busy {
        Some(Why::Free)
    } else if task.needs_computer {
        Some(Why::NeedsComputer)
    } else if !rules.auto {
        Some(Why::AutoOff)
    } else if !allowed {
        Some(Why::NoConsent)
    } else if task.in_cloud >= rules.at_once as usize {
        Some(Why::CloudFull)
    } else {
        cost(&task.budgets, rules.reserve)
    };
    Ok(stays.map_or(Decision { place: Place::Cloud, why: Why::Relief }, here))
}

/// Why the limits speak against the cloud. Every limit of the account has to agree.
fn cost(budgets: &[Budget], reserve: u8) -> Option<Why> {
    if budgets.is_empty() {
        return Some(Why::NotMeasured);
    }
    let mut little = false;
    for b in budgets {
        let (Some(here), Some(cloud)) = (b.here, b.cloud) else { return Some(Why::NotMeasured) };
        if !(b.used.is_finite() && here.is_finite() && cloud.is_finite()) {
            return Some(Why::NotMeasured);
        }
        // The small addition is for the rounding of f32, not a margin.
        if cloud > here * (1.0 + MOST_EXTRA) + 0.001 {
            return Some(Why::CostsMore);
        }
        little |= b.used + cloud > 100.0 - f32::from(reserve);
    }
    little.then_some(Why::LittleLeft)
}

/// Picks the quota windows for `service` (and optional `account`) from `accounts::usage` readings.
pub fn windows_for(readings: &[AccountUsage], service: Service, account: Option<&str>) -> Vec<Window> {
    let usage_agent = service.usage_agent();
    let agent_id = service.agent_id();
    let matches_agent = |r: &&AccountUsage| r.agent == usage_agent || r.agent == agent_id;
    let found = account
        .and_then(|acc| readings.iter().filter(matches_agent).find(|r| r.account_id == acc))
        .or_else(|| readings.iter().find(matches_agent));
    found.map(|r| r.windows.clone()).unwrap_or_default()
}

/// Evaluates `decide` using `heavy::View.full` (from `fresh = true`), account limits,
/// measured costs, and the main project folder (for worktrees).
#[allow(clippy::too_many_arguments)]
pub fn assess(
    wish: Wish,
    folder: &Path,
    service: Service,
    needs_computer: bool,
    work: &heavy::View,
    windows: &[Window],
    meter: &measure::Meter,
    in_cloud: usize,
    rules: &Consents,
    available_services: &BTreeSet<Service>,
) -> Assessment {
    let project = project_root(folder);
    let busy = !work.full.is_empty();
    let allowed = rules.allows(&project, service);
    let available = available_services.contains(&service);

    let estimates: Vec<BudgetEstimate> = windows
        .iter()
        .map(|w| BudgetEstimate {
            label: w.label.clone(),
            used: w.used_percent as f32,
            here: meter.estimate(service, &w.label, false),
            cloud: meter.estimate(service, &w.label, true),
            resets_at: w.resets_at,
        })
        .collect();
    let budgets = estimates.iter().map(|e| Budget { used: e.used, here: e.here, cloud: e.cloud }).collect();

    let verdict = if available {
        decide(wish, &project, &Task { service, busy, needs_computer, budgets, in_cloud }, rules)
    } else {
        let here = |why| Decision { place: if busy { Place::Queue } else { Place::Here }, why };
        match wish {
            Wish::Here => Ok(here(Why::Chosen)),
            Wish::Auto => Ok(here(Why::Unavailable)),
            Wish::Cloud => Err(Why::Unavailable),
        }
    };
    let (place, why) = match verdict {
        Ok(d) => (Some(d.place), d.why),
        Err(why) => (None, why),
    };
    Assessment { project, service, wish, busy, allowed, available, place, why, refused: place.is_none(), budgets: estimates }
}

/// Application state for cloud consents, cost measurement, providers, and runs. What happens to a run is in `runs`.
pub struct Runtime {
    pub consents: Mutex<Consents>,
    pub meter: Mutex<measure::Meter>,
    pub store: Mutex<runner::Store>,
    providers: RwLock<BTreeMap<Service, Arc<dyn runner::Provider>>>,
    /// The providers that said they would work now.
    ready: RwLock<BTreeSet<Service>>,
    support: PathBuf,
}

impl Runtime {
    /// Without providers: nothing can leave the computer until one is registered and says it is ready.
    pub fn load(support: PathBuf) -> Self {
        Self {
            consents: Mutex::new(Consents::load(&file(&support))),
            meter: Mutex::new(measure::Meter::load(&measure::file(&support))),
            store: Mutex::new(runner::Store::load(support.join("cloud-runs.json"))),
            providers: RwLock::default(),
            ready: RwLock::default(),
            support,
        }
    }

    pub fn register_provider(&self, provider: Arc<dyn runner::Provider>) {
        self.providers.write().unwrap().insert(provider.service(), provider);
    }

    pub fn available(&self) -> BTreeSet<Service> {
        self.ready.read().unwrap().clone()
    }

    pub fn view(&self, projects: &[PathBuf]) -> View {
        self.consents.lock().unwrap().view(projects, self.available())
    }

    pub fn runs(&self) -> Vec<runner::RunView> {
        self.store.lock().unwrap().views()
    }

    pub fn assess_for(&self, wish: Wish, folder: &Path, service: Service, needs_computer: bool, work: &heavy::View, windows: &[Window]) -> Assessment {
        let available = self.available();
        let rules = self.consents.lock().unwrap().clone();
        let meter = self.meter.lock().unwrap().clone();
        let in_cloud = self.store.lock().unwrap().active_count();
        assess(wish, folder, service, needs_computer, work, windows, &meter, in_cloud, &rules, &available)
    }
}

pub fn refusal_message(why: Why) -> String {
    match why {
        Why::NoConsent => tr!("Ten projekt nie ma zgody na chmurę, więc kod nie wychodzi z tego komputera", "This project has no consent for the cloud, so its code stays on this computer"),
        Why::NeedsComputer => tr!("Tego zadania nie da się zrobić w chmurze, bo wymaga tego komputera", "This task cannot be done in the cloud: it needs this computer"),
        Why::Unavailable => tr!("Chmura nie działa teraz na tym komputerze. Sprawdź, czy Claude Code jest zalogowany kontem claude.ai", "The cloud does not work on this computer now. Check that Claude Code is signed in with a claude.ai account"),
        Why::AutoOff => tr!("Wysyłanie do chmury jest wyłączone w Opcjach", "Sending to the cloud is off in Options"),
        Why::CloudFull => tr!("Osiągnięto limit jednoczesnych zadań w chmurze", "The most cloud tasks at once are running"),
        Why::NotMeasured => tr!("Nie zmierzono jeszcze zużycia limitu dla tego dostawcy", "How much of the limit this provider uses is not measured yet"),
        Why::CostsMore => tr!("Chmura zużywa wyraźnie więcej limitu niż ten komputer", "The cloud uses clearly more of the limit than this computer"),
        Why::LittleLeft => tr!("Zostało za mało zapasu limitu konta", "Too little of the account's limit is left"),
        Why::Free => tr!("Komputer ma wolne miejsce, więc chmura nie jest potrzebna", "This computer has room, so the cloud is not needed"),
        Why::Chosen | Why::Relief => tr!("Zadanie może ruszyć w chmurze", "The task can start in the cloud"),
    }
    .into()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn task() -> Task {
        Task {
            service: Service::Claude,
            busy: true,
            needs_computer: false,
            budgets: vec![Budget { used: 42.0, here: Some(10.0), cloud: Some(11.0) }],
            in_cloud: 0,
        }
    }

    fn allowed(dir: &Path) -> Consents {
        let mut c = Consents::default();
        c.set(dir, BTreeSet::from([Service::Claude])).unwrap();
        c
    }

    fn auto(dir: &Path, t: &Task, c: &Consents) -> (Place, Why) {
        let d = decide(Wish::Auto, dir, t, c).unwrap();
        (d.place, d.why)
    }

    pub(super) fn work_view(full: Vec<heavy::Kind>) -> heavy::View {
        heavy::View {
            on: true,
            queue: true,
            compilers: None,
            running: vec![],
            waiting: vec![],
            full,
            power: None,
            slowed: 0,
            you: false,
            lowered: false,
            sees_person: true,
            cpu: Some(80.0),
            memory: None,
            shared: None,
        }
    }

    pub(super) fn run_git(dir: &Path, args: &[&str]) -> String {
        let who = ["-c", "user.name=test", "-c", "user.email=test@example.com"];
        let out = std::process::Command::new("git").arg("-C").arg(dir).args(who).args(args).output().unwrap();
        assert!(out.status.success(), "{args:?}: {}", String::from_utf8_lossy(&out.stderr));
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    }

    pub(super) fn init_repo(dir: &Path) {
        std::fs::create_dir_all(dir).unwrap();
        run_git(dir, &["init", "-q", "-b", "main"]);
        // Git for Windows writes CRLF into the folder unless told otherwise.
        run_git(dir, &["config", "core.autocrlf", "false"]);
        std::fs::write(dir.join("cart.txt"), "discount = 2x\n").unwrap();
        run_git(dir, &["add", "."]);
        run_git(dir, &["commit", "-qm", "init"]);
    }

    #[test]
    fn the_cloud_only_when_everything_agrees() {
        let dir = tempfile::tempdir().unwrap();
        let (p, c) = (dir.path(), allowed(dir.path()));
        assert_eq!(auto(p, &task(), &c), (Place::Cloud, Why::Relief));
        assert_eq!(auto(p, &Task { busy: false, ..task() }, &c), (Place::Here, Why::Free));
        assert_eq!(auto(p, &Task { needs_computer: true, ..task() }, &c), (Place::Queue, Why::NeedsComputer));
        assert_eq!(auto(p, &Task { in_cloud: 2, ..task() }, &c), (Place::Queue, Why::CloudFull));
        assert_eq!(auto(p, &task(), &Consents { auto: false, ..c }), (Place::Queue, Why::AutoOff));
        assert_eq!(auto(p, &task(), &Consents::default()), (Place::Queue, Why::NoConsent));
    }

    #[test]
    fn the_limits_keep_a_reserve_and_a_cap_on_the_extra_cost() {
        let dir = tempfile::tempdir().unwrap();
        let c = allowed(dir.path());
        let with = |budgets| auto(dir.path(), &Task { budgets, ..task() }, &c).1;
        let b = |used, here, cloud| Budget { used, here, cloud };
        assert_eq!(with(vec![b(69.0, Some(10.0), Some(11.0))]), Why::Relief);
        assert_eq!(with(vec![b(70.0, Some(10.0), Some(11.0))]), Why::LittleLeft);
        assert_eq!(with(vec![b(10.0, Some(10.0), Some(12.0))]), Why::CostsMore);
        assert_eq!(with(vec![b(10.0, Some(10.0), None)]), Why::NotMeasured);
        assert_eq!(with(vec![b(f32::NAN, Some(10.0), Some(10.0))]), Why::NotMeasured);
        assert_eq!(with(vec![]), Why::NotMeasured);
        // A week that is nearly gone outweighs five free hours.
        assert_eq!(with(vec![b(5.0, Some(10.0), Some(10.0)), b(97.0, Some(1.0), Some(1.0))]), Why::LittleLeft);
    }

    #[test]
    fn the_owner_chooses_for_one_session_but_not_without_consent() {
        let dir = tempfile::tempdir().unwrap();
        let (p, c) = (dir.path(), allowed(dir.path()));
        let spent = Task { budgets: vec![], ..task() };
        assert_eq!(decide(Wish::Cloud, p, &spent, &c), Ok(Decision { place: Place::Cloud, why: Why::Chosen }));
        assert_eq!(decide(Wish::Here, p, &task(), &c), Ok(Decision { place: Place::Queue, why: Why::Chosen }));
        assert_eq!(decide(Wish::Cloud, p, &task(), &Consents::default()), Err(Why::NoConsent));
        assert_eq!(decide(Wish::Cloud, p, &Task { service: Service::Codex, ..task() }, &c), Err(Why::NoConsent));
        assert_eq!(decide(Wish::Cloud, p, &Task { needs_computer: true, ..task() }, &c), Err(Why::NeedsComputer));
    }

    #[test]
    fn consent_is_for_one_folder_and_survives_a_restart() {
        let dir = tempfile::tempdir().unwrap();
        let (shop, file) = (dir.path().join("shop"), dir.path().join("cloud.json"));
        std::fs::create_dir_all(shop.join("inner")).unwrap();
        let mut c = allowed(&shop);
        c.save(&file).unwrap();
        assert_eq!(Consents::load(&file), c);
        assert!(c.allows(&shop.join("inner/.."), Service::Claude));
        assert!(!c.allows(&shop.join("inner"), Service::Claude));
        assert!(!c.allows(dir.path(), Service::Claude));
        c.set(&shop, BTreeSet::new()).unwrap();
        assert!(!c.allows(&shop, Service::Claude));
        assert!(c.set(&dir.path().join("gone"), BTreeSet::from([Service::Claude])).is_err());
    }

    #[test]
    fn a_change_that_cannot_be_saved_does_not_count() {
        let dir = tempfile::tempdir().unwrap();
        let kept = Mutex::new(Consents::default());
        let yes = |c: &mut Consents| c.set(dir.path(), BTreeSet::from([Service::Codex]));
        std::fs::write(dir.path().join("plain"), "").unwrap();
        assert!(change(&kept, &dir.path().join("plain/cloud.json"), yes).is_err());
        assert!(!kept.lock().unwrap().allows(dir.path(), Service::Codex));
        change(&kept, &file(dir.path()), yes).unwrap();
        let view = kept.lock().unwrap().view(&[dir.path().join("gone"), dir.path().to_path_buf()], BTreeSet::new());
        assert_eq!(view.projects, [BTreeSet::new(), BTreeSet::from([Service::Codex])]);
        assert_eq!(Consents::load(&file(dir.path())), *kept.lock().unwrap());
    }

    #[test]
    fn a_missing_broken_or_older_file_allows_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("cloud.json");
        assert_eq!(Consents::load(&file), Consents::default());
        std::fs::write(&file, "{ broken").unwrap();
        assert_eq!(Consents::load(&file), Consents::default());
        // The rules stay, but a yes from 2.0.11 was for less than what happens now.
        let old = serde_json::json!({"reserve": 0, "atOnce": 99, "projects": {dir.path().to_str().unwrap(): ["claude"]}});
        std::fs::write(&file, old.to_string()).unwrap();
        let c = Consents::load(&file);
        assert_eq!((c.reserve, c.at_once), (10, 8));
        assert!(!c.allows(dir.path(), Service::Claude));
    }

    #[test]
    fn assess_resolves_worktree_to_main_project_and_uses_heavy_view_and_meter() {
        let tmp = tempfile::tempdir().unwrap();
        let (main, wt) = (tmp.path().join("shop"), tmp.path().join("shop-wt"));
        init_repo(&main);
        run_git(&main, &["worktree", "add", "-q", "-b", "feat/cart", wt.to_str().unwrap()]);

        let rules = allowed(&main);
        let mut meter = measure::Meter::default();
        meter.record_sample(Service::Claude, "5h", false, 10.0);
        meter.record_sample(Service::Claude, "5h", true, 11.0);
        let windows = [Window { label: "5h".into(), used_percent: 42.0, resets_at: 5000, group: None }];
        let ready = BTreeSet::from([Service::Claude]);
        let of = |wish, full, ready: &BTreeSet<Service>| assess(wish, &wt, Service::Claude, false, &work_view(full), &windows, &meter, 0, &rules, ready);

        // Worktree gets main project's consent; busy comes from heavy::View.full.
        let busy = of(Wish::Auto, vec![heavy::Kind::Test], &ready);
        assert_eq!(busy.project, crate::discovery::strip_verbatim_on_windows(main.canonicalize().unwrap()));
        assert_eq!((busy.place, busy.why), (Some(Place::Cloud), Why::Relief));
        let calm = of(Wish::Auto, vec![], &ready);
        assert_eq!((calm.place, calm.why), (Some(Place::Here), Why::Free));

        // Without a ready provider the cloud is refused, and nothing picks it.
        let none = of(Wish::Cloud, vec![heavy::Kind::Test], &BTreeSet::new());
        assert!(none.refused);
        assert_eq!(none.why, Why::Unavailable);
        assert_eq!(of(Wish::Auto, vec![heavy::Kind::Test], &BTreeSet::new()).place, Some(Place::Queue));
    }
}
