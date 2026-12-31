//! Multi-page, resumable, live-streaming state-tree mapper (Part A + Part B):
//! - Item 1: Real CDP mouse clicks (`Input.dispatchMouseEvent`) and typing (`Input.insertText`).
//! - Item 2: Definite `dead-click` reporting (covered controls) + separate `suspected_dead_clicks`.
//! - Item 3: Full-page structural layout fingerprinting with single-child wrapper collapse and
//!   set-based repeated-row normalization.
//! - Item 4: Round-robin grouped actions with 2-hit identical-fingerprint group early-stop.
//! - Item 5: Global link deduplication (same href once) and global menu button deduplication
//!   (same outcome from 2 distinct parent states -> skip thereafter).
//! - Item 6: Explicit `skipped` reporting for truncated actions, below-4000px elements, and
//!   unreachable parameterized routes (`[slug]`, `:id`).
//! - Item 7: Accurate Next.js 15 error detection & hidden dev-tool overlays during shots/probe.
//! - Item 9: Records normal-mode JSON API shapes and unanswered requests for safe data modes & AI.
//! - Item 10: Streams `States`, `Views`, `Problems` live in ~200ms batches via `EventBatcher`.
//! - Item 11: Multi-page parallel crawling from the shared CDP browser pool + periodic checkpoints
//!   and `resume_from` support so large projects continue right where the previous run stopped.

