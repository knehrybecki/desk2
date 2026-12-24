//! Where an agent works: on this computer or in the cloud of its provider.
//!
//! The cloud takes work off the computer, it never adds any: the same account pays
//! for both. So this computer is the default, and Desk picks the cloud only when
//! every condition of `decide` holds.
//!
//! The code of a project leaves the computer only with the owner's consent, given
//! per project and per service and off until then. Consent is changed by the
//! owner's click alone: never expose `Consents::set` to agents (mcp.rs).

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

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

/// The owner's settings, in `cloud.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Consents {
    /// Desk may pick the cloud by itself when the computer is busy.
    pub auto: bool,
    pub reserve: u8,
    pub at_once: u8,
    /// The folder of a project and the services that may get its code.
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

/// The rules and the services each of the asked projects allows, in the same order.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub auto: bool,
    pub reserve: u8,
    pub at_once: u8,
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

    pub fn view(&self, projects: &[PathBuf]) -> View {
        let of = |p: &PathBuf| key(p).and_then(|k| self.projects.get(&k)).cloned().unwrap_or_default();
        View { auto: self.auto, reserve: self.reserve, at_once: self.at_once, projects: projects.iter().map(of).collect() }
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
        let k = key(project).ok_or("Nie ma folderu tego projektu.")?;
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

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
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
    /// The one reason for the cloud: busy here, suited, allowed, with limit to spare.
    Relief,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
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
        let view = kept.lock().unwrap().view(&[dir.path().join("gone"), dir.path().to_path_buf()]);
        assert_eq!(view.projects, [BTreeSet::new(), BTreeSet::from([Service::Codex])]);
        assert_eq!(Consents::load(&file(dir.path())), *kept.lock().unwrap());
    }

    #[test]
    fn a_missing_or_broken_file_allows_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("cloud.json");
        assert_eq!(Consents::load(&file), Consents::default());
        std::fs::write(&file, "{ broken").unwrap();
        assert_eq!(Consents::load(&file), Consents::default());
        std::fs::write(&file, r#"{"reserve":0,"atOnce":99}"#).unwrap();
        let c = Consents::load(&file);
        assert_eq!((c.reserve, c.at_once), (10, 8));
    }
}
