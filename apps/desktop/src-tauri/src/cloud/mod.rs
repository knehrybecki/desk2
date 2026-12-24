//! Where an agent works: on this computer or in the cloud of its provider.
//!
//! The cloud takes work off the computer, it never adds any: the same account pays
//! for both. So this computer is the default, and Desk picks the cloud only when
//! every condition of `decide` holds.
//!
//! The code of a project leaves the computer only with the owner's consent, given
//! per project and per service and off until then. Consent is changed by the
//! owner's click alone: never expose `Consents::set` to agents (mcp.rs).

pub mod measure;
pub mod runner;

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
    /// Providers verified and registered for live cloud execution. Empty keeps cloud launch UI hidden.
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

    pub fn view(&self, projects: &[PathBuf]) -> View {
        self.view_with_available(projects, BTreeSet::new())
    }

    pub fn view_with_available(&self, projects: &[PathBuf], available: BTreeSet<Service>) -> View {
        let of = |p: &PathBuf| key(p).and_then(|k| self.projects.get(&k)).cloned().unwrap_or_default();
        View {
            auto: self.auto,
            reserve: self.reserve,
            at_once: self.at_once,
            available,
            projects: projects.iter().map(of).collect(),
        }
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
    let budgets: Vec<Budget> = estimates
        .iter()
        .map(|e| Budget { used: e.used, here: e.here, cloud: e.cloud })
        .collect();

    if !available {
        return match wish {
            Wish::Here => Assessment {
                project,
                service,
                wish,
                busy,
                allowed,
                available,
                place: Some(if busy { Place::Queue } else { Place::Here }),
                why: Why::Chosen,
                refused: false,
                budgets: estimates,
            },
            Wish::Cloud => Assessment {
                project,
                service,
                wish,
                busy,
                allowed,
                available,
                place: None,
                why: Why::Unavailable,
                refused: true,
                budgets: estimates,
            },
            Wish::Auto => Assessment {
                project,
                service,
                wish,
                busy,
                allowed,
                available,
                place: Some(if busy { Place::Queue } else { Place::Here }),
                why: Why::Unavailable,
                refused: false,
                budgets: estimates,
            },
        };
    }

    let task = Task { service, busy, needs_computer, budgets, in_cloud };
    match decide(wish, &project, &task, rules) {
        Ok(d) => Assessment {
            project,
            service,
            wish,
            busy,
            allowed,
            available,
            place: Some(d.place),
            why: d.why,
            refused: false,
            budgets: estimates,
        },
        Err(why) => Assessment {
            project,
            service,
            wish,
            busy,
            allowed,
            available,
            place: None,
            why,
            refused: true,
            budgets: estimates,
        },
    }
}

/// Application state for cloud consents, cost measurement, providers, and active runs.
pub struct Runtime {
    pub consents: Mutex<Consents>,
    pub meter: Mutex<measure::Meter>,
    pub store: Mutex<runner::Store>,
    providers: RwLock<BTreeMap<Service, Arc<dyn runner::Provider>>>,
    support: PathBuf,
}

impl Runtime {
    /// Production starts with zero registered cloud providers until live tests pass.
    pub fn load(support: PathBuf) -> Self {
        Self {
            consents: Mutex::new(Consents::load(&file(&support))),
            meter: Mutex::new(measure::Meter::load(&measure::file(&support))),
            store: Mutex::new(runner::Store::default()),
            providers: RwLock::new(BTreeMap::new()),
            support,
        }
    }

    /// Registers a provider implementation (stubs in tests, or verified live providers later).
    pub fn register_provider(&self, provider: Arc<dyn runner::Provider>) {
        self.providers
            .write()
            .unwrap()
            .insert(provider.service(), provider);
    }

    pub fn available(&self) -> BTreeSet<Service> {
        self.providers.read().unwrap().keys().copied().collect()
    }

    pub fn view(&self, projects: &[PathBuf]) -> View {
        let available = self.available();
        self.consents
            .lock()
            .unwrap()
            .view_with_available(projects, available)
    }

    pub fn runs(&self) -> Vec<runner::RunView> {
        self.store.lock().unwrap().views()
    }