use crate::cdp::{CdpBrowser, CdpPage, JsRuntimeError};
use crate::chrome::HeadlessChrome;
use crate::config::FrontConfig;
use crate::coverage::{CoverageBench, CoverageCollector, is_shared_affecting_file};
use crate::discover::{
    concrete_route_matches_dynamic, discover_dynamic_routes, discover_fronts,
    discover_static_routes,
};
use crate::events::{DEFAULT_BATCH_INTERVAL, EventBatcher};
use crate::launch::{RunningServer, classify_startup_error};
use crate::probe::{
    ElementSource, ProbeConfig, build_covered_dead_click_problem, collect_view_probe,
    reconcile_problems, run_probe, view_has_open_problem,
};
use crate::resources::{CancelToken, adaptive_page_concurrency};
use crate::scripts::{DETERMINISM_INIT_JS, INSPECT_STATE_JS, prepare_action_target_js};
use crate::snapshot::{
    capture_dom_snapshot_hash, capture_full_page_shot, state_fingerprint, write_shot_and_prune,
};
use crate::types::{
    FrontDataMode, FrontEvent, FrontMap, FrontPhase, FrontProblem, FrontProject, FrontReason,
    FrontRect, FrontRun, FrontRunScope, FrontShot, FrontSize, FrontSkipped, FrontState, FrontStep,
    FrontStepAct, FrontView, FrontViewStatus, FrontierAction, FrontierNode, MapTiming, SkipWhy,
    StateMeta, SuspectedDeadClick, UnansweredRequest, VariantSpec, ViewBaseline, now_unix_ms,
    stable_state_id,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::{Mutex, RwLock, mpsc};

#[derive(Debug, Clone)]
pub struct MapOptions {
    pub front_dir: Option<String>,
    pub config_path: Option<PathBuf>,
    pub max_states: usize,
    pub max_depth: usize,
    pub timeout: Duration,
    pub step_timeout: Duration,
    pub server_timeout: Duration,
    /// Number of parallel browser pages during mapping (`None` -> adaptive from CPU load).
    pub concurrency: Option<usize>,
    pub probe: ProbeConfig,
    pub run_probe_during_map: bool,
    pub save_screenshots_dir: Option<PathBuf>,
    /// Optional path to periodically checkpoint `FrontMap` (including `pending_frontier`) while mapping.
    pub checkpoint_path: Option<PathBuf>,
    /// Optional previous `FrontMap` to resume from (picks up its `pending_frontier` without recrawling).
    pub resume_from: Option<FrontMap>,
    pub cancel: CancelToken,
}

impl Default for MapOptions {
    fn default() -> Self {
        Self {
            front_dir: None,
            config_path: None,
            max_states: 250,
            max_depth: 4,
            timeout: Duration::from_secs(300),
            step_timeout: Duration::from_secs(8),
            server_timeout: Duration::from_secs(75),
            concurrency: None,
            probe: ProbeConfig::default(),
            run_probe_during_map: true,
            save_screenshots_dir: None,
            checkpoint_path: None,
            resume_from: None,
            cancel: CancelToken::new(),
        }
    }
}

#[derive(Debug, Clone)]
pub struct MapOutcome {
    pub map: FrontMap,
    pub run: FrontRun,
    pub views: Vec<FrontView>,
    pub problems: Vec<FrontProblem>,
    /// Suspicions (`Report.review`) counted and returned separately from `problems`.
    pub review: Vec<FrontProblem>,
    pub review_count: usize,
    pub coverage_bench: CoverageBench,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct InspectedAction {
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

impl From<&InspectedAction> for FrontierAction {
    fn from(a: &InspectedAction) -> Self {
        Self {
            act: a.act.clone(),
            label: a.label.clone(),
            selector: a.selector.clone(),
            slot: a.slot.clone(),
            group_key: a.group_key.clone(),
            href: a.href.clone(),
            value: a.value.clone(),
            is_link: a.is_link,
        }
    }
}

impl From<FrontierAction> for InspectedAction {
    fn from(a: FrontierAction) -> Self {
        Self {
            act: a.act,
            label: a.label,
            selector: a.selector,
            slot: a.slot,
            group_key: a.group_key,
            href: a.href,
            value: a.value,
            is_link: a.is_link,
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct InspectedState {
    pub skeleton: String,
    pub route_key: String,
    pub url: String,
    pub screen: String,
    pub login_detected: bool,
    pub server_error: bool,
    #[serde(default)]
    pub compile_error: Option<String>,
    #[serde(default)]
    pub vite_css: Vec<String>,
    #[serde(default)]
    pub actions: Vec<InspectedAction>,
    #[serde(default)]
    pub truncated_actions: Vec<String>,
    #[serde(default)]
    pub below_fold_actions: Vec<String>,
}

#[derive(Debug, Clone)]
pub enum ActionExecResult {
    /// Action executed via real CDP input.
    Executed {
        skip_dead_check: bool,
        no_effect: bool,
    },
    /// Definite dead-click: click point was covered by an unrelated element (Item 2).
    Covered {
        covered_by: String,
        rect: FrontRect,
        source: Option<ElementSource>,
    },
}

struct QueueNode {
    state_id: String,
    depth: usize,
    actions: Vec<InspectedAction>,
}

enum WorkerMsg {
    Discovered {
        state: FrontState,
        meta: StateMeta,
        view: FrontView,
        baseline: Option<ViewBaseline>,
        findings: Vec<FrontProblem>,
        review_findings: Vec<FrontProblem>,
        observed_shapes: HashMap<String, Value>,
        unanswered: Vec<UnansweredRequest>,
        snapshot_ms: u64,
        screenshot_ms: u64,
        probe_ms: u64,
    },
    CoveredDeadClick {
        problem: FrontProblem,
    },
    SuspectedDeadClick(SuspectedDeadClick),
    Skipped {
        what: String,
        why: SkipWhy,
    },
    Fatal {
        reason: FrontReason,
        log: Option<String>,
    },
    CoverageBench(CoverageBench),
}

struct SharedCrawl {
    queue: VecDeque<QueueNode>,
    seen_fp: HashMap<String, String>,
    states_by_id: HashMap<String, FrontState>,
    meta_by_id: HashMap<String, StateMeta>,
    visited_link_hrefs: HashSet<String>,
    /// Global menu button tracker (Item 5): button slot -> set of distinct parent IDs that gave each target fp.
    global_button_effects: HashMap<String, HashMap<String, HashSet<String>>>,
    global_menu_buttons: HashSet<String>,
    active_workers: usize,
    discovered_count: usize,
    fatal: Option<(FrontReason, Option<String>)>,
}

/// Discover, launch in isolation + OS sandbox, crawl across multiple pages, and build a `FrontMap`.
pub async fn map_project(
    project_root: &Path,
    opts: MapOptions,
    on_event: Option<&mut dyn FnMut(FrontEvent)>,
) -> Result<MapOutcome, String> {
    let total_start = Instant::now();
    let run_id = format!("map-{}", now_unix_ms());
    let started_at = now_unix_ms();

    let disc_start = Instant::now();
    let fronts = discover_fronts(project_root)?;
    let discover_ms = disc_start.elapsed().as_millis() as u64;

    let project = select_front(&fronts, opts.front_dir.as_deref())?;
    let initial_timeout = opts.step_timeout.max(Duration::from_secs(25));

    let mut batcher = EventBatcher::new(run_id.clone(), DEFAULT_BATCH_INTERVAL, on_event);

    let mut run = FrontRun {
        id: run_id.clone(),
        scope: FrontRunScope::Map,
        changed_files: Vec::new(),
        phase: FrontPhase::Starting,
        started_at,
        ms: 0,
        states: 0,
        views: 0,
        checked: 0,
        changed: 0,
        problems: 0,
        reason: None,
        log: None,
        skipped: Vec::new(),
    };
    batcher.emit_run(run.clone());

    let config = Arc::new(FrontConfig::load(
        Path::new(&project.root),
        opts.config_path.as_deref(),
    )?);

    let (mut server, copy_ms, server_start_ms) =
        match RunningServer::start(&project, opts.server_timeout).await {
            Ok(v) => v,
            Err(e) => {
                run.phase = FrontPhase::Failed;
                run.reason = Some(reason_from_startup_error(&e));
                run.log = Some(e.clone());
                run.ms = total_start.elapsed().as_millis() as u64;
                batcher.emit_run(run);
                return Err(e);
            }
        };

    let (chrome, browser_start_ms) = match HeadlessChrome::launch(server.port).await {
        Ok(v) => v,
        Err(e) => {
            run.phase = FrontPhase::Failed;
            run.reason = Some(FrontReason::Browser);
            run.log = Some(e.clone());
            run.ms = total_start.elapsed().as_millis() as u64;
            batcher.emit_run(run);
            return Err(e);
        }
    };
    let cdp = CdpBrowser::connect(&chrome.browser_ws_url).await?;

    let default_variant = VariantSpec {
        size: FrontSize::Desktop,
        theme: project
            .themes
            .first()
            .cloned()
            .unwrap_or_else(|| "light".into()),
        language: project
            .languages
            .first()
            .cloned()
            .unwrap_or_else(|| "en".into()),
        data: FrontDataMode::Normal,
    };

    // Open a multi-page pool from the shared CDP browser (Item 11).
    let page_count = adaptive_page_concurrency(opts.concurrency);
    let mut pages = Vec::with_capacity(page_count);
    for _ in 0..page_count {
        let data_mode = Arc::new(RwLock::new(FrontDataMode::Normal));
        let p = cdp.new_page(server.port, config.clone(), data_mode).await?;
        p.add_init_script(DETERMINISM_INIT_JS).await?;
        let (vw, vh, mobile) = default_variant.size.viewport();
        apply_viewport(&p, vw, vh, mobile).await?;
        let _ = crate::check::apply_variant_pre_nav(&p, &default_variant).await;
        pages.push(p);
    }

    let probe_js = Arc::new(opts.probe.resolve_js(None));

    run.phase = FrontPhase::Mapping;
    batcher.emit_run(run.clone());

    let crawl_start = Instant::now();
    let crawl_deadline = Instant::now() + opts.timeout;

    // Initialize state stores (optionally resuming from a previous checkpointed FrontMap — Item 11!).
    let mut states: Vec<FrontState> = Vec::new();
    let mut meta: BTreeMap<String, StateMeta> = BTreeMap::new();
    let mut baselines: BTreeMap<String, ViewBaseline> = BTreeMap::new();
    let mut views_map: BTreeMap<String, FrontView> = BTreeMap::new();
    let mut problems_store: BTreeMap<String, FrontProblem> = BTreeMap::new();
    let mut review_store: BTreeMap<String, FrontProblem> = BTreeMap::new();
    let mut skipped: Vec<FrontSkipped> = Vec::new();
    let mut skipped_keys: BTreeSet<String> = BTreeSet::new();
    let mut suspected_dead_clicks: Vec<SuspectedDeadClick> = Vec::new();
    let mut unanswered_requests: Vec<UnansweredRequest> = Vec::new();
    let mut observed_api_shapes: BTreeMap<String, Value> = BTreeMap::new();
    let mut seen_fp: HashMap<String, String> = HashMap::new();
    let mut queue: VecDeque<QueueNode> = VecDeque::new();
    let mut visited_link_hrefs: HashSet<String> = HashSet::new();
    let mut snapshot_ms_total = 0u64;
    let mut screenshot_ms_total = 0u64;
    let mut probe_ms_total = 0u64;
    let mut agg_bench = CoverageBench::default();
    let mut fatal_reason: Option<(FrontReason, Option<String>)> = None;

    let resuming = opts.resume_from.is_some();
    if let Some(prev) = opts.resume_from {
        for st in prev.states {
            if let Some(m) = prev.meta.get(&st.id) {
                seen_fp.insert(m.fingerprint.clone(), st.id.clone());
            }
            if st.steps.len() == 1 && st.steps[0].act == FrontStepAct::Open {
                visited_link_hrefs.insert(st.steps[0].target.clone());
            }
            states.push(st);
        }
        meta = prev.meta;
        baselines = prev.baselines;
        views_map = prev.views;
        problems_store = prev.problems;
        review_store = prev.review;
        suspected_dead_clicks = prev.suspected_dead_clicks;
        unanswered_requests = prev.unanswered_requests;
        observed_api_shapes = prev.observed_api_shapes;
        for fnode in prev.pending_frontier {
            queue.push_back(QueueNode {
                state_id: fnode.state_id,
                depth: fnode.depth,
                actions: fnode.actions.into_iter().map(Into::into).collect(),
            });
        }
    }

    let front_abs = if project.dir.is_empty() {
        Path::new(&project.root).to_path_buf()
    } else {
        Path::new(&project.root).join(&project.dir)
    };
    let initial_routes = discover_static_routes(&front_abs);
    let dynamic_routes = discover_dynamic_routes(&front_abs);

    // Phase 1: Seed depth-0 states from statically discovered routes (unless already present from resume).
    let mut seed_coverage = CoverageCollector::new(
        Path::new(&project.root),
        &server.copy_root,
        &project.dir,
        server.port,
    );
    seed_coverage.enable(&pages[0]).await;

    let known_open_routes: BTreeSet<String> = states
        .iter()
        .filter_map(|s| {
            (s.steps.len() == 1 && s.steps[0].act == FrontStepAct::Open)
                .then(|| s.steps[0].target.clone())
        })
        .collect();

    for route in initial_routes {
        if resuming && known_open_routes.contains(&route) {
            continue;
        }
        if opts.cancel.is_cancelled() {
            fatal_reason = Some((opts.cancel.reason(), None));
            record_skip(&mut skipped, &mut skipped_keys, route, SkipWhy::Time);
            continue;
        }
        if !server.alive() {
            fatal_reason = Some((FrontReason::Lost, Some(server.log_tail())));
            break;
        }
        if Instant::now() >= crawl_deadline || states.len() >= opts.max_states {
            if fatal_reason.is_none() {
                fatal_reason = Some((FrontReason::Limit, None));
            }
            record_skip(&mut skipped, &mut skipped_keys, route, SkipWhy::Time);
            continue;
        }

        pages[0].clear_browser_state(&server.base_url).await;
        pages[0].clear_loaded_assets().await;
        let target_url = join_route_url(&server.base_url, &route);
        reset_coverage(&pages[0]).await;
        let _ = pages[0].take_stats().await;
        if navigate_and_settle(&pages[0], &target_url, initial_timeout)
            .await
            .is_err()
        {
            record_skip(&mut skipped, &mut skipped_keys, route, SkipWhy::Unreachable);
            continue;
        }
        let _ = crate::check::apply_variant_post_nav(&pages[0], &default_variant, &config).await;

        let Ok(insp) = inspect_page(&pages[0], initial_timeout).await else {
            record_skip(&mut skipped, &mut skipped_keys, route, SkipWhy::Unreachable);
            continue;
        };
        if let Some(compile_err) = insp.compile_error {
            fatal_reason = Some((FrontReason::Code, Some(compile_err)));
            break;
        }
        if insp.server_error {
            record_skip(&mut skipped, &mut skipped_keys, route, SkipWhy::Server);
            continue;
        }
        if insp.login_detected {
            record_skip(&mut skipped, &mut skipped_keys, route.clone(), SkipWhy::Login);
        }
        for lbl in &insp.truncated_actions {
            record_skip(&mut skipped, &mut skipped_keys, lbl.clone(), SkipWhy::Time);
        }
        for lbl in &insp.below_fold_actions {
            record_skip(
                &mut skipped,
                &mut skipped_keys,
                lbl.clone(),
                SkipWhy::Unreachable,
            );
        }

        visited_link_hrefs.insert(route.clone());
        let fp = state_fingerprint(&insp.route_key, &insp.skeleton);
        if seen_fp.contains_key(&fp) {
            continue;
        }

        let files = seed_coverage
            .collect_state_files(&pages[0], &insp.vite_css)
            .await;
        let steps = vec![FrontStep {
            act: FrontStepAct::Open,
            target: route.clone(),
            value: None,
        }];
        let state_id = stable_state_id(&steps);
        let state = FrontState {
            id: state_id.clone(),
            screen: insp.screen.clone(),
            name: String::new(),
            parent: None,
            steps,
            files,
        };
        let state_meta = StateMeta {
            fingerprint: fp.clone(),
            url: insp.url.clone(),
            selectors: vec![String::new()],
            known_actions: insp.actions.iter().map(|a| a.slot.clone()).collect(),
        };
        seen_fp.insert(fp, state_id.clone());
        meta.insert(state_id.clone(), state_meta);
        states.push(state.clone());

        let (view, baseline_opt, findings, review_findings, shapes, unans, sms, shms, pms) =
            capture_baseline_and_probe_isolated(
                &pages[0],
                server.port,
                Path::new(&project.root),
                &server.copy_root,
                &project.dir,
                &state,
                &default_variant,
                &config,
                &probe_js,
                opts.run_probe_during_map,
                opts.save_screenshots_dir.as_deref(),
            )
            .await;
        snapshot_ms_total += sms;
        screenshot_ms_total += shms;
        probe_ms_total += pms;
        if let Some(b) = baseline_opt {
            baselines.insert(view.id.clone(), b);
        }
        for (k, v) in shapes {
            observed_api_shapes.insert(k, v);
        }
        push_unique_unanswered(&mut unanswered_requests, unans);

        let checked_set: BTreeSet<String> = [view.id.clone()].into_iter().collect();
        let obs_map: BTreeMap<String, Vec<FrontProblem>> =
            [(view.id.clone(), findings)].into_iter().collect();
        let touched = reconcile_problems(&mut problems_store, &checked_set, &obs_map);
        let rev_map: BTreeMap<String, Vec<FrontProblem>> =
            [(view.id.clone(), review_findings)].into_iter().collect();
        reconcile_problems(&mut review_store, &checked_set, &rev_map);

        let mut view = view;
        view.status = if view_has_open_problem(&problems_store, &view.id) {
            FrontViewStatus::Problem
        } else {
            FrontViewStatus::Ok
        };
        views_map.insert(view.id.clone(), view.clone());

        queue.push_back(QueueNode {
            state_id,
            depth: 0,
            actions: insp.actions,
        });

        // Item 10: Stream state, view, and problems live in ~200ms batches!
        batcher.push_state(state);
        batcher.push_view(view);
        batcher.push_problems(
            touched
                .iter()
                .filter_map(|id| problems_store.get(id).cloned()),
        );
    }
    agg_bench.cdp_coverage_ms += seed_coverage.bench.cdp_coverage_ms;
    agg_bench.sourcemap_ms += seed_coverage.bench.sourcemap_ms;
    agg_bench.cdp_samples += seed_coverage.bench.cdp_samples;
    agg_bench.sourcemap_samples += seed_coverage.bench.sourcemap_samples;

    // Phase 2: Multi-page parallel BFS tree exploration (Item 11) with live ~200ms event streaming (Item 10).
    let states_by_id: HashMap<String, FrontState> = states
        .iter()
        .map(|s| (s.id.clone(), s.clone()))
        .collect();
    let shared = Arc::new(Mutex::new(SharedCrawl {
        queue,
        seen_fp,
        states_by_id,
        meta_by_id: meta.iter().map(|(k, v)| (k.clone(), v.clone())).collect(),
        visited_link_hrefs,
        global_button_effects: HashMap::new(),
        global_menu_buttons: HashSet::new(),
        active_workers: 0,
        discovered_count: states.len(),
        fatal: fatal_reason.clone(),
    }));

    let (msg_tx, mut msg_rx) = mpsc::unbounded_channel::<WorkerMsg>();
    let base_url = server.base_url.clone();
    let server_port = server.port;
    let project_root_arc = Arc::new(PathBuf::from(&project.root));
    let copy_root_arc = Arc::new(server.copy_root.clone());
    let front_dir_arc = Arc::new(project.dir.clone());
    let shots_dir_arc = opts.save_screenshots_dir.clone();
    let max_states = opts.max_states;
    let max_depth = opts.max_depth;
    let step_timeout = opts.step_timeout;
    let run_probe_flag = opts.run_probe_during_map;

    let mut worker_handles = Vec::with_capacity(pages.len());
    for page in pages {
        let shared = shared.clone();
        let tx = msg_tx.clone();
        let base_url = base_url.clone();
        let project_root = project_root_arc.clone();
        let copy_root = copy_root_arc.clone();
        let front_dir = front_dir_arc.clone();
        let config = config.clone();
        let variant = default_variant.clone();
        let probe_js = probe_js.clone();
        let shots_dir = shots_dir_arc.clone();
        let cancel = opts.cancel.clone();

        worker_handles.push(tokio::spawn(async move {
            let mut cov = CoverageCollector::new(&project_root, &copy_root, &front_dir, server_port);
            cov.enable(&page).await;
            let mut current_fp: Option<String> = None;

            loop {
                // Pop next BFS node or wait briefly while sibling workers may still push nodes.
                let node_opt = {
                    let mut st = shared.lock().await;
                    if st.fatal.is_some() || cancel.is_cancelled() {
                        None
                    } else if let Some(n) = st.queue.pop_front() {
                        st.active_workers += 1;
                        Some(n)
                    } else if st.active_workers == 0 {
                        None
                    } else {
                        drop(st);
                        tokio::time::sleep(Duration::from_millis(25)).await;
                        continue;
                    }
                };
                let Some(node) = node_opt else { break };

                if Instant::now() >= crawl_deadline {
                    let mut st = shared.lock().await;
                    if st.fatal.is_none() {
                        st.fatal = Some((FrontReason::Limit, None));
                    }
                    // Put node back into queue so checkpoint saves it for resume!
                    st.queue.push_front(node);
                    st.active_workers -= 1;
                    break;
                }
                if node.depth >= max_depth {
                    let mut st = shared.lock().await;
                    if !node.actions.is_empty()
                        && let Some(ps) = st.states_by_id.get(&node.state_id)
                    {
                        let _ = tx.send(WorkerMsg::Skipped {
                            what: ps.screen.clone(),
                            why: SkipWhy::Time,
                        });
                    }
                    st.active_workers -= 1;
                    continue;
                }

                let (parent_state, parent_meta) = {
                    let st = shared.lock().await;
                    (
                        st.states_by_id.get(&node.state_id).cloned(),
                        st.meta_by_id.get(&node.state_id).cloned(),
                    )
                };
                let (Some(parent_state), Some(parent_meta)) = (parent_state, parent_meta) else {
                    shared.lock().await.active_workers -= 1;
                    continue;
                };

                // Item 4: Track outcomes per structural group within this parent state!
                let mut group_outcomes: HashMap<String, Vec<String>> = HashMap::new();
                let mut suppressed_groups: HashSet<String> = HashSet::new();
                let mut remaining_actions: Vec<InspectedAction> = Vec::new();

                for (act_i, action) in node.actions.iter().enumerate() {
                    if cancel.is_cancelled() {
                        let mut st = shared.lock().await;
                        st.fatal = Some((cancel.reason(), None));
                        remaining_actions.extend_from_slice(&node.actions[act_i..]);
                        break;
                    }
                    if Instant::now() >= crawl_deadline {
                        let mut st = shared.lock().await;
                        if st.fatal.is_none() {
                            st.fatal = Some((FrontReason::Limit, None));
                        }
                        remaining_actions.extend_from_slice(&node.actions[act_i..]);
                        break;
                    }
                    {
                        let mut st = shared.lock().await;
                        if st.fatal.is_some() {
                            remaining_actions.extend_from_slice(&node.actions[act_i..]);
                            break;
                        }
                        if st.discovered_count >= max_states {
                            if st.fatal.is_none() {
                                st.fatal = Some((FrontReason::Limit, None));
                            }
                            remaining_actions.extend_from_slice(&node.actions[act_i..]);
                            break;
                        }
                        // Item 5: Same link href checked only ONCE in the whole project!
                        if action.is_link
                            && let Some(ref href) = action.href
                            && !st.visited_link_hrefs.insert(href.clone())
                        {
                            continue;
                        }
                        // Item 5: Button that produced the same outcome from 2 distinct parents is skipped!
                        if !action.is_link && st.global_menu_buttons.contains(&action.slot) {
                            continue;
                        }
                    }

                    // Item 4: If 2 elements from the same repeated group led to the same fingerprint, skip rest of group!
                    if !action.group_key.is_empty() && suppressed_groups.contains(&action.group_key) {
                        continue;
                    }

                    if current_fp.as_deref() != Some(parent_meta.fingerprint.as_str()) {
                        if replay_steps(
                            &page,
                            &base_url,
                            &parent_state.steps,
                            &parent_meta.selectors,
                            step_timeout,
                            &variant,
                            &config,
                        )
                        .await
                        .is_err()
                        {
                            let _ = tx.send(WorkerMsg::Skipped {
                                what: parent_state.screen.clone(),
                                why: SkipWhy::Unreachable,
                            });
                            current_fp = None;
                            break;
                        }
                        current_fp = Some(parent_meta.fingerprint.clone());
                    }

                    let storage_before = read_storage_digest(&page).await;
                    let _ = page.take_stats().await;
                    page.clear_loaded_assets().await;
                    reset_coverage(&page).await;

                    let exec = execute_action_detailed(
                        &page,
                        &action.act,
                        &action.selector,
                        &action.label,
                        action.value.as_deref(),
                        step_timeout,
                    )
                    .await;

                    match exec {
                        Err(_) => continue,
                        Ok(ActionExecResult::Covered {
                            covered_by,
                            rect,
                            source,
                        }) => {
                            // Item 2: Definite dead-click!
                            let parent_view_id =
                                format!("{}:{}", parent_state.id, variant.key());
                            let prob = build_covered_dead_click_problem(
                                &parent_view_id,
                                &action.selector,
                                &action.label,
                                &action.slot,
                                &covered_by,
                                rect,
                                source.as_ref(),
                                &parent_state.steps,
                                &project_root,
                                &copy_root,
                                &front_dir,
                            );
                            let _ = tx.send(WorkerMsg::CoveredDeadClick { problem: prob });
                            continue;
                        }
                        Ok(ActionExecResult::Executed {
                            skip_dead_check,
                            no_effect,
                        }) => {
                            if no_effect && !skip_dead_check && action.act == "click" {
                                // Item 2: Suspected dead-click kept separately (NOT in problems!).
                                let _ = tx.send(WorkerMsg::SuspectedDeadClick(
                                    SuspectedDeadClick {
                                        state_id: parent_state.id.clone(),
                                        label: action.label.clone(),
                                        selector: action.selector.clone(),
                                        slot: action.slot.clone(),
                                    },
                                ));
                            }
                        }
                    }

                    let _ = settle_page(&page, 400).await;
                    let Ok(insp) = inspect_page(&page, step_timeout).await else {
                        current_fp = None;
                        continue;
                    };
                    if let Some(compile_err) = insp.compile_error {
                        let mut st = shared.lock().await;
                        st.fatal = Some((FrontReason::Code, Some(compile_err.clone())));
                        let _ = tx.send(WorkerMsg::Fatal {
                            reason: FrontReason::Code,
                            log: Some(compile_err),
                        });
                        break;
                    }
                    let new_fp = state_fingerprint(&insp.route_key, &insp.skeleton);
                    current_fp = Some(new_fp.clone());

                    // Item 4: Track group outcome -> suppress rest of group once 2 elements yield the same fingerprint.
                    if !action.group_key.is_empty() {
                        let outcomes = group_outcomes.entry(action.group_key.clone()).or_default();
                        if outcomes.contains(&new_fp) {
                            suppressed_groups.insert(action.group_key.clone());
                        } else {
                            outcomes.push(new_fp.clone());
                        }
                    }

                    // Item 5: Track global button outcome across distinct parent states.
                    if !action.is_link && action.act == "click" {
                        let mut st = shared.lock().await;
                        let parents_for_fp = st
                            .global_button_effects
                            .entry(action.slot.clone())
                            .or_default()
                            .entry(new_fp.clone())
                            .or_default();
                        parents_for_fp.insert(parent_state.id.clone());
                        if parents_for_fp.len() >= 2 {
                            st.global_menu_buttons.insert(action.slot.clone());
                        }
                    }

                    if insp.server_error {
                        let _ = tx.send(WorkerMsg::Skipped {
                            what: action.label.clone(),
                            why: SkipWhy::Server,
                        });
                        continue;
                    }
                    if insp.login_detected {
                        let _ = tx.send(WorkerMsg::Skipped {
                            what: action.label.clone(),
                            why: SkipWhy::Login,
                        });
                    }
                    for lbl in &insp.truncated_actions {
                        let _ = tx.send(WorkerMsg::Skipped {
                            what: lbl.clone(),
                            why: SkipWhy::Time,
                        });
                    }
                    for lbl in &insp.below_fold_actions {
                        let _ = tx.send(WorkerMsg::Skipped {
                            what: lbl.clone(),
                            why: SkipWhy::Unreachable,
                        });
                    }

                    // Claim this fingerprint atomically across all workers!
                    let claimed = {
                        let mut st = shared.lock().await;
                        if st.seen_fp.contains_key(&new_fp) || st.discovered_count >= max_states {
                            false
                        } else {
                            let step = FrontStep {
                                act: match action.act.as_str() {
                                    "type" => FrontStepAct::Type,
                                    "key" => FrontStepAct::Key,
                                    _ => FrontStepAct::Click,
                                },
                                target: action.label.clone(),
                                value: action.value.clone(),
                            };
                            let mut steps = parent_state.steps.clone();
                            steps.push(step);
                            let sid = stable_state_id(&steps);
                            st.seen_fp.insert(new_fp.clone(), sid);
                            st.discovered_count += 1;
                            true
                        }
                    };

                    if claimed {
                        let mut child_files: BTreeSet<String> = cov
                            .collect_state_files(&page, &insp.vite_css)
                            .await
                            .into_iter()
                            .collect();
                        if insp.route_key == route_key_from_url(&parent_meta.url) {
                            for f in &parent_state.files {
                                if is_shared_affecting_file(f, &front_dir) {
                                    child_files.insert(f.clone());
                                }
                            }
                        }
                        let step = FrontStep {
                            act: match action.act.as_str() {
                                "type" => FrontStepAct::Type,
                                "key" => FrontStepAct::Key,
                                _ => FrontStepAct::Click,
                            },
                            target: action.label.clone(),
                            value: action.value.clone(),
                        };
                        let mut steps = parent_state.steps.clone();
                        steps.push(step);
                        let mut selectors = parent_meta.selectors.clone();
                        selectors.push(action.selector.clone());
                        let state_id = stable_state_id(&steps);

                        let child_state = FrontState {
                            id: state_id.clone(),
                            screen: insp.screen.clone(),
                            name: action.label.clone(),
                            parent: Some(parent_state.id.clone()),
                            steps,
                            files: child_files.into_iter().collect(),
                        };
                        let child_meta = StateMeta {
                            fingerprint: new_fp.clone(),
                            url: insp.url.clone(),
                            selectors,
                            known_actions: insp.actions.iter().map(|a| a.slot.clone()).collect(),
                        };

                        {
                            let mut st = shared.lock().await;
                            st.states_by_id
                                .insert(state_id.clone(), child_state.clone());
                            st.meta_by_id.insert(state_id.clone(), child_meta.clone());
                        }

                        let (view, baseline, findings, review_findings, shapes, unans, sms, shms, pms) =
                            capture_baseline_and_probe_isolated(
                                &page,
                                server_port,
                                &project_root,
                                &copy_root,
                                &front_dir,
                                &child_state,
                                &variant,
                                &config,
                                &probe_js,
                                run_probe_flag,
                                shots_dir.as_deref(),
                            )
                            .await;

                        if node.depth + 1 < max_depth {
                            shared.lock().await.queue.push_back(QueueNode {
                                state_id: state_id.clone(),
                                depth: node.depth + 1,
                                actions: insp.actions,
                            });
                        }

                        let _ = tx.send(WorkerMsg::Discovered {
                            state: child_state,
                            meta: child_meta,
                            view,
                            baseline,
                            findings,
                            review_findings,
                            observed_shapes: shapes,
                            unanswered: unans,
                            snapshot_ms: sms,
                            screenshot_ms: shms,
                            probe_ms: pms,
                        });
                    }

                    // Cheap return to parent ONLY when BOTH layout fingerprint AND storage digest match!
                    let storage_after = read_storage_digest(&page).await;
                    if current_fp.as_deref() == Some(parent_meta.fingerprint.as_str()) {
                        if storage_after != storage_before {
                            current_fp = None;
                        }
                    } else {
                        let returned = try_cheap_return(
                            &page,
                            &parent_meta,
                            &insp.url,
                            action.is_link,
                            &storage_before,
                            step_timeout,
                        )
                        .await;
                        if returned {
                            current_fp = Some(parent_meta.fingerprint.clone());
                        } else {
                            current_fp = None;
                        }
                    }
                }

                // Preserve any unvisited actions from this node in the frontier for resume (Item 11).
                if !remaining_actions.is_empty() {
                    for a in &remaining_actions {
                        let _ = tx.send(WorkerMsg::Skipped {
                            what: a.label.clone(),
                            why: SkipWhy::Time,
                        });
                    }
                    shared.lock().await.queue.push_front(QueueNode {
                        state_id: node.state_id,
                        depth: node.depth,
                        actions: remaining_actions,
                    });
                }

                shared.lock().await.active_workers -= 1;
            }

            let _ = tx.send(WorkerMsg::CoverageBench(cov.bench));
            page.close().await;
        }));
    }
    drop(msg_tx);

    // Coordinator loop: receive worker messages, stream ~200ms batches, and periodically checkpoint!
    let mut last_checkpoint = Instant::now();
    let mut states_since_checkpoint = 0usize;

    while let Some(msg) = msg_rx.recv().await {
        match msg {
            WorkerMsg::Discovered {
                state,
                meta: m,
                mut view,
                baseline,
                findings,
                review_findings,
                observed_shapes,
                unanswered,
                snapshot_ms,
                screenshot_ms,
                probe_ms,
            } => {
                snapshot_ms_total += snapshot_ms;
                screenshot_ms_total += screenshot_ms;
                probe_ms_total += probe_ms;
                meta.insert(state.id.clone(), m);
                states.push(state.clone());
                if let Some(b) = baseline {
                    baselines.insert(view.id.clone(), b);
                }
                for (k, v) in observed_shapes {
                    observed_api_shapes.insert(k, v);
                }
                push_unique_unanswered(&mut unanswered_requests, unanswered);

                let checked_set: BTreeSet<String> = [view.id.clone()].into_iter().collect();
                let obs_map: BTreeMap<String, Vec<FrontProblem>> =
                    [(view.id.clone(), findings)].into_iter().collect();
                let touched = reconcile_problems(&mut problems_store, &checked_set, &obs_map);
                let rev_map: BTreeMap<String, Vec<FrontProblem>> =
                    [(view.id.clone(), review_findings)].into_iter().collect();
                reconcile_problems(&mut review_store, &checked_set, &rev_map);

                view.status = if view_has_open_problem(&problems_store, &view.id) {
                    FrontViewStatus::Problem
                } else {
                    FrontViewStatus::Ok
                };
                views_map.insert(view.id.clone(), view.clone());

                batcher.push_state(state);
                batcher.push_view(view);
                batcher.push_problems(
                    touched
                        .iter()
                        .filter_map(|id| problems_store.get(id).cloned()),
                );
                states_since_checkpoint += 1;
            }
            WorkerMsg::CoveredDeadClick { problem } => {
                let vid = problem
                    .places
                    .first()
                    .map(|p| p.view.clone())
                    .unwrap_or_default();
                let checked_set: BTreeSet<String> = [vid.clone()].into_iter().collect();
                let obs_map: BTreeMap<String, Vec<FrontProblem>> =
                    [(vid.clone(), vec![problem])].into_iter().collect();
                let touched = reconcile_problems(&mut problems_store, &checked_set, &obs_map);
                if let Some(v) = views_map.get_mut(&vid) {
                    v.status = FrontViewStatus::Problem;
                    batcher.push_view(v.clone());
                }
                batcher.push_problems(
                    touched
                        .iter()
                        .filter_map(|id| problems_store.get(id).cloned()),
                );
            }
            WorkerMsg::SuspectedDeadClick(sus) => {
                if !suspected_dead_clicks.iter().any(|s| s.slot == sus.slot) {
                    suspected_dead_clicks.push(sus);
                }
            }
            WorkerMsg::Skipped { what, why } => {
                record_skip(&mut skipped, &mut skipped_keys, what, why);
            }
            WorkerMsg::Fatal { reason, log } => {
                if fatal_reason.is_none() {
                    fatal_reason = Some((reason, log));
                }
            }
            WorkerMsg::CoverageBench(b) => {
                agg_bench.cdp_coverage_ms += b.cdp_coverage_ms;
                agg_bench.sourcemap_ms += b.sourcemap_ms;
                agg_bench.cdp_samples += b.cdp_samples;
                agg_bench.sourcemap_samples += b.sourcemap_samples;
            }
        }

        // Item 11: Periodic checkpoint to disk while mapping!
        if let Some(ref ckpt) = opts.checkpoint_path
            && (states_since_checkpoint >= 5 || last_checkpoint.elapsed() >= Duration::from_secs(5))
        {
            let pending_frontier = snapshot_frontier(&shared).await;
            let partial = FrontMap {
                version: 2,
                project: project.clone(),
                last_run: Some(run.clone()),
                states: states.clone(),
                views: views_map.clone(),
                problems: problems_store.clone(),
                review: review_store.clone(),
                meta: meta.clone(),
                baselines: baselines.clone(),
                skipped: skipped.clone(),
                shared_files: Vec::new(),
                suspected_dead_clicks: suspected_dead_clicks.clone(),
                unanswered_requests: unanswered_requests.clone(),
                observed_api_shapes: observed_api_shapes.clone(),
                pending_frontier,
                mapped_at: now_unix_ms(),
                timing_ms: MapTiming::default(),
            };
            let _ = partial.save(ckpt);
            states_since_checkpoint = 0;
            last_checkpoint = Instant::now();
        }
    }

    let mut worker_panicked = false;
    for h in worker_handles {
        if h.await.is_err() {
            worker_panicked = true;
        }
    }

    let pending_frontier = snapshot_frontier(&shared).await;
    if fatal_reason.is_none() {
        fatal_reason = shared.lock().await.fatal.clone();
    }
    if worker_panicked && fatal_reason.is_none() {
        fatal_reason = Some((
            FrontReason::Lost,
            Some("mapping worker task panicked".into()),
        ));
    }
    if !server.alive() && fatal_reason.is_none() {
        fatal_reason = Some((FrontReason::Lost, Some(server.log_tail())));
    }

    // Item 6: Record any parameterized dynamic routes (`[slug]`, `:id`) that no link ever reached!
    let visited_concrete_routes: Vec<String> = meta
        .values()
        .map(|m| route_key_from_url(&m.url))
        .collect();
    for dyn_route in dynamic_routes {
        let reached = visited_concrete_routes
            .iter()
            .any(|c| concrete_route_matches_dynamic(&dyn_route, c));
        if !reached {
            record_skip(&mut skipped, &mut skipped_keys, dyn_route, SkipWhy::Unreachable);
        }
    }

    let crawl_ms = crawl_start.elapsed().as_millis() as u64;
    let coverage_ms = agg_bench.cdp_coverage_ms + agg_bench.sourcemap_ms;

    let mut shared_files = BTreeSet::new();
    for st in &states {
        for f in &st.files {
            if is_shared_affecting_file(f, &project.dir) {
                shared_files.insert(f.clone());
            }
        }
    }

    let total_ms = total_start.elapsed().as_millis() as u64;
    let timing_ms = MapTiming {
        discover_ms,
        copy_ms,
        server_start_ms,
        browser_start_ms,
        crawl_ms,
        coverage_ms,
        snapshot_ms: snapshot_ms_total,
        screenshot_ms: screenshot_ms_total,
        probe_ms: probe_ms_total,
        total_ms,
    };

    let views: Vec<FrontView> = views_map.values().cloned().collect();
    let problems: Vec<FrontProblem> = problems_store.values().cloned().collect();
    let review: Vec<FrontProblem> = review_store.values().cloned().collect();
    let review_count = review
        .iter()
        .filter(|p| {
            !matches!(
                p.status,
                crate::types::FrontProblemStatus::Fixed | crate::types::FrontProblemStatus::Kept
            )
        })
        .count();

    run.phase = match fatal_reason {
        Some((reason, _)) if reason.called_off() => FrontPhase::Stopped,
        Some((
            FrontReason::Code | FrontReason::Lost | FrontReason::Browser | FrontReason::Timeout,
            _,
        )) => FrontPhase::Failed,
        Some((FrontReason::Limit, _)) | None => FrontPhase::Done,
        _ => FrontPhase::Failed,
    };
    if let Some((reason, log)) = fatal_reason {
        run.reason = Some(reason);
        run.log = log;
    }
    run.ms = total_ms;
    run.states = states.len();
    run.views = views.len();
    run.checked = views.len();
    run.problems = problems
        .iter()
        .filter(|p| {
            !matches!(
                p.status,
                crate::types::FrontProblemStatus::Fixed | crate::types::FrontProblemStatus::Kept
            )
        })
        .count();
    run.skipped = skipped.clone();

    let map = FrontMap {
        version: 2,
        project,
        last_run: Some(run.clone()),
        states,
        views: views_map,
        problems: problems_store,
        review: review_store,
        meta,
        baselines,
        skipped,
        shared_files: shared_files.into_iter().collect(),
        suspected_dead_clicks,
        unanswered_requests,
        observed_api_shapes,
        pending_frontier,
        mapped_at: now_unix_ms(),
        timing_ms,
    };

    if let Some(ref ckpt) = opts.checkpoint_path {
        let _ = map.save(ckpt);
    }

    // Flush any remaining buffered states/views/problems and emit final Run event.
    batcher.flush();
    batcher.emit_run(run.clone());

    cdp.close().await;
    drop(chrome);
    drop(server);

    Ok(MapOutcome {
        map,
        run,
        views,
        problems,
        review,
        review_count,
        coverage_bench: agg_bench,
    })
}

async fn snapshot_frontier(shared: &Arc<Mutex<SharedCrawl>>) -> Vec<FrontierNode> {
    let st = shared.lock().await;
    st.queue
        .iter()
        .map(|q| FrontierNode {
            state_id: q.state_id.clone(),
            depth: q.depth,
            actions: q.actions.iter().map(FrontierAction::from).collect(),
        })
        .collect()
}

pub fn push_unique_unanswered(
    dst: &mut Vec<UnansweredRequest>,
    incoming: Vec<UnansweredRequest>,
) {
    for req in incoming {
        if !dst
            .iter()
            .any(|e| e.method == req.method && e.url == req.url && e.reason == req.reason)
        {
            dst.push(req);
        }
    }
}

pub fn select_front(
    fronts: &[FrontProject],
    front_dir: Option<&str>,
) -> Result<FrontProject, String> {
    if fronts.is_empty() {
        return Err("No web frontend detected in this directory.".into());
    }
    if let Some(wanted) = front_dir {
        let wanted = wanted.trim_matches('/');
        fronts
            .iter()
            .find(|f| f.dir == wanted)
            .cloned()
            .ok_or_else(|| format!("Frontend subdirectory `{wanted}` not found."))
    } else {
        Ok(fronts[0].clone())
    }
}

pub fn reason_from_startup_error(err: &str) -> FrontReason {
    match classify_startup_error(err) {
        "packages" => FrontReason::Packages,
        "command" => FrontReason::Command,
        "code" => FrontReason::Code,
        "timeout" => FrontReason::Timeout,
        _ => FrontReason::Lost,
    }
}

#[allow(clippy::too_many_arguments, clippy::type_complexity)]
async fn capture_baseline_and_probe_isolated(
    page: &CdpPage,
    server_port: u16,
    project_root: &Path,
    copy_root: &Path,
    front_dir: &str,
    state: &FrontState,
    variant: &VariantSpec,
    config: &FrontConfig,
    probe_js: &str,
    run_probe_flag: bool,
    shots_dir: Option<&Path>,
) -> (
    FrontView,
    Option<ViewBaseline>,
    Vec<FrontProblem>,
    Vec<FrontProblem>,
    HashMap<String, Value>,
    Vec<UnansweredRequest>,
    u64,
    u64,
    u64,
) {
    let _ = crate::check::apply_variant_post_nav(page, variant, config).await;
    let view_id = format!("{}:{}", state.id, variant.key());
    let (vw, vh, _) = variant.size.viewport();

    let mut shot: Option<FrontShot> = None;
    let mut screenshot_hash: Option<String> = None;
    let mut screenshot_ms = 0u64;
    if let Some(dir) = shots_dir
        && let Ok(captured) = capture_full_page_shot(page, vw, vh).await
    {
        screenshot_ms = captured.ms;
        screenshot_hash = Some(captured.hash.clone());
        shot = Some(write_shot_and_prune(dir, &view_id, &captured, None));
    }

    let mut snapshot_ms = 0u64;
    let baseline = match capture_dom_snapshot_hash(page, server_port).await {
        Ok((snap_hash, sms)) => {
            snapshot_ms = sms;
            Some(ViewBaseline {
                snapshot_hash: snap_hash,
                screenshot_hash,
                shot: shot.clone(),
            })
        }
        Err(_) => None,
    };

    let shapes = page.harvest_observed_shapes().await;
    let net = page.take_stats().await;
    let unanswered = net.unanswered_requests.clone();
    let mut probe_ms = 0u64;
    let mut findings = Vec::new();
    let mut review_findings = Vec::new();
    if run_probe_flag {
        let js_errs = take_page_js_errors(page).await;
        if let Ok((report, pms)) = run_probe(page, probe_js, variant.size == FrontSize::Phone).await {
            probe_ms = pms;
            let collected = collect_view_probe(
                &view_id,
                &report,
                &net,
                &js_errs,
                &state.steps,
                project_root,
                copy_root,
                front_dir,
            );
            findings = collected.problems;
            review_findings = collected.review;
        }
    }

    let status = if findings.is_empty() {
        FrontViewStatus::Ok
    } else {
        FrontViewStatus::Problem
    };

    let view = FrontView {
        id: view_id,
        state: state.id.clone(),
        size: variant.size,
        theme: variant.theme.clone(),
        language: variant.language.clone(),
        data: variant.data,
        status,
        changed: false,
        shot,
        before: None,
    };
    (
        view,
        baseline,
        findings,
        review_findings,
        shapes,
        unanswered,
        snapshot_ms,
        screenshot_ms,
        probe_ms,
    )
}

pub async fn read_storage_digest(page: &CdpPage) -> String {
    page.eval_json(
        "globalThis.__frontEngine ? globalThis.__frontEngine.storageDigest() : ''",
        Duration::from_secs(2),
    )
    .await
    .ok()
    .and_then(|v| v.as_str().map(str::to_string))
    .unwrap_or_default()
}

pub async fn read_visible_text_digest(page: &CdpPage) -> String {
    page.eval_json(
        "globalThis.__frontEngine ? globalThis.__frontEngine.visibleTextDigest() : ''",
        Duration::from_secs(2),
    )
    .await
    .ok()
    .and_then(|v| v.as_str().map(str::to_string))
    .unwrap_or_default()
}

async fn try_cheap_return(
    page: &CdpPage,
    parent_meta: &StateMeta,
    current_url: &str,
    was_link: bool,
    storage_before: &str,
    step_timeout: Duration,
) -> bool {
    if current_url != parent_meta.url || was_link {
        let _ = page
            .eval_json("window.history.back()", Duration::from_secs(2))
            .await;
    } else {
        let _ = page
            .call(
                "Input.dispatchKeyEvent",
                json!({ "type": "rawKeyDown", "key": "Escape", "code": "Escape", "windowsVirtualKeyCode": 27 }),
                Duration::from_secs(2),
            )
            .await;
        let _ = page
            .call(
                "Input.dispatchKeyEvent",
                json!({ "type": "keyUp", "key": "Escape", "code": "Escape", "windowsVirtualKeyCode": 27 }),
                Duration::from_secs(2),
            )
            .await;
    }
    let _ = settle_page(page, 250).await;
    let storage_after = read_storage_digest(page).await;
    if storage_after != storage_before {
        return false;
    }
    if let Ok(after) = inspect_page(page, step_timeout).await {
        let fp = state_fingerprint(&after.route_key, &after.skeleton);
        return fp == parent_meta.fingerprint;
    }
    false
}

pub async fn apply_viewport(
    page: &CdpPage,
    width: u32,
    height: u32,
    mobile: bool,
) -> Result<(), String> {
    page.call(
        "Emulation.setDeviceMetricsOverride",
        json!({
            "width": width,
            "height": height,
            "deviceScaleFactor": 1,
            "mobile": mobile,
        }),
        Duration::from_secs(3),
    )
    .await?;
    let _ = page
        .call(
            "Emulation.setTouchEmulationEnabled",
            json!({ "enabled": mobile }),
            Duration::from_secs(2),
        )
        .await;
    Ok(())
}

pub async fn navigate_and_settle(
    page: &CdpPage,
    url: &str,
    timeout: Duration,
) -> Result<(), String> {
    let current_href = page
        .eval_json("location.href", Duration::from_secs(2))
        .await
        .ok()
        .and_then(|v| v.as_str().map(str::to_string))
        .unwrap_or_default();

    let is_hash_only = same_doc_different_hash(&current_href, url);
    if !is_hash_only {
        let _ = page
            .eval_json("globalThis.__frontPrevDoc = 1", Duration::from_secs(1))
            .await;
    }

    let nav = page
        .call("Page.navigate", json!({ "url": url }), timeout)
        .await?;
    if let Some(err) = nav.get("errorText").and_then(Value::as_str)
        && !err.is_empty()
    {
        return Err(err.to_string());
    }

    let deadline = Instant::now() + timeout;
    if is_hash_only {
        tokio::time::sleep(Duration::from_millis(60)).await;
        if page.has_active_in_flight().await {
            page.wait_network_idle(Duration::from_secs(4)).await;
        }
    } else {
        while Instant::now() < deadline {
            let ready = page
                .eval_json(
                    "!globalThis.__frontPrevDoc && document.readyState === 'complete'",
                    Duration::from_secs(2),
                )
                .await
                .ok()
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            if ready {
                break;
            }
            tokio::time::sleep(Duration::from_millis(40)).await;
        }
        let mount_deadline = deadline.min(Instant::now() + Duration::from_secs(20));
        while Instant::now() < mount_deadline {
            let mounted = page
                .eval_json(
                    "Boolean(document.body && ((document.body.innerText || '').trim().length > 0 || document.querySelector('a,button,input,img,svg,canvas,h1,h2,main,vite-error-overlay')))",
                    Duration::from_secs(2),
                )
                .await
                .ok()
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            if mounted {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }
    settle_page(page, 450).await?;
    Ok(())
}

fn same_doc_different_hash(a: &str, b: &str) -> bool {
    let (a_base, a_hash) = a.split_once('#').unwrap_or((a, ""));
    let (b_base, b_hash) = b.split_once('#').unwrap_or((b, ""));
    !a_base.is_empty() && a_base == b_base && a_hash != b_hash
}

pub async fn settle_page(page: &CdpPage, ms: u64) -> Result<(), String> {
    let expr = format!(
        "(async () => globalThis.__frontEngine ? await globalThis.__frontEngine.settle({ms}) : null)()"
    );
    let _ = page
        .eval_json(&expr, Duration::from_millis(ms + 2500))
        .await?;
    tokio::time::sleep(Duration::from_millis(20)).await;
    if page.has_active_in_flight().await {
        page.wait_network_idle(Duration::from_millis(1500)).await;
        let _ = page
            .eval_json(
                "(async () => globalThis.__frontEngine ? await globalThis.__frontEngine.settle(200) : null)()",
                Duration::from_secs(3),
            )
            .await;
    }
    Ok(())
}

/// Replay a state's shortest step sequence from a CLEAN browser state using real CDP input.
pub async fn replay_steps(
    page: &CdpPage,
    base_url: &str,
    steps: &[FrontStep],
    selectors: &[String],
    step_timeout: Duration,
    variant: &VariantSpec,
    config: &FrontConfig,
) -> Result<(), String> {
    page.clear_browser_state(base_url).await;
    for (idx, step) in steps.iter().enumerate() {
        match step.act {
            FrontStepAct::Open => {
                let url = join_route_url(base_url, &step.target);
                navigate_and_settle(page, &url, step_timeout).await?;
                let _ = crate::check::apply_variant_post_nav(page, variant, config).await;
            }
            FrontStepAct::Click => {
                let sel = selectors.get(idx).map(String::as_str).unwrap_or("");
                execute_action(page, "click", sel, &step.target, None, step_timeout).await?;
                settle_page(page, 220).await?;
            }
            FrontStepAct::Type => {
                let sel = selectors.get(idx).map(String::as_str).unwrap_or("");
                execute_action(
                    page,
                    "type",
                    sel,
                    &step.target,
                    step.value.as_deref(),
                    step_timeout,
                )
                .await?;
                settle_page(page, 180).await?;
            }
            FrontStepAct::Key => {
                execute_action(
                    page,
                    "key",
                    "",
                    &step.target,
                    step.value.as_deref(),
                    step_timeout,
                )
                .await?;
                settle_page(page, 180).await?;
            }
        }
    }
    Ok(())
}

/// Execute an interactive action using REAL CDP mouse/keyboard/text input (Item 1)
/// and return occlusion + no-effect diagnostics for dead-click detection (Item 2).
pub async fn execute_action_detailed(
    page: &CdpPage,
    act: &str,
    selector: &str,
    label: &str,
    value: Option<&str>,
    timeout: Duration,
) -> Result<ActionExecResult, String> {
    if act == "key" {
        let key = value.unwrap_or(label);
        page.call(
            "Input.dispatchKeyEvent",
            json!({ "type": "rawKeyDown", "key": key }),
            timeout,
        )
        .await?;
        page.call(
            "Input.dispatchKeyEvent",
            json!({ "type": "keyUp", "key": key }),
            timeout,
        )
        .await?;
        return Ok(ActionExecResult::Executed {
            skip_dead_check: true,
            no_effect: false,
        });
    }

    let prep_js = prepare_action_target_js(act, selector, label);
    let mut prep = page.eval_json(&prep_js, timeout).await?;
    // Buttons of a row often come only under the pointer, in place of what lies there otherwise.
    if act == "click"
        && prep.get("coveredBy").and_then(Value::as_str).is_some_and(|c| !c.is_empty())
        && let (Some(x), Some(y)) = (prep.get("x").and_then(Value::as_f64), prep.get("y").and_then(Value::as_f64))
    {
        page.call("Input.dispatchMouseEvent", json!({ "type": "mouseMoved", "x": x, "y": y }), timeout)
            .await?;
        tokio::time::sleep(Duration::from_millis(250)).await;
        prep = page.eval_json(&prep_js, timeout).await?;
    }
    if prep.get("ok").and_then(Value::as_bool) != Some(true) {
        return Err(prep
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("target not found")
            .to_string());
    }

    let x = prep.get("x").and_then(Value::as_f64).unwrap_or(0.0);
    let y = prep.get("y").and_then(Value::as_f64).unwrap_or(0.0);
    let skip_dead_check = prep
        .get("skipDeadCheck")
        .and_then(Value::as_bool)
        .unwrap_or(false);

    // Item 2: Definite occlusion check — another element covers the click center!
    if act == "click"
        && !skip_dead_check
        && let Some(covered_by) = prep.get("coveredBy").and_then(Value::as_str)
        && !covered_by.is_empty()
    {
        let rect: FrontRect = prep
            .get("rect")
            .and_then(|v| serde_json::from_value(v.clone()).ok())
            .unwrap_or(FrontRect {
                x,
                y,
                width: 1.0,
                height: 1.0,
            });
        let source: Option<ElementSource> = prep
            .get("source")
            .and_then(|v| serde_json::from_value(v.clone()).ok());
        return Ok(ActionExecResult::Covered {
            covered_by: covered_by.to_string(),
            rect,
            source,
        });
    }

    // Snapshot activity before real CDP click for suspected dead-click check (Item 2).
    let before_act = if act == "click" && !skip_dead_check {
        page.eval_json(
            "globalThis.__frontEngine ? globalThis.__frontEngine.activitySnapshot() : null",
            Duration::from_secs(1),
        )
        .await
        .ok()
    } else {
        None
    };

    // Item 1: Real CDP mouse events (`mouseMoved` -> `mousePressed` -> `mouseReleased`)
    // so pointerdown/mousedown listeners (Radix, shadcn, custom menus) trigger identically to a human!
    page.call(
        "Input.dispatchMouseEvent",
        json!({ "type": "mouseMoved", "x": x, "y": y }),
        timeout,
    )
    .await?;
    page.call(
        "Input.dispatchMouseEvent",
        json!({
            "type": "mousePressed",
            "x": x,
            "y": y,
            "button": "left",
            "buttons": 1,
            "clickCount": 1
        }),
        timeout,
    )
    .await?;
    page.call(
        "Input.dispatchMouseEvent",
        json!({
            "type": "mouseReleased",
            "x": x,
            "y": y,
            "button": "left",
            "buttons": 0,
            "clickCount": 1
        }),
        timeout,
    )
    .await?;

    if act == "type" {
        let text = value.unwrap_or("test");
        // Clear any existing selection / value, then insert text via real CDP `Input.insertText`!
        let _ = page
            .eval_json(
                "if (document.activeElement && 'select' in document.activeElement) { document.activeElement.select(); }",
                Duration::from_secs(1),
            )
            .await;
        page.call(
            "Input.insertText",
            json!({ "text": text }),
            timeout,
        )
        .await?;
        return Ok(ActionExecResult::Executed {
            skip_dead_check: true,
            no_effect: false,
        });
    }

    let mut no_effect = false;
    let target_sig = prep
        .get("targetSig")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if let Some(before) = before_act {
        tokio::time::sleep(Duration::from_millis(60)).await;
        if let Ok(after) = page
            .eval_json(
                "globalThis.__frontEngine ? globalThis.__frontEngine.activitySnapshot() : null",
                Duration::from_secs(1),
            )
            .await
            && !before.is_null()
            && !after.is_null()
        {
            // Default browser focus moving onto the clicked button itself is NOT a real effect;
            // only focus moving to ANOTHER element counts as a focus change!
            let after_active = after.get("activeSig").and_then(Value::as_str).unwrap_or("");
            let before_active = before.get("activeSig").and_then(Value::as_str).unwrap_or("");
            let focus_changed = after_active != before_active
                && after_active != target_sig
                && after_active != "BODY#";
            let same_core = before["mutations"] == after["mutations"]
                && before["fetches"] == after["fetches"]
                && before["opens"] == after["opens"]
                && before["prints"] == after["prints"]
                && before["clipboard"] == after["clipboard"]
                && before["downloads"] == after["downloads"]
                && before["url"] == after["url"]
                && before["storage"] == after["storage"];
            no_effect = same_core && !focus_changed;
        }
    }

    // Blur non-text controls so focus rings don't pollute snapshots/screenshots.
    let _ = page
        .eval_json(
            "if (document.activeElement && document.activeElement !== document.body && document.activeElement.tagName !== 'INPUT' && document.activeElement.tagName !== 'TEXTAREA' && !document.activeElement.isContentEditable) { try { document.activeElement.blur(); } catch {} }",
            Duration::from_secs(1),
        )
        .await;

    Ok(ActionExecResult::Executed {
        skip_dead_check,
        no_effect,
    })
}

pub async fn execute_action(
    page: &CdpPage,
    act: &str,
    selector: &str,
    label: &str,
    value: Option<&str>,
    timeout: Duration,
) -> Result<(), String> {
    match execute_action_detailed(page, act, selector, label, value, timeout).await? {
        ActionExecResult::Executed { .. } => Ok(()),
        ActionExecResult::Covered { covered_by, .. } => {
            Err(format!("target covered by {covered_by}"))
        }
    }
}

pub async fn take_page_js_errors(page: &CdpPage) -> Vec<JsRuntimeError> {
    #[derive(Deserialize)]
    struct RawErr {
        message: String,
        #[serde(default)]
        source: Option<String>,
        #[serde(default)]
        line: Option<u32>,
    }
    page.eval_json(
        "globalThis.__frontEngine ? globalThis.__frontEngine.takeErrors() : []",
        Duration::from_secs(2),
    )
    .await
    .ok()
    .and_then(|v| serde_json::from_value::<Vec<RawErr>>(v).ok())
    .map(|list| {
        list.into_iter()
            .map(|e| JsRuntimeError {
                message: e.message,
                source: e.source,
                line: e.line,
            })
            .collect()
    })
    .unwrap_or_default()
}

pub(crate) async fn inspect_page(
    page: &CdpPage,
    timeout: Duration,
) -> Result<InspectedState, String> {
    let val = page.eval_json(INSPECT_STATE_JS, timeout).await?;
    serde_json::from_value(val).map_err(|e| format!("Failed to parse page inspection: {e}"))
}

pub(crate) async fn reset_coverage(page: &CdpPage) {
    let _ = page
        .call("Profiler.stopPreciseCoverage", json!({}), Duration::from_secs(2))
        .await;
    let _ = page
        .call(
            "Profiler.startPreciseCoverage",
            json!({ "callCount": false, "detailed": false }),
            Duration::from_secs(2),
        )
        .await;
    let _ = page
        .call("CSS.takeCoverageDelta", json!({}), Duration::from_secs(2))
        .await;
}

pub fn join_route_url(base_url: &str, route: &str) -> String {
    let base = base_url.trim_end_matches('/');
    if route.starts_with("http://") || route.starts_with("https://") {
        route.to_string()
    } else if route.starts_with('/') {
        format!("{base}{route}")
    } else {
        format!("{base}/{route}")
    }
}

pub(crate) fn route_key_from_url(raw: &str) -> String {
    let Ok(u) = url::Url::parse(raw) else {
        return "/".into();
    };
    let mut s = u.path().to_string();
    if let Some(frag) = u.fragment()
        && frag.starts_with('/')
    {
        s.push('#');
        s.push_str(frag.split('?').next().unwrap_or(frag));
    }
    s
}

fn record_skip(
    skipped: &mut Vec<FrontSkipped>,
    seen: &mut BTreeSet<String>,
    what: String,
    why: SkipWhy,
) {
    let key = format!("{:?}:{what}", why);
    if seen.insert(key) {
        skipped.push(FrontSkipped { what, why });
    }
}