    #[allow(clippy::too_many_arguments)]
    pub fn assess_for(
        &self,
        wish: Wish,
        folder: &Path,
        service: Service,
        needs_computer: bool,
        work: &heavy::View,
        windows: &[Window],
    ) -> Assessment {
        let available = self.available();
        let rules = self.consents.lock().unwrap().clone();
        let meter = self.meter.lock().unwrap().clone();
        let in_cloud = self.store.lock().unwrap().active_count();
        assess(
            wish,
            folder,
            service,
            needs_computer,
            work,
            windows,
            &meter,
            in_cloud,
            &rules,
            &available,
        )
    }

    /// Starts a cloud run only when `assess` resolves to `Place::Cloud` and a provider is registered.
    #[allow(clippy::too_many_arguments)]
    pub fn start_run(
        &self,
        wish: Wish,
        folder: &Path,
        service: Service,
        needs_computer: bool,
        work: &heavy::View,
        windows: &[Window],
        task: String,
        model: Option<String>,
        account: Option<String>,
        branch_hint: Option<&str>,
    ) -> Result<runner::RunView, String> {
        let verdict = self.assess_for(wish, folder, service, needs_computer, work, windows);
        if verdict.place != Some(Place::Cloud) {
            return Err(refusal_message(verdict.why));
        }
        let provider = self
            .providers
            .read()
            .unwrap()
            .get(&service)
            .cloned()
            .ok_or_else(|| refusal_message(Why::Unavailable))?;

        let base_branch = crate::git::branch(&verdict.project)
            .ok_or("Ten projekt nie ma jeszcze zatwierdzonej gałęzi git.")?;
        let target_branch = runner::cloud_branch_name(branch_hint.unwrap_or(&task));
        let spec = runner::LaunchSpec {
            project_root: verdict.project.clone(),
            work_dir: folder.to_path_buf(),
            base_branch,
            target_branch,
            service,
            model,
            account,
            task,
        };
        let mut store = self.store.lock().unwrap();
        let id = store.next_id();
        let slug = format!("cloud:{id}");
        let now = runner::unix_now();
        let (handle, state, logs) = match provider.start(&spec) {
            Ok(h) => (
                Some(h),
                runner::RunState::Running,
                vec![format!("Desk: wysłano do chmury ({}).", service.agent_id())],
            ),
            Err(runner::ProviderError::LimitExhausted { resets_at, message }) => (
                None,
                runner::RunState::LimitExhausted {
                    resets_at,
                    message: message.clone(),
                    waiting_resume: false,
                },
                vec![format!("Desk: brak limitu ({message}).")],
            ),
            Err(err) => {
                let retryable = matches!(err, runner::ProviderError::Transient(_));
                (
                    None,
                    runner::RunState::Failed {
                        message: err.to_string(),
                        used_percent: None,
                        attempts: 1,
                        can_retry: retryable,
                    },
                    vec![format!("Desk: błąd uruchamiania w chmurze ({err}).")],
                )
            }
        };
        let rec = runner::RunRecord {
            id: id.clone(),
            slug,
            spec,
            handle,
            why: verdict.why,
            started_at: now,
            attempts: 1,
            used_percent: None,
            before_usage: windows.to_vec(),
            state,
            logs,
        };
        let view = rec.view(now);
        store.insert(rec);
        Ok(view)
    }

    /// Polls a running cloud task, importing its branch on completion or handling retries and limits.
    pub fn poll_run(&self, id: &str, current_usage: &[Window]) -> Result<runner::RunView, String> {
        let (service, handle, spec, before_usage, attempts) = {
            let store = self.store.lock().unwrap();
            let rec = store.get(id).ok_or("Nie ma takiego zadania w chmurze.")?;
            if !rec.is_running() {
                return Ok(rec.view(runner::unix_now()));
            }
            let Some(handle) = rec.handle.clone() else {
                return Ok(rec.view(runner::unix_now()));
            };
            (rec.spec.service, handle, rec.spec.clone(), rec.before_usage.clone(), rec.attempts)
        };
        let provider = self
            .providers
            .read()
            .unwrap()
            .get(&service)
            .cloned()
            .ok_or_else(|| refusal_message(Why::Unavailable))?;

        let update = provider.poll(&handle);
        match update {
            runner::ProviderUpdate::Running { used_percent, log_line } => {
                let mut store = self.store.lock().unwrap();
                let rec = store.get_mut(id).ok_or("Nie ma takiego zadania w chmurze.")?;
                if used_percent.is_some() {
                    rec.used_percent = used_percent;
                }
                if let Some(line) = log_line {
                    rec.logs.push(line);
                }
                Ok(rec.view(runner::unix_now()))
            }
            runner::ProviderUpdate::Completed { artifact, summary, used_percent } => {
                let stats = runner::receive_branch(
                    &spec.project_root,
                    &spec.base_branch,
                    &spec.target_branch,
                    &artifact,
                )?;
                let measured = {
                    let mut meter = self.meter.lock().unwrap();
                    let delta = meter.record_delta(service, true, &before_usage, current_usage);
                    let _ = meter.save(&measure::file(&self.support));
                    delta
                };
                let mut store = self.store.lock().unwrap();
                let rec = store.get_mut(id).ok_or("Nie ma takiego zadania w chmurze.")?;
                rec.used_percent = measured.or(used_percent).or(rec.used_percent);
                rec.handle = None;
                rec.logs.push(format!(
                    "Desk: wynik pobrany jako gałąź {}. Maszyna w chmurze zamknięta.",
                    stats.branch
                ));
                rec.state = runner::RunState::ReadyToMerge {
                    branch: stats.branch,
                    files: stats.files,
                    insertions: stats.insertions,
                    deletions: stats.deletions,
                    summary,
                };
                Ok(rec.view(runner::unix_now()))
            }
            runner::ProviderUpdate::Failed { message, used_percent, retryable } => {
                // Retry automatically at most once when the error is transient.
                if retryable && attempts < runner::MAX_AUTO_ATTEMPTS {
                    let next_attempt = attempts + 1;
                    match provider.start(&spec) {
                        Ok(next_handle) => {
                            let mut store = self.store.lock().unwrap();
                            let rec = store.get_mut(id).ok_or("Nie ma takiego zadania w chmurze.")?;
                            rec.attempts = next_attempt;
                            rec.handle = Some(next_handle);
                            if used_percent.is_some() {
                                rec.used_percent = used_percent;
                            }
                            rec.logs.push(format!(
                                "Desk: błąd ({message}), ponawiam raz automatycznie (próba {next_attempt})."
                            ));
                            return Ok(rec.view(runner::unix_now()));
                        }
                        Err(err) => {
                            let mut store = self.store.lock().unwrap();
                            let rec = store.get_mut(id).ok_or("Nie ma takiego zadania w chmurze.")?;
                            rec.attempts = next_attempt;
                            rec.handle = None;
                            rec.used_percent = used_percent.or(rec.used_percent);
                            rec.logs.push(format!(
                                "Desk: druga próba też się nie udała ({err}). Kończę, żeby nie zużywać limitu."
                            ));
                            rec.state = runner::RunState::Failed {
                                message: err.to_string(),
                                used_percent: rec.used_percent,
                                attempts: next_attempt,
                                can_retry: true,
                            };
                            return Ok(rec.view(runner::unix_now()));
                        }
                    }
                }
                let mut store = self.store.lock().unwrap();
                let rec = store.get_mut(id).ok_or("Nie ma takiego zadania w chmurze.")?;
                rec.handle = None;
                rec.used_percent = used_percent.or(rec.used_percent);
                rec.logs.push(if attempts >= runner::MAX_AUTO_ATTEMPTS {
                    format!("Desk: druga próba też się nie udała ({message}). Kończę, żeby nie zużywać limitu.")
                } else {
                    format!("Desk: zadanie w chmurze się nie udało ({message}).")
                });
                rec.state = runner::RunState::Failed {
                    message,
                    used_percent: rec.used_percent,
                    attempts,
                    can_retry: true,
                };
                Ok(rec.view(runner::unix_now()))
            }
            runner::ProviderUpdate::LimitExhausted { resets_at, message } => {
                let mut store = self.store.lock().unwrap();
                let rec = store.get_mut(id).ok_or("Nie ma takiego zadania w chmurze.")?;
                rec.handle = None;
                rec.logs.push(format!("Desk: brak limitu ({message}). Zadanie stoi."));
                rec.state = runner::RunState::LimitExhausted {
                    resets_at,
                    message,
                    waiting_resume: false,
                };
                Ok(rec.view(runner::unix_now()))
            }
        }
    }

    /// Owner actions on a cloud run: merge, discard, retry, move to this Mac, wait for reset, or close.
    pub fn act(
        &self,
        id: &str,
        action: runner::Action,
        current_usage: &[Window],
    ) -> Result<runner::RunView, String> {
        let (spec, handle, state) = {
            let store = self.store.lock().unwrap();
            let rec = store.get(id).ok_or("Nie ma takiego zadania w chmurze.")?;
            (rec.spec.clone(), rec.handle.clone(), rec.state.clone())
        };
        let provider = self.providers.read().unwrap().get(&spec.service).cloned();

        match action {
            runner::Action::Merge => {
                let branch = match &state {
                    runner::RunState::ReadyToMerge { branch, .. } => branch.clone(),
                    _ => return Err("Wynik nie czeka na scalenie.".into()),
                };
                runner::merge_branch(&spec.project_root, &branch, &spec.base_branch)?;
                let mut store = self.store.lock().unwrap();
                let rec = store.get_mut(id).ok_or("Nie ma takiego zadania w chmurze.")?;
                rec.logs.push(format!("✓ Scalone do {}.", spec.base_branch));
                rec.state = runner::RunState::Merged { branch };
                Ok(rec.view(runner::unix_now()))
            }
            runner::Action::Discard => {
                let branch = match &state {
                    runner::RunState::ReadyToMerge { branch, .. } => branch.clone(),
                    _ => return Err("Brak gałęzi wyniku do odrzucenia.".into()),
                };
                runner::discard_branch(&spec.project_root, &branch)?;
                let mut store = self.store.lock().unwrap();
                let rec = store.get_mut(id).ok_or("Nie ma takiego zadania w chmurze.")?;
                rec.logs.push("Desk: wynik odrzucony. Gałąź główna bez zmian.".into());
                rec.state = runner::RunState::Discarded { branch };
                Ok(rec.view(runner::unix_now()))
            }
            runner::Action::Retry => {
                let provider = provider.ok_or_else(|| refusal_message(Why::Unavailable))?;
                let rules = self.consents.lock().unwrap().clone();
                if !rules.allows(&spec.project_root, spec.service) {
                    return Err(refusal_message(Why::NoConsent));
                }
                let next_handle = provider.start(&spec).map_err(|e| e.to_string())?;
                let mut store = self.store.lock().unwrap();
                let rec = store.get_mut(id).ok_or("Nie ma takiego zadania w chmurze.")?;
                rec.attempts = rec.attempts.saturating_add(1);
                rec.handle = Some(next_handle);
                rec.before_usage = current_usage.to_vec();
                rec.state = runner::RunState::Running;
                rec.logs.push("Desk: ponawiam zadanie w chmurze.".into());
                Ok(rec.view(runner::unix_now()))
            }
            runner::Action::MoveLocal => {
                if let (Some(p), Some(h)) = (provider.as_ref(), handle.as_ref()) {
                    let _ = p.cancel(h);
                }
                let mut store = self.store.lock().unwrap();
                let rec = store.get_mut(id).ok_or("Nie ma takiego zadania w chmurze.")?;
                rec.handle = None;
                rec.state = runner::RunState::MovedLocal { branch: spec.base_branch.clone() };
                rec.logs.push("Desk: sesja przeniesiona na tego Maca. Agent w chmurze zatrzymany.".into());
                Ok(rec.view(runner::unix_now()))
            }
            runner::Action::WaitResume => {
                let mut store = self.store.lock().unwrap();
                let rec = store.get_mut(id).ok_or("Nie ma takiego zadania w chmurze.")?;
                match &mut rec.state {
                    runner::RunState::LimitExhausted { waiting_resume, .. } => {
                        *waiting_resume = true;
                        rec.logs.push("Desk: zadanie poczeka na odnowienie limitu.".into());
                    }
                    _ => return Err("Zadanie nie czeka na odnowienie limitu.".into()),
                }
                Ok(rec.view(runner::unix_now()))
            }
            runner::Action::Close => {
                if let (Some(p), Some(h)) = (provider.as_ref(), handle.as_ref()) {
                    let _ = p.cancel(h);
                }
                let mut store = self.store.lock().unwrap();
                let rec = store.get_mut(id).ok_or("Nie ma takiego zadania w chmurze.")?;
                rec.handle = None;
                rec.state = runner::RunState::Cancelled;
                rec.logs.push("Desk: zadanie zamknięte.".into());
                Ok(rec.view(runner::unix_now()))
            }
        }
    }
}

pub fn refusal_message(why: Why) -> String {
    match why {
        Why::NoConsent => "Ten projekt nie ma zgody na chmurę, więc kod nie wychodzi z tego Maca.".into(),
        Why::NeedsComputer => "Tego zadania nie da się zrobić w chmurze — wymaga tego Maca.".into(),
        Why::Unavailable => "Żaden dostawca w chmurze nie jest jeszcze gotowy.".into(),
        Why::AutoOff => "Wysyłanie do chmury jest wyłączone w Opcjach.".into(),
        Why::CloudFull => "Osiągnięto limit jednoczesnych zadań w chmurze.".into(),
        Why::NotMeasured => "Nie zmierzono jeszcze zużycia limitu dla tego dostawcy.".into(),
        Why::CostsMore => "Chmura zużywa wyraźnie więcej limitu niż ten Mac.".into(),
        Why::LittleLeft => "Zostało za mało zapasu limitu konta.".into(),
        Why::Free => "Mac ma wolne miejsce, więc chmura nie jest potrzebna.".into(),
        Why::Chosen | Why::Relief => "Zadanie może ruszyć w chmurze.".into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use runner::stub::StubProvider;
    use runner::{Action, BranchArtifact, ProviderError, ProviderUpdate, RunState};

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

    fn work_view(full: Vec<heavy::Kind>) -> heavy::View {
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

    fn init_repo(dir: &Path) {
        let run = |args: &[&str]| {
            let out = std::process::Command::new("git")
                .arg("-C")
                .arg(dir)
                .args(args)
                .output()
                .unwrap();
            assert!(out.status.success(), "{args:?}: {}", String::from_utf8_lossy(&out.stderr));
        };
        run(&["init", "-q", "-b", "main"]);
        std::fs::write(dir.join("cart.txt"), "discount = 2x\n").unwrap();
        run(&["add", "."]);
        run(&["-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "-qm", "init"]);
    }

    fn sample_patch() -> String {
        concat!(
            "diff --git a/cart.txt b/cart.txt\n",
            "--- a/cart.txt\n",
            "+++ b/cart.txt\n",
            "@@ -1 +1 @@\n",
            "-discount = 2x\n",
            "+discount = 1x\n",
        )
        .into()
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

    #[test]
    fn assess_resolves_worktree_to_main_project_and_uses_heavy_view_and_meter() {
        let tmp = tempfile::tempdir().unwrap();
        let main = tmp.path().join("shop");
        let wt = tmp.path().join("shop-wt");
        std::fs::create_dir_all(&main).unwrap();
        init_repo(&main);
        let status = std::process::Command::new("git")
            .arg("-C")
            .arg(&main)
            .args(["worktree", "add", "-b", "feat/cart", wt.to_str().unwrap()])
            .output()
            .unwrap();
        assert!(status.status.success());

        let rules = allowed(&main);
        let mut meter = measure::Meter::default();
        meter.record_sample(Service::Claude, "5h", false, 10.0);
        meter.record_sample(Service::Claude, "5h", true, 11.0);
        let windows = vec![Window { label: "5h".into(), used_percent: 42.0, resets_at: 5000, group: None }];
        let avail = BTreeSet::from([Service::Claude]);

        // Worktree gets main project's consent; busy comes from heavy::View.full.
        let busy_eval = assess(
            Wish::Auto,
            &wt,
            Service::Claude,
            false,
            &work_view(vec![heavy::Kind::Test]),
            &windows,
            &meter,
            0,
            &rules,
            &avail,
        );
        assert_eq!(busy_eval.project, main.canonicalize().unwrap());
        assert_eq!(busy_eval.place, Some(Place::Cloud));
        assert_eq!(busy_eval.why, Why::Relief);

        let calm_eval = assess(
            Wish::Auto,
            &wt,
            Service::Claude,
            false,
            &work_view(vec![]),
            &windows,
            &meter,
            0,
            &rules,
            &avail,
        );
        assert_eq!(calm_eval.place, Some(Place::Here));
        assert_eq!(calm_eval.why, Why::Free);

        // Without any registered provider, cloud launch stays disabled/refused safely.
        let unavail = assess(
            Wish::Cloud,
            &wt,
            Service::Claude,
            false,
            &work_view(vec![heavy::Kind::Test]),
            &windows,
            &meter,
            0,
            &rules,
            &BTreeSet::new(),
        );
        assert!(unavail.refused);
        assert_eq!(unavail.why, Why::Unavailable);
    }

    #[test]
    fn stub_provider_full_lifecycle_branch_merge_and_discard() {
        let tmp = tempfile::tempdir().unwrap();
        let repo = tmp.path().join("shop");
        let support = tmp.path().join("support");
        std::fs::create_dir_all(&repo).unwrap();
        std::fs::create_dir_all(&support).unwrap();
        init_repo(&repo);

        let rt = Runtime::load(support.clone());
        assert!(rt.available().is_empty());

        let stub = Arc::new(StubProvider::new(Service::Claude));
        rt.register_provider(stub.clone());
        change(&rt.consents, &file(&support), |c| {
            c.set(&repo, BTreeSet::from([Service::Claude]))
        })
        .unwrap();

        let before = vec![Window { label: "5h".into(), used_percent: 30.0, resets_at: 8000, group: None }];
        let after = vec![Window { label: "5h".into(), used_percent: 41.0, resets_at: 8000, group: None }];
        let busy = work_view(vec![heavy::Kind::Test]);

        // Unmeasured cost keeps Auto local, but explicit Wish::Cloud works with consent.
        let started = rt
            .start_run(
                Wish::Cloud,
                &repo,
                Service::Claude,
                false,
                &busy,
                &before,
                "Testy koszyka".into(),
                Some("sonnet".into()),
                None,
                Some("testy-koszyka"),
            )
            .unwrap();
        assert_eq!(started.state, RunState::Running);
        assert_eq!(started.target_branch, "chmura/testy-koszyka");
        assert_eq!(rt.store.lock().unwrap().active_count(), 1);

        stub.push_update(ProviderUpdate::Completed {
            artifact: BranchArtifact::Patch {
                diff: sample_patch(),
                commit_message: "fix cart discount".into(),
            },
            summary: "Rabat liczył się dwa razy. 63 testy przechodzą.".into(),
            used_percent: Some(11.0),
        });
        let ready = rt.poll_run(&started.id, &after).unwrap();
        assert_eq!(
            ready.state,
            RunState::ReadyToMerge {
                branch: "chmura/testy-koszyka".into(),
                files: 1,
                insertions: 1,
                deletions: 1,
                summary: "Rabat liczył się dwa razy. 63 testy przechodzą.".into(),
            }
        );
        // Main branch is still untouched until owner merges!
        assert_eq!(std::fs::read_to_string(repo.join("cart.txt")).unwrap(), "discount = 2x\n");
        // Usage cost delta was measured and saved for future `decide` calls.
        assert_eq!(rt.meter.lock().unwrap().estimate(Service::Claude, "5h", true), Some(11.0));

        // Merge into main.
        let merged = rt.act(&started.id, Action::Merge, &after).unwrap();
        assert_eq!(merged.state, RunState::Merged { branch: "chmura/testy-koszyka".into() });
        assert_eq!(std::fs::read_to_string(repo.join("cart.txt")).unwrap(), "discount = 1x\n");

        // Second run: discard keeps main clean and deletes temporary cloud branch.
        let second = rt
            .start_run(
                Wish::Cloud,
                &repo,
                Service::Claude,
                false,
                &busy,
                &after,
                "Druga próba".into(),
                None,
                None,
                Some("druga-proba"),
            )
            .unwrap();
        stub.push_update(ProviderUpdate::Completed {
            artifact: BranchArtifact::Patch { diff: String::new(), commit_message: "noop".into() },
            summary: "Nic nie zmieniono.".into(),
            used_percent: Some(1.0),
        });
        rt.poll_run(&second.id, &after).unwrap();
        let discarded = rt.act(&second.id, Action::Discard, &after).unwrap();
        assert_eq!(discarded.state, RunState::Discarded { branch: "chmura/druga-proba".into() });
        assert!(!crate::git::branches(&repo).unwrap().contains(&"chmura/druga-proba".to_string()));
    }

    #[test]
    fn stub_provider_retries_at_most_once_and_handles_limit_and_move_local() {
        let tmp = tempfile::tempdir().unwrap();
        let repo = tmp.path().join("shop");
        let support = tmp.path().join("support");
        std::fs::create_dir_all(&repo).unwrap();
        std::fs::create_dir_all(&support).unwrap();
        init_repo(&repo);

        let rt = Runtime::load(support.clone());
        let stub = Arc::new(StubProvider::new(Service::Claude));
        rt.register_provider(stub.clone());
        change(&rt.consents, &file(&support), |c| {
            c.set(&repo, BTreeSet::from([Service::Claude]))
        })
        .unwrap();

        let busy = work_view(vec![heavy::Kind::Build]);
        let run = rt
            .start_run(Wish::Cloud, &repo, Service::Claude, false, &busy, &[], "Testy".into(), None, None, None)
            .unwrap();

        // First transient failure → automatic single retry.
        stub.push_update(ProviderUpdate::Failed {
            message: "brak odpowiedzi serwera".into(),
            used_percent: Some(2.0),
            retryable: true,
        });
        let retried = rt.poll_run(&run.id, &[]).unwrap();
        assert_eq!(retried.state, RunState::Running);
        assert_eq!(retried.attempts, 2);

        // Second failure → stops cleanly into Failed without a 3rd attempt.
        stub.push_update(ProviderUpdate::Failed {
            message: "brak odpowiedzi serwera".into(),
            used_percent: Some(2.0),
            retryable: true,
        });
        let failed = rt.poll_run(&run.id, &[]).unwrap();
        assert!(matches!(failed.state, RunState::Failed { attempts: 2, can_retry: true, .. }));
        assert_eq!(stub.started_specs.lock().unwrap().len(), 2);

        // Limit exhausted → stops without retrying, supports WaitResume.
        let run2 = rt
            .start_run(Wish::Cloud, &repo, Service::Claude, false, &busy, &[], "Przegląd".into(), None, None, None)
            .unwrap();
        stub.push_update(ProviderUpdate::LimitExhausted {
            resets_at: Some(1_900_000_000),
            message: "limit 5h wyczerpany".into(),
        });
        let limited = rt.poll_run(&run2.id, &[]).unwrap();
        assert_eq!(
            limited.state,
            RunState::LimitExhausted {
                resets_at: Some(1_900_000_000),
                message: "limit 5h wyczerpany".into(),
                waiting_resume: false,
            }
        );
        let waiting = rt.act(&run2.id, Action::WaitResume, &[]).unwrap();
        assert_eq!(
            waiting.state,
            RunState::LimitExhausted {
                resets_at: Some(1_900_000_000),
                message: "limit 5h wyczerpany".into(),
                waiting_resume: true,
            }
        );

        // MoveLocal cancels remote handle.
        let run3 = rt
            .start_run(Wish::Cloud, &repo, Service::Claude, false, &busy, &[], "Kasa".into(), None, None, None)
            .unwrap();
        let moved = rt.act(&run3.id, Action::MoveLocal, &[]).unwrap();
        assert_eq!(moved.state, RunState::MovedLocal { branch: "main".into() });
        assert_eq!(stub.cancelled.lock().unwrap().len(), 1);
    }

    #[test]
    fn start_error_variants_are_captured_cleanly() {
        let tmp = tempfile::tempdir().unwrap();
        let repo = tmp.path().join("shop");
        let support = tmp.path().join("support");
        std::fs::create_dir_all(&repo).unwrap();
        std::fs::create_dir_all(&support).unwrap();
        init_repo(&repo);

        let rt = Runtime::load(support.clone());
        let stub = Arc::new(StubProvider::new(Service::Codex));
        stub.push_start(Err(ProviderError::LimitExhausted {
            resets_at: Some(1_900_000_500),
            message: "limit tygodnia wyczerpany".into(),
        }));
        rt.register_provider(stub);
        change(&rt.consents, &file(&support), |c| {
            c.set(&repo, BTreeSet::from([Service::Codex]))
        })
        .unwrap();

        let run = rt
            .start_run(
                Wish::Cloud,
                &repo,
                Service::Codex,
                false,
                &work_view(vec![heavy::Kind::Test]),
                &[],
                "Przegląd płatności".into(),
                None,
                None,
                None,
            )
            .unwrap();
        assert!(matches!(run.state, RunState::LimitExhausted { resets_at: Some(1_900_000_500), .. }));
    }
}
