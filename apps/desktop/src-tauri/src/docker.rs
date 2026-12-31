//! Docker screen backend for desk, backed by the `docker` CLI (no shell
//! strings). Lists containers grouped by Compose project alongside Compose
//! metadata, images, volumes, and live resource stats; runs lifecycle actions
//! (start, stop, restart, remove stopped-only, compose up/down); streams logs
//! via Tokio; and persists per-project agent access rules as JSON. Each command
//! goes to an `Engine`: the local Docker or a server from `docker_hosts`.

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fmt;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tokio::task::JoinHandle;

const COMPOSE_PROJECT_LABEL: &str = "com.docker.compose.project";
const COMPOSE_SERVICE_LABEL: &str = "com.docker.compose.service";
const COMPOSE_WORKDIR_LABEL: &str = "com.docker.compose.project.working_dir";
const COMPOSE_CONFIG_FILES_LABEL: &str = "com.docker.compose.project.config_files";
const STANDALONE_GROUP: &str = "standalone";
const AGENT_ACCESS_FILE: &str = "docker-agent-access.json";
const MAX_PORT_RANGE_EXPAND: u16 = 64;
const MAX_LOG_ERR_TAIL_BYTES: usize = 4096;
/// Time for a server to answer a question. Covers the SSH login and `stats`, which measures for about 2 s.
const REMOTE_READ_LIMIT: Duration = Duration::from_secs(10);
/// Time for a server to stop or restart a container; Docker itself waits 10 s before it kills one.
const REMOTE_ACTION_LIMIT: Duration = Duration::from_secs(60);

/// Errors returned by Docker CLI operations and persistence helpers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", content = "message", rename_all = "camelCase")]
pub enum DockerError {
    NotInstalled,
    DaemonDown,
    /// A server from the list did not answer in time.
    NoAnswer,
    Other(String),
}

impl fmt::Display for DockerError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NotInstalled => write!(f, "docker CLI is not installed"),
            Self::DaemonDown => write!(f, "docker daemon is not running"),
            Self::NoAnswer => {
                f.write_str(tr!("serwer nie odpowiada", "the server does not answer"))
            }
            Self::Other(msg) => write!(f, "{msg}"),
        }
    }
}

impl std::error::Error for DockerError {}

impl From<DockerError> for String {
    fn from(err: DockerError) -> Self {
        err.to_string()
    }
}

/// Level of access agents have to a Compose project.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AgentAccess {
    #[default]
    None,
    ReadLogs,
    Control,
}

/// Health state extracted from a container's `Status` string.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ContainerHealth {
    Healthy,
    Unhealthy,
    Starting,
    #[default]
    None,
}

/// Parsed port entry from `docker ps`. TCP ports bound locally or on wildcard
/// interfaces include `preview_url` (`http://localhost:<host_port>`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PortMapping {
    pub host_ip: Option<String>,
    pub host_port: Option<u16>,
    pub container_port: u16,
    pub protocol: String,
    pub label: String,
    pub preview_url: Option<String>,
}

/// Container shown inside a `ComposeGroup`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Container {
    pub id: String,
    pub name: String,
    pub service: Option<String>,
    pub project: Option<String>,
    pub image: String,
    pub state: String,
    pub status: String,
    pub health: ContainerHealth,
    pub ports: Vec<PortMapping>,
    pub cpu_percent: f64,
    pub mem_percent: f64,
    pub mem_used_bytes: Option<u64>,
    pub mem_limit_bytes: Option<u64>,
    pub mem_usage: Option<String>,
    pub networks: Vec<String>,
    pub mounts: Vec<String>,
}

/// Container parsed from `docker ps -a`, keeping Compose path labels for grouping.
#[derive(Debug, Clone, PartialEq)]
pub struct ParsedContainer {
    pub container: Container,
    pub working_dir: Option<String>,
    pub config_files: Vec<String>,
}

/// Compose project returned by `docker compose ls --format json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComposeProject {
    pub name: String,
    pub status: String,
    pub project_dir: Option<String>,
    pub config_files: Vec<String>,
}

/// Group of containers sharing a Compose project (or standalone containers).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComposeGroup {
    pub name: String,
    pub is_compose: bool,
    pub project_dir: Option<String>,
    pub config_files: Vec<String>,
    pub status: Option<String>,
    pub agent_access: AgentAccess,
    pub containers: Vec<Container>,
}

/// Local Docker image from `docker images`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageInfo {
    pub id: String,
    pub repository: String,
    pub tag: String,
    pub size: String,
    pub size_bytes: Option<u64>,
    pub created_since: String,
    pub created_at: String,
    pub digest: Option<String>,
    pub used_by: Vec<String>,
}

/// Docker volume from `docker volume ls`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VolumeInfo {
    pub name: String,
    pub driver: String,
    pub mountpoint: String,
    pub scope: String,
    pub size: Option<String>,
    pub project: Option<String>,
    pub used_by: Vec<String>,
}

/// Point-in-time container metrics from `docker stats --no-stream`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContainerStats {
    pub id: String,
    pub name: String,
    pub cpu_percent: f64,
    pub mem_percent: f64,
    pub mem_usage: String,
    pub mem_used_bytes: Option<u64>,
    pub mem_limit_bytes: Option<u64>,
    pub net_io: String,
    pub block_io: String,
    pub pids: Option<u64>,
}

/// Combined state for the Docker screen.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DockerSnapshot {
    pub groups: Vec<ComposeGroup>,
    pub images: Vec<ImageInfo>,
    pub volumes: Vec<VolumeInfo>,
}

/// Running `docker logs -f` stream. Stops and kills its child process on drop.
pub struct LogStream {
    stop: Arc<AtomicBool>,
    child: Arc<Mutex<Option<Child>>>,
    task: Option<JoinHandle<Result<(), DockerError>>>,
}

impl LogStream {
    /// Signals the stream to stop and terminates the underlying `docker logs -f` process.
    pub fn stop(&self) {
        stop_child(&self.stop, &self.child);
    }

    /// Stops the stream and waits for the background task to exit.
    pub async fn finish(mut self) -> Result<(), DockerError> {
        self.stop();
        match self.task.take() {
            Some(task) => task
                .await
                .map_err(|e| DockerError::Other(format!("log stream task failed: {e}")))?,
            None => Ok(()),
        }
    }

    /// Waits for the stream to end on its own (for example when the container exits).
    pub async fn wait(mut self) -> Result<(), DockerError> {
        match self.task.take() {
            Some(task) => task
                .await
                .map_err(|e| DockerError::Other(format!("log stream task failed: {e}")))?,
            None => Ok(()),
        }
    }
}

impl Drop for LogStream {
    fn drop(&mut self) {
        stop_child(&self.stop, &self.child);
    }
}

#[derive(Deserialize)]
struct RawContainer {
    #[serde(rename = "ID", default)]
    id: String,
    #[serde(rename = "Names", default)]
    names: String,
    #[serde(rename = "Image", default)]
    image: String,
    #[serde(rename = "State", default)]
    state: String,
    #[serde(rename = "Status", default)]
    status: String,
    #[serde(rename = "Ports", default)]
    ports: String,
    #[serde(rename = "Labels", default)]
    labels: String,
    #[serde(rename = "Networks", default)]
    networks: String,
    #[serde(rename = "Mounts", default)]
    mounts: String,
}

#[derive(Deserialize)]
struct RawComposeProject {
    #[serde(rename = "Name", default)]
    name: String,
    #[serde(rename = "Status", default)]
    status: String,
    #[serde(rename = "ConfigFiles", default)]
    config_files: String,
}

#[derive(Deserialize)]
struct RawImage {
    #[serde(rename = "ID", default)]
    id: String,
    #[serde(rename = "Repository", default)]
    repository: String,
    #[serde(rename = "Tag", default)]
    tag: String,
    #[serde(rename = "Size", default)]
    size: String,
    #[serde(rename = "CreatedSince", default)]
    created_since: String,
    #[serde(rename = "CreatedAt", default)]
    created_at: String,
    #[serde(rename = "Digest", default)]
    digest: String,
}

#[derive(Deserialize)]
struct RawVolume {
    #[serde(rename = "Name", default)]
    name: String,
    #[serde(rename = "Driver", default)]
    driver: String,
    #[serde(rename = "Mountpoint", default)]
    mountpoint: String,
    #[serde(rename = "Scope", default)]
    scope: String,
    #[serde(rename = "Size", default)]
    size: String,
    #[serde(rename = "Labels", default)]
    labels: String,
}

#[derive(Deserialize)]
struct RawStats {
    #[serde(rename = "ID", default)]
    id: String,
    #[serde(rename = "Container", default)]
    container: String,
    #[serde(rename = "Name", default)]
    name: String,
    #[serde(rename = "CPUPerc", default)]
    cpu_perc: String,
    #[serde(rename = "MemPerc", default)]
    mem_perc: String,
    #[serde(rename = "MemUsage", default)]
    mem_usage: String,
    #[serde(rename = "NetIO", default)]
    net_io: String,
    #[serde(rename = "BlockIO", default)]
    block_io: String,
    #[serde(rename = "PIDs", default)]
    pids: String,
}

/// Answer of a server to the connection test.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineCheck {
    pub version: String,
    pub containers: usize,
}

/// The Docker that a command goes to: this computer (default) or a server.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Engine {
    url: Option<String>,
}

impl Engine {
    /// A server under `ssh://` or `tcp://`.
    pub fn remote(url: &str) -> Result<Self, DockerError> {
        let url = crate::docker_hosts::validate_url(url)?;
        Ok(Self {
            url: Some(url.to_string()),
        })
    }

    fn cmd(&self) -> Command {
        let mut cmd = docker_cmd();
        if let Some(url) = &self.url {
            // Desk asks every few seconds: a missing key must be an error, not a password window each time.
            cmd.env("SSH_ASKPASS_REQUIRE", "never").args(["-H", url]);
        }
        cmd
    }

    fn output(&self, args: &[&str], limit: Duration) -> Result<Output, DockerError> {
        let mut cmd = self.cmd();
        cmd.args(args);
        if self.url.is_none() {
            return cmd.output().map_err(map_io_error);
        }
        crate::within::run(&mut cmd, limit).map_err(|e| match e.kind() {
            std::io::ErrorKind::TimedOut => DockerError::NoAnswer,
            _ => map_io_error(e),
        })
    }

    fn read(&self, args: &[&str]) -> Result<String, DockerError> {
        self.finish(self.output(args, REMOTE_READ_LIMIT)?)
    }

    fn act(&self, args: &[&str]) -> Result<(), DockerError> {
        self.finish(self.output(args, REMOTE_ACTION_LIMIT)?)
            .map(|_| ())
    }

    fn finish(&self, out: Output) -> Result<String, DockerError> {
        if out.status.success() {
            Ok(String::from_utf8_lossy(&out.stdout).into_owned())
        } else {
            Err(self.error(&String::from_utf8_lossy(&out.stderr)))
        }
    }

    /// "The daemon is not running" is about this computer. For a server the owner
    /// needs the reason, for example a refused key.
    fn error(&self, stderr: &str) -> DockerError {
        match classify_error(stderr) {
            DockerError::DaemonDown | DockerError::Other(_) if self.url.is_some() => {
                DockerError::Other(connection_reason(stderr).to_string())
            }
            other => other,
        }
    }
}

/// The part of a connection error that says what went wrong, without the inner request
/// of the CLI: over SSH it stands after `stderr=`, over TCP after the quoted address.
fn connection_reason(stderr: &str) -> &str {
    let text = stderr.trim();
    if text.is_empty() {
        return "docker command failed";
    }
    if !text.starts_with("error during connect") {
        return text;
    }
    text.split_once("stderr=")
        .or_else(|| text.split_once("\": "))
        .map(|(_, reason)| reason.trim())
        .filter(|reason| !reason.is_empty())
        .unwrap_or(text)
}

/// Fetches containers, Compose projects, images, volumes, stats, and saved
/// agent access settings into a single payload for the Docker screen.
pub fn snapshot(engine: &Engine, data_dir: &Path) -> Result<DockerSnapshot, DockerError> {
    if let Some(url) = &engine.url {
        return remote_snapshot(engine, url);
    }
    let projects = list_compose_projects(engine)?;
    let containers = list_containers(engine)?;
    let stats = list_stats(engine)?;
    let images = list_images(engine)?;
    let volumes = list_volumes(engine)?;
    let access = load_agent_access(data_dir);
    let groups = group_containers(&projects, containers, &stats, &access);
    Ok(joined_snapshot(groups, images, volumes))
}

/// Asks everything at once, because each question to a server is a new connection.
/// Agent access is only about projects of this computer, so it stays at `None`.
fn remote_snapshot(engine: &Engine, url: &str) -> Result<DockerSnapshot, DockerError> {
    std::thread::scope(|s| {
        let projects = s.spawn(|| list_compose_projects(engine));
        let containers = s.spawn(|| list_containers(engine));
        let stats = s.spawn(|| list_stats(engine));
        let images = s.spawn(|| list_images(engine));
        let volumes = s.spawn(|| list_volumes(engine));
        let mut groups = group_containers(
            &answer(projects)?,
            answer(containers)?,
            &answer(stats)?,
            &BTreeMap::new(),
        );
        let host = crate::docker_hosts::host_part(url);
        for container in groups.iter_mut().flat_map(|g| g.containers.iter_mut()) {
            for port in &mut container.ports {
                move_port_to(port, host);
            }
        }
        Ok(joined_snapshot(groups, answer(images)?, answer(volumes)?))
    })
}

fn answer<T>(
    thread: std::thread::ScopedJoinHandle<'_, Result<T, DockerError>>,
) -> Result<T, DockerError> {
    thread
        .join()
        .unwrap_or_else(|_| Err(DockerError::Other("docker: a query failed".into())))
}

fn joined_snapshot(
    groups: Vec<ComposeGroup>,
    mut images: Vec<ImageInfo>,
    mut volumes: Vec<VolumeInfo>,
) -> DockerSnapshot {
    annotate_usage(&groups, &mut images, &mut volumes);
    DockerSnapshot {
        groups,
        images,
        volumes,
    }
}

/// `localhost` in a port of a server would open a page of this computer.
fn move_port_to(port: &mut PortMapping, host: &str) {
    let Some(host_port) = port.host_port else {
        return;
    };
    let suffix = if port.protocol == "tcp" {
        String::new()
    } else {
        format!("/{}", port.protocol)
    };
    port.preview_url = None;
    if is_wildcard_ip(port.host_ip.as_deref()) {
        port.label = format!(":{host_port}{suffix}");
        if port.protocol == "tcp" {
            port.preview_url = Some(format!("http://{host}:{host_port}"));
        }
    } else if is_local_host_ip(port.host_ip.as_deref()) {
        // Open only on the server itself.
        port.label = format!("127.0.0.1:{host_port}{suffix}");
    }
}

/// Asks an engine for its version and the number of containers.
pub fn check(engine: &Engine) -> Result<EngineCheck, DockerError> {
    std::thread::scope(|s| {
        let version = s.spawn(|| engine.read(&["version", "--format", "{{.Server.Version}}"]));
        let containers = s.spawn(|| engine.read(&["ps", "-aq"]));
        Ok(EngineCheck {
            version: answer(version)?.trim().to_string(),
            containers: answer(containers)?.lines().count(),
        })
    })
}

/// Lists all containers via `docker ps -a --format '{{json .}}'`.
pub fn list_containers(engine: &Engine) -> Result<Vec<ParsedContainer>, DockerError> {
    // Pass the format template without shell quotes; Command invokes docker directly.
    let out = engine.read(&["ps", "-a", "--format", "{{json .}}"])?;
    Ok(parse_ps(&out))
}

/// Lists Compose projects via `docker compose ls --format json`.
pub fn list_compose_projects(engine: &Engine) -> Result<Vec<ComposeProject>, DockerError> {
    let out = engine.read(&["compose", "ls", "--format", "json"])?;
    Ok(parse_compose_ls(&out))
}

/// Lists images via `docker images --format '{{json .}}'`.
pub fn list_images(engine: &Engine) -> Result<Vec<ImageInfo>, DockerError> {
    let out = engine.read(&["images", "--format", "{{json .}}"])?;
    Ok(parse_images(&out))
}

/// Lists volumes via `docker volume ls --format '{{json .}}'`.
pub fn list_volumes(engine: &Engine) -> Result<Vec<VolumeInfo>, DockerError> {
    let out = engine.read(&["volume", "ls", "--format", "{{json .}}"])?;
    Ok(parse_volumes(&out))
}

/// Fetches one-shot container metrics via `docker stats --no-stream --format '{{json .}}'`.
pub fn list_stats(engine: &Engine) -> Result<Vec<ContainerStats>, DockerError> {
    let out = engine.read(&["stats", "--no-stream", "--format", "{{json .}}"])?;
    Ok(parse_stats(&out))
}

/// Starts a container (`docker start <id>`).
pub fn start_container(engine: &Engine, id: &str) -> Result<(), DockerError> {
    engine.act(&["start", validate_container_ref(id)?])
}

/// Stops a container (`docker stop <id>`).
pub fn stop_container(engine: &Engine, id: &str) -> Result<(), DockerError> {
    engine.act(&["stop", validate_container_ref(id)?])
}

/// Restarts a container (`docker restart <id>`).
pub fn restart_container(engine: &Engine, id: &str) -> Result<(), DockerError> {
    engine.act(&["restart", validate_container_ref(id)?])
}

/// Removes a stopped container (`docker rm <id>` without `--force`).
pub fn remove_container(engine: &Engine, id: &str) -> Result<(), DockerError> {
    let id = validate_container_ref(id)?;
    let state = engine.read(&["inspect", "--format", "{{.State.Status}}", id])?;
    let state = state.trim();
    if !is_stopped_state(state) {
        return Err(DockerError::Other(format!(
            "container {id} is {state}; stop it before removing"
        )));
    }
    engine.act(&["rm", id])
}

/// Builds `docker compose` arguments for a selected project name (`-p`) and
/// ordered config files (`-f`).
pub fn compose_args(
    project_name: Option<&str>,
    config_files: &[String],
    action: &[&str],
) -> Result<Vec<String>, DockerError> {
    let mut args = vec!["compose".to_string()];
    if let Some(name) = project_name {
        let name = validate_project_name(name)?;
        args.push("-p".to_string());
        args.push(name.to_string());
    }
    for file in config_files {
        let file = validate_config_file(file)?;
        args.push("-f".to_string());
        args.push(file.to_string());
    }
    args.extend(action.iter().map(|s| (*s).to_string()));
    Ok(args)
}

/// The files that `docker compose` finds in a folder by itself.
const COMPOSE_FILES: [&str; 4] = [
    "compose.yaml",
    "compose.yml",
    "docker-compose.yaml",
    "docker-compose.yml",
];

/// The given folders that a Compose project can be deployed from. Only a look at the files.
pub fn compose_dirs(paths: Vec<String>) -> Vec<String> {
    paths
        .into_iter()
        .filter(|p| COMPOSE_FILES.iter().any(|f| Path::new(p).join(f).is_file()))
        .collect()
}

/// Starts a specific Compose project detached (`docker compose [-p <name>] [-f <file>...] up -d`).
pub fn compose_up_project(
    project_dir: &Path,
    project_name: Option<&str>,
    config_files: &[String],
) -> Result<(), DockerError> {
    validate_project_dir(project_dir)?;
    let args = compose_args(project_name, config_files, &["up", "-d"])?;
    let out = docker_cmd()
        .current_dir(project_dir)
        .args(&args)
        .output()
        .map_err(map_io_error)?;
    Engine::default().finish(out).map(|_| ())
}

/// Starts a Compose project detached (`docker compose up -d`).
pub fn compose_up(project_dir: &Path) -> Result<(), DockerError> {
    compose_up_project(project_dir, None, &[])
}

/// Stops and removes a specific Compose project's containers without deleting
/// volumes (`docker compose [-p <name>] [-f <file>...] down`).
pub fn compose_down_project(
    project_dir: &Path,
    project_name: Option<&str>,
    config_files: &[String],
) -> Result<(), DockerError> {
    validate_project_dir(project_dir)?;
    let args = compose_args(project_name, config_files, &["down"])?;
    let out = docker_cmd()
        .current_dir(project_dir)
        .args(&args)
        .output()
        .map_err(map_io_error)?;
    Engine::default().finish(out).map(|_| ())
}

/// Stops and removes a Compose project's containers without deleting volumes
/// (`docker compose down`).
pub fn compose_down(project_dir: &Path) -> Result<(), DockerError> {
    compose_down_project(project_dir, None, &[])
}

/// Returns the last `tail` log lines for a container (`docker logs --tail <N> <id>`).
/// Stdout lines are returned before stderr lines; use `follow_logs` for live interleaving.
pub fn container_logs(engine: &Engine, id: &str, tail: u32) -> Result<Vec<String>, DockerError> {
    let id = validate_container_ref(id)?;
    let tail_arg = tail.to_string();
    let out = engine.output(&["logs", "--tail", &tail_arg, id], REMOTE_READ_LIMIT)?;
    if !out.status.success() {
        return Err(engine.error(&String::from_utf8_lossy(&out.stderr)));
    }
    let mut lines = split_lines(&out.stdout);
    lines.extend(split_lines(&out.stderr));
    Ok(lines)
}

/// Streams `docker logs -f --tail <tail> <id>` using the current Tokio runtime,
/// calling `on_line` for each line from stdout and stderr.
pub fn follow_logs<F>(
    engine: &Engine,
    id: &str,
    tail: u32,
    on_line: F,
) -> Result<LogStream, DockerError>
where
    F: FnMut(String) + Send + 'static,
{
    let id = validate_container_ref(id)?;
    let handle = tokio::runtime::Handle::try_current()
        .map_err(|e| DockerError::Other(format!("no tokio runtime: {e}")))?;
    let tail_arg = tail.to_string();
    let mut child = engine
        .cmd()
        .args(["logs", "-f", "--tail", &tail_arg, id])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(map_io_error)?;

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let stop = Arc::new(AtomicBool::new(false));
    let child_slot = Arc::new(Mutex::new(Some(child)));
    let callback = Arc::new(Mutex::new(on_line));

    let stop_bg = stop.clone();
    let engine = engine.clone();
    let child_bg = child_slot.clone();
    let task = handle.spawn_blocking(move || {
        let err_handle = stderr.and_then(|err| {
            let cb = callback.clone();
            std::thread::Builder::new()
                .name("docker-logs-err".into())
                .spawn(move || read_stream(err, &cb, true))
                .ok()
        });
        if let Some(out) = stdout {
            read_stream(out, &callback, false);
        }
        let err_tail = err_handle
            .and_then(|h| h.join().ok())
            .unwrap_or_default();
        let maybe_child = child_bg
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take();
        let Some(mut child) = maybe_child else {
            return Ok(());
        };
        let status = child.wait().map_err(map_io_error)?;
        if stop_bg.load(Ordering::SeqCst) || status.success() {
            Ok(())
        } else {
            Err(engine.error(&err_tail))
        }
    });

    Ok(LogStream {
        stop,
        child: child_slot,
        task: Some(task),
    })
}

/// Path to the JSON file storing per-project agent access settings.
pub fn agent_access_path(data_dir: &Path) -> PathBuf {
    data_dir.join(AGENT_ACCESS_FILE)
}

/// Loads per-project agent access rules from `data_dir`. Missing files return
/// an empty map; corrupt files are moved to `.json.bak` and reset to empty.
pub fn load_agent_access(data_dir: &Path) -> BTreeMap<String, AgentAccess> {
    let path = agent_access_path(data_dir);
    let Ok(text) = std::fs::read_to_string(&path) else {
        return BTreeMap::new();
    };
    match serde_json::from_str::<BTreeMap<String, AgentAccess>>(&text) {
        Ok(map) => map,
        Err(_) => {
            let _ = std::fs::rename(&path, path.with_extension("json.bak"));
            BTreeMap::new()
        }
    }
}

fn store_mutex(dir: &Path) -> Arc<Mutex<()>> {
    static LOCKS: OnceLock<Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>> = OnceLock::new();
    let key = std::fs::canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf());
    let map = LOCKS.get_or_init(|| Mutex::new(HashMap::new()));
    let mut guard = map.lock().unwrap_or_else(|e| e.into_inner());
    guard
        .entry(key)
        .or_insert_with(|| Arc::new(Mutex::new(())))
        .clone()
}

#[cfg(unix)]
struct FsLockGuard {
    file: std::fs::File,
}

#[cfg(unix)]
impl Drop for FsLockGuard {
    fn drop(&mut self) {
        use std::os::unix::io::AsRawFd;
        // SAFETY: `self.file` remains open until after `flock` returns.
        unsafe {
            libc::flock(self.file.as_raw_fd(), libc::LOCK_UN);
        }
    }
}

#[cfg(unix)]
fn acquire_fs_lock(lock_path: &Path) -> Result<FsLockGuard, DockerError> {
    use std::os::unix::io::AsRawFd;
    let file = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(lock_path)
        .map_err(|e| DockerError::Other(format!("open lock {}: {e}", lock_path.display())))?;
    loop {
        // SAFETY: `file` owns a valid open file descriptor.
        let rc = unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX) };
        if rc == 0 {
            return Ok(FsLockGuard { file });
        }
        let err = std::io::Error::last_os_error();
        if err.raw_os_error() != Some(libc::EINTR) {
            return Err(DockerError::Other(format!(
                "lock {}: {err}",
                lock_path.display()
            )));
        }
    }
}

#[cfg(not(unix))]
struct FsLockGuard {
    file: Option<std::fs::File>,
    path: PathBuf,
}

#[cfg(not(unix))]
impl Drop for FsLockGuard {
    fn drop(&mut self) {
        self.file.take();
        let _ = std::fs::remove_file(&self.path);
    }
}

#[cfg(not(unix))]
fn acquire_fs_lock(lock_path: &Path) -> Result<FsLockGuard, DockerError> {
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
    loop {
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(lock_path)
        {
            Ok(file) => {
                return Ok(FsLockGuard {
                    file: Some(file),
                    path: lock_path.to_path_buf(),
                });
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                if std::time::Instant::now() >= deadline {
                    return Err(DockerError::Other(format!(
                        "timed out waiting for lock {}",
                        lock_path.display()
                    )));
                }
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
            Err(e) => {
                return Err(DockerError::Other(format!(
                    "lock {}: {e}",
                    lock_path.display()
                )));
            }
        }
    }
}

pub(crate) fn with_store_lock<T>(
    dir: &Path,
    name: &str,
    f: impl FnOnce() -> Result<T, DockerError>,
) -> Result<T, DockerError> {
    std::fs::create_dir_all(dir)
        .map_err(|e| DockerError::Other(format!("create {}: {e}", dir.display())))?;
    let mutex = store_mutex(dir);
    let _mem = mutex.lock().unwrap_or_else(|e| e.into_inner());
    let _fs = acquire_fs_lock(&dir.join(format!(".{name}.lock")))?;
    f()
}

pub(crate) fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), DockerError> {
    let dir = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    std::fs::create_dir_all(dir)
        .map_err(|e| DockerError::Other(format!("create {}: {e}", dir.display())))?;
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(AGENT_ACCESS_FILE);
    let nonce: u64 = rand::random();
    let tmp = dir.join(format!(".{name}.{}.{nonce:016x}.tmp", std::process::id()));
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let res = (|| -> Result<(), DockerError> {
        let mut file = opts
            .open(&tmp)
            .map_err(|e| DockerError::Other(format!("write {}: {e}", tmp.display())))?;
        file.write_all(bytes)
            .map_err(|e| DockerError::Other(format!("write {}: {e}", tmp.display())))?;
        file.sync_all()
            .map_err(|e| DockerError::Other(format!("sync {}: {e}", tmp.display())))?;
        drop(file);
        std::fs::rename(&tmp, path)
            .map_err(|e| DockerError::Other(format!("rename {}: {e}", path.display())))
    })();
    if res.is_err() {
        let _ = std::fs::remove_file(&tmp);
        return res;
    }
    #[cfg(unix)]
    if let Ok(d) = std::fs::File::open(dir) {
        let _ = d.sync_all();
    }
    Ok(())
}

/// Atomically saves per-project agent access rules into `data_dir`.
pub fn save_agent_access(
    data_dir: &Path,
    settings: &BTreeMap<String, AgentAccess>,
) -> Result<(), DockerError> {
    let text = serde_json::to_string_pretty(settings)
        .map_err(|e| DockerError::Other(format!("serialize agent access: {e}")))?;
    write_atomic(&agent_access_path(data_dir), text.as_bytes())
}

/// Returns the saved agent access for `project`, defaulting to `AgentAccess::None`.
pub fn get_project_agent_access(data_dir: &Path, project: &str) -> AgentAccess {
    load_agent_access(data_dir)
        .get(project)
        .copied()
        .unwrap_or_default()
}

/// Updates the agent access level for a single Compose project under a shared
/// in-process and interprocess lock.
pub fn set_project_agent_access(
    data_dir: &Path,
    project: &str,
    access: AgentAccess,
) -> Result<(), DockerError> {
    let project = project.trim();
    if project.is_empty() {
        return Err(DockerError::Other("project name cannot be empty".into()));
    }
    with_store_lock(data_dir, AGENT_ACCESS_FILE, || {
        let mut settings = load_agent_access(data_dir);
        settings.insert(project.to_string(), access);
        save_agent_access(data_dir, &settings)
    })
}

/// Parses newline-delimited JSON lines from `docker ps -a --format '{{json .}}'`.
pub fn parse_ps(output: &str) -> Vec<ParsedContainer> {
    output
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .filter_map(|line| serde_json::from_str::<RawContainer>(line).ok())
        .map(|raw| {
            let labels = parse_labels(&raw.labels);
            let project = non_empty(labels.get(COMPOSE_PROJECT_LABEL).map(String::as_str));
            let service = non_empty(labels.get(COMPOSE_SERVICE_LABEL).map(String::as_str));
            let working_dir = non_empty(labels.get(COMPOSE_WORKDIR_LABEL).map(String::as_str));
            let config_files = labels
                .get(COMPOSE_CONFIG_FILES_LABEL)
                .map(|s| parse_csv_field(s))
                .unwrap_or_default();
            let health = parse_health(&raw.status);
            let ports = parse_ports(&raw.ports);
            let container = Container {
                id: raw.id.trim().to_string(),
                name: raw.names.trim().trim_start_matches('/').to_string(),
                service,
                project,
                image: raw.image.trim().to_string(),
                state: raw.state.trim().to_string(),
                status: raw.status.trim().to_string(),
                health,
                ports,
                cpu_percent: 0.0,
                mem_percent: 0.0,
                mem_used_bytes: None,
                mem_limit_bytes: None,
                mem_usage: None,
                networks: parse_csv_field(&raw.networks),
                mounts: parse_csv_field(&raw.mounts),
            };
            ParsedContainer {
                container,
                working_dir,
                config_files,
            }
        })
        .collect()
}

/// Parses JSON array or newline-delimited JSON from `docker compose ls --format json`.
pub fn parse_compose_ls(output: &str) -> Vec<ComposeProject> {
    let trimmed = output.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    let raw_items: Vec<RawComposeProject> = if trimmed.starts_with('[') || trimmed == "null" {
        serde_json::from_str::<Option<Vec<RawComposeProject>>>(trimmed)
            .ok()
            .flatten()
            .unwrap_or_default()
    } else {
        trimmed
            .lines()
            .map(str::trim)
            .filter(|line| !line.is_empty())
            .filter_map(|line| serde_json::from_str::<RawComposeProject>(line).ok())
            .collect()
    };
    raw_items
        .into_iter()
        .filter_map(|raw| {
            let name = raw.name.trim().to_string();
            if name.is_empty() {
                return None;
            }
            let config_files = parse_csv_field(&raw.config_files);
            let project_dir = first_parent_dir(&config_files);
            Some(ComposeProject {
                name,
                status: raw.status.trim().to_string(),
                project_dir,
                config_files,
            })
        })
        .collect()
}

/// Parses newline-delimited JSON lines from `docker images --format '{{json .}}'`.
pub fn parse_images(output: &str) -> Vec<ImageInfo> {
    output
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .filter_map(|line| serde_json::from_str::<RawImage>(line).ok())
        .map(|raw| {
            let size = raw.size.trim().to_string();
            let size_bytes = parse_byte_size(&size);
            let digest = clean_optional_field(&raw.digest);
            ImageInfo {
                id: raw.id.trim().to_string(),
                repository: raw.repository.trim().to_string(),
                tag: raw.tag.trim().to_string(),
                size,
                size_bytes,
                created_since: raw.created_since.trim().to_string(),
                created_at: raw.created_at.trim().to_string(),
                digest,
                used_by: Vec::new(),
            }
        })
        .collect()
}

/// Parses newline-delimited JSON lines from `docker volume ls --format '{{json .}}'`.
pub fn parse_volumes(output: &str) -> Vec<VolumeInfo> {
    output
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .filter_map(|line| serde_json::from_str::<RawVolume>(line).ok())
        .map(|raw| {
            let labels = parse_labels(&raw.labels);
            VolumeInfo {
                name: raw.name.trim().to_string(),
                driver: raw.driver.trim().to_string(),
                mountpoint: raw.mountpoint.trim().to_string(),
                scope: raw.scope.trim().to_string(),
                size: clean_optional_field(&raw.size),
                project: non_empty(labels.get(COMPOSE_PROJECT_LABEL).map(String::as_str)),
                used_by: Vec::new(),
            }
        })
        .collect()
}

/// Parses newline-delimited JSON lines from `docker stats --no-stream --format '{{json .}}'`.
pub fn parse_stats(output: &str) -> Vec<ContainerStats> {
    output
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .filter_map(|line| serde_json::from_str::<RawStats>(line).ok())
        .map(|raw| {
            let id = if !raw.id.trim().is_empty() {
                raw.id.trim().to_string()
            } else {
                raw.container.trim().to_string()
            };
            let mem_usage = raw.mem_usage.trim().to_string();
            let (mem_used_bytes, mem_limit_bytes) = parse_mem_usage(&mem_usage);
            ContainerStats {
                id,
                name: raw.name.trim().trim_start_matches('/').to_string(),
                cpu_percent: parse_percent(&raw.cpu_perc),
                mem_percent: parse_percent(&raw.mem_perc),
                mem_usage,
                mem_used_bytes,
                mem_limit_bytes,
                net_io: raw.net_io.trim().to_string(),
                block_io: raw.block_io.trim().to_string(),
                pids: raw.pids.trim().parse::<u64>().ok(),
            }
        })
        .collect()
}

/// Groups containers by Compose project, attaches matching stats and saved
/// agent access levels, and places non-Compose containers in a trailing
/// `standalone` group.
pub fn group_containers(
    projects: &[ComposeProject],
    containers: Vec<ParsedContainer>,
    stats: &[ContainerStats],
    access: &BTreeMap<String, AgentAccess>,
) -> Vec<ComposeGroup> {
    let mut grouped: BTreeMap<String, ComposeGroup> = BTreeMap::new();
    for project in projects {
        grouped.insert(
            project.name.clone(),
            ComposeGroup {
                name: project.name.clone(),
                is_compose: true,
                project_dir: project.project_dir.clone(),
                config_files: project.config_files.clone(),
                status: non_empty(Some(project.status.as_str())),
                agent_access: access.get(&project.name).copied().unwrap_or_default(),
                containers: Vec::new(),
            },
        );
    }

    let mut standalone = Vec::new();
    for parsed in containers {
        let mut container = parsed.container;
        if let Some(stat) = stats.iter().find(|s| stats_matches(&container, s)) {
            container.cpu_percent = stat.cpu_percent;
            container.mem_percent = stat.mem_percent;
            container.mem_used_bytes = stat.mem_used_bytes;
            container.mem_limit_bytes = stat.mem_limit_bytes;
            container.mem_usage = non_empty(Some(stat.mem_usage.as_str()));
        }
        if let Some(project_name) = container.project.clone() {
            let group = grouped
                .entry(project_name.clone())
                .or_insert_with(|| ComposeGroup {
                    name: project_name.clone(),
                    is_compose: true,
                    project_dir: parsed
                        .working_dir
                        .clone()
                        .or_else(|| first_parent_dir(&parsed.config_files)),
                    config_files: parsed.config_files.clone(),
                    status: None,
                    agent_access: access.get(&project_name).copied().unwrap_or_default(),
                    containers: Vec::new(),
                });
            if group.project_dir.is_none() {
                group.project_dir = parsed
                    .working_dir
                    .or_else(|| first_parent_dir(&parsed.config_files));
            }
            if group.config_files.is_empty() && !parsed.config_files.is_empty() {
                group.config_files = parsed.config_files;
            }
            group.containers.push(container);
        } else {
            standalone.push(container);
        }
    }

    let mut result: Vec<ComposeGroup> = grouped
        .into_values()
        .map(|mut g| {
            g.containers.sort_by(|a, b| a.name.cmp(&b.name));
            g
        })
        .collect();
    if !standalone.is_empty() {
        standalone.sort_by(|a, b| a.name.cmp(&b.name));
        result.push(ComposeGroup {
            name: STANDALONE_GROUP.into(),
            is_compose: false,
            project_dir: None,
            config_files: Vec::new(),
            status: None,
            agent_access: access.get(STANDALONE_GROUP).copied().unwrap_or_default(),
            containers: standalone,
        });
    }
    result
}

/// Populates `used_by` on images and volumes from the grouped containers.
pub fn annotate_usage(
    groups: &[ComposeGroup],
    images: &mut [ImageInfo],
    volumes: &mut [VolumeInfo],
) {
    let containers: Vec<&Container> = groups.iter().flat_map(|g| g.containers.iter()).collect();
    for image in images {
        let users: BTreeSet<String> = containers
            .iter()
            .filter(|c| container_uses_image(c, image))
            .map(|c| c.name.clone())
            .collect();
        image.used_by = users.into_iter().collect();
    }
    for volume in volumes {
        let users: BTreeSet<String> = containers
            .iter()
            .filter(|c| c.mounts.iter().any(|m| m == &volume.name))
            .map(|c| c.name.clone())
            .collect();
        volume.used_by = users.into_iter().collect();
    }
}

/// Parses the comma-separated `Ports` string from `docker ps`. Deduplicates
/// matching IPv4/IPv6 wildcard bindings so the UI shows a single chip.
pub fn parse_ports(raw: &str) -> Vec<PortMapping> {
    let mut out = Vec::new();
    for part in raw.split(',').map(str::trim).filter(|p| !p.is_empty()) {
        for entry in parse_port_entry(part) {
            push_dedup_port(&mut out, entry);
        }
    }
    out
}

/// Parses comma-separated `key=value` labels from `docker ps` / `docker volume ls`,
/// preserving commas inside values such as `config_files=/a.yml,/b.yml`.
pub fn parse_labels(raw: &str) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    let mut last_key: Option<String> = None;
    for part in raw.split(',') {
        let part = part.trim();
        if part.is_empty() {
            continue;
        }
        if let Some((key, value)) = part.split_once('=') {
            let key = key.trim();
            if !key.is_empty() && !key.contains(char::is_whitespace) {
                map.insert(key.to_string(), value.trim().to_string());
                last_key = Some(key.to_string());
                continue;
            }
        }
        if let Some(key) = &last_key
            && let Some(prev) = map.get_mut(key)
        {
            prev.push(',');
            prev.push_str(part);
        }
    }
    map
}

/// Extracts container health from `Status`, e.g. `"Up 3 days (healthy)"`.
pub fn parse_health(status: &str) -> ContainerHealth {
    let lower = status.to_ascii_lowercase();
    if lower.contains("(unhealthy)") {
        ContainerHealth::Unhealthy
    } else if lower.contains("(health: starting)") || lower.contains("(starting)") {
        ContainerHealth::Starting
    } else if lower.contains("(healthy)") {
        ContainerHealth::Healthy
    } else {
        ContainerHealth::None
    }
}

/// Parses a percentage string like `"6.20%"`; invalid or `"--"` values yield `0.0`.
pub fn parse_percent(raw: &str) -> f64 {
    let cleaned = raw.trim().trim_end_matches('%').trim();
    match cleaned.parse::<f64>() {
        Ok(val) if val.is_finite() && val >= 0.0 => val,
        _ => 0.0,
    }
}

/// Parses Docker memory usage strings like `"312MiB / 11.7GiB"` into `(used, limit)`.
pub fn parse_mem_usage(raw: &str) -> (Option<u64>, Option<u64>) {
    let Some((used, limit)) = raw.split_once('/') else {
        return (None, None);
    };
    (parse_byte_size(used), parse_byte_size(limit))
}

/// Parses SI (`kB`, `MB`, `GB`) and IEC (`KiB`, `MiB`, `GiB`) sizes into bytes.
pub fn parse_byte_size(raw: &str) -> Option<u64> {
    let s = raw.trim();
    if s.is_empty() || s == "--" || s.eq_ignore_ascii_case("n/a") {
        return None;
    }
    let split_at = s
        .find(|c: char| !c.is_ascii_digit() && c != '.')
        .unwrap_or(s.len());
    let (num_str, unit_str) = s.split_at(split_at);
    if num_str.is_empty() {
        return None;
    }
    let num: f64 = num_str.parse().ok()?;
    if !num.is_finite() || num < 0.0 {
        return None;
    }
    let multiplier = match unit_str.trim() {
        "" | "B" | "b" => 1.0,
        "kB" | "KB" | "kb" => 1_000.0,
        "MB" | "mb" => 1_000_000.0,
        "GB" | "gb" => 1_000_000_000.0,
        "TB" | "tb" => 1_000_000_000_000.0,
        "PB" | "pb" => 1_000_000_000_000_000.0,
        "KiB" | "kib" => 1024.0,
        "MiB" | "mib" => 1024.0_f64.powi(2),
        "GiB" | "gib" => 1024.0_f64.powi(3),
        "TiB" | "tib" => 1024.0_f64.powi(4),
        "PiB" | "pib" => 1024.0_f64.powi(5),
        _ => return None,
    };
    let bytes = num * multiplier;
    bytes.is_finite().then(|| bytes.round() as u64)
}

/// Classifies stderr output from a failed `docker` command.
pub fn classify_error(stderr: &str) -> DockerError {
    let trimmed = stderr.trim();
    let lower = trimmed.to_ascii_lowercase();
    let permission_denied = lower.contains("permission denied");
    let daemon_down = !permission_denied
        && (lower.contains("cannot connect to the docker daemon")
            || lower.contains("is the docker daemon running")
            || lower.contains("docker daemon is not running")
            || lower.contains("failed to connect to the docker api")
            || lower.contains("error during connect")
            || lower.contains("open //./pipe/docker")
            || lower.contains("//./pipe/docker_engine")
            || (lower.contains("dial unix")
                && (lower.contains("no such file or directory")
                    || lower.contains("connection refused")))
            || (lower.contains("docker.sock")
                && (lower.contains("no such file or directory")
                    || lower.contains("connection refused"))));
    if daemon_down {
        DockerError::DaemonDown
    } else if trimmed.is_empty() {
        DockerError::Other("docker command failed".into())
    } else {
        DockerError::Other(trimmed.to_string())
    }
}

fn docker_cmd() -> Command {
    let mut cmd = crate::background::command("docker");
    cmd.stdin(Stdio::null());
    cmd
}

fn map_io_error(err: std::io::Error) -> DockerError {
    if err.kind() == std::io::ErrorKind::NotFound {
        DockerError::NotInstalled
    } else {
        DockerError::Other(format!("docker: {err}"))
    }
}

fn validate_container_ref(id: &str) -> Result<&str, DockerError> {
    let valid = !id.is_empty()
        && !id.starts_with('-')
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-'));
    if valid {
        Ok(id)
    } else {
        Err(DockerError::Other(format!(
            "invalid container id or name: {id}"
        )))
    }
}

fn validate_project_dir(project_dir: &Path) -> Result<(), DockerError> {
    if project_dir.is_dir() {
        Ok(())
    } else {
        Err(DockerError::Other(format!(
            "project directory does not exist: {}",
            project_dir.display()
        )))
    }
}

fn validate_project_name(name: &str) -> Result<&str, DockerError> {
    let valid = !name.is_empty()
        && !name.starts_with('-')
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'));
    if valid {
        Ok(name)
    } else {
        Err(DockerError::Other(format!(
            "invalid compose project name: {name}"
        )))
    }
}

fn validate_config_file(file: &str) -> Result<&str, DockerError> {
    if file.is_empty() || file.starts_with('-') || file.contains('\0') {
        return Err(DockerError::Other(format!(
            "invalid compose config file: {file}"
        )));
    }
    Ok(file)
}

fn is_stopped_state(state: &str) -> bool {
    matches!(
        state.to_ascii_lowercase().as_str(),
        "exited" | "created" | "dead" | "stopped"
    )
}

fn stop_child(stop: &AtomicBool, child_slot: &Mutex<Option<Child>>) {
    stop.store(true, Ordering::SeqCst);
    if let Some(child) = child_slot
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_mut()
    {
        let _ = child.kill();
    }
}

fn read_stream<R, F>(reader: R, callback: &Arc<Mutex<F>>, capture_tail: bool) -> String
where
    R: Read,
    F: FnMut(String),
{
    let mut reader = BufReader::new(reader);
    let mut buf = Vec::new();
    let mut tail = String::new();
    loop {
        buf.clear();
        match reader.read_until(b'\n', &mut buf) {
            Ok(0) | Err(_) => break,
            Ok(_) => {
                while matches!(buf.last(), Some(b'\n' | b'\r')) {
                    buf.pop();
                }
                let line = String::from_utf8_lossy(&buf).into_owned();
                if capture_tail {
                    append_tail(&mut tail, &line);
                }
                let mut cb = callback.lock().unwrap_or_else(|e| e.into_inner());
                cb(line);
            }
        }
    }
    tail
}

fn append_tail(tail: &mut String, line: &str) {
    if !tail.is_empty() {
        tail.push('\n');
    }
    tail.push_str(line);
    if tail.len() > MAX_LOG_ERR_TAIL_BYTES {
        let mut boundary = tail.len() - MAX_LOG_ERR_TAIL_BYTES;
        while !tail.is_char_boundary(boundary) {
            boundary += 1;
        }
        tail.drain(..boundary);
    }
}

fn split_lines(bytes: &[u8]) -> Vec<String> {
    String::from_utf8_lossy(bytes)
        .lines()
        .map(ToOwned::to_owned)
        .collect()
}

fn parse_csv_field(raw: &str) -> Vec<String> {
    raw.split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .collect()
}

fn non_empty(value: Option<&str>) -> Option<String> {
    value
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
}

fn clean_optional_field(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed == "<none>" || trimmed.eq_ignore_ascii_case("n/a") {
        None
    } else {
        Some(trimmed.to_string())
    }
}

fn first_parent_dir(config_files: &[String]) -> Option<String> {
    let first = config_files.first()?;
    let parent = Path::new(first).parent()?;
    (!parent.as_os_str().is_empty()).then(|| parent.display().to_string())
}

fn parse_port_entry(entry: &str) -> Vec<PortMapping> {
    let (host_part, container_part) = match entry.split_once("->") {
        Some((h, c)) => (Some(h.trim()), c.trim()),
        None => (None, entry.trim()),
    };
    let (container_spec, protocol) = match container_part.split_once('/') {
        Some((p, proto)) => (p.trim(), proto.trim().to_ascii_lowercase()),
        None => (container_part, "tcp".to_string()),
    };
    let Some(container_ports) = parse_port_range(container_spec) else {
        return Vec::new();
    };
    let Some(host_part) = host_part else {
        return container_ports
            .into_iter()
            .map(|container_port| PortMapping {
                host_ip: None,
                host_port: None,
                container_port,
                label: format_port_label(None, None, container_port, &protocol),
                protocol: protocol.clone(),
                preview_url: None,
            })
            .collect();
    };
    let (host_ip, host_spec) = match host_part.rsplit_once(':') {
        Some((ip, port)) => (
            non_empty(Some(ip.trim_matches(['[', ']']))),
            port.trim(),
        ),
        None => (None, host_part),
    };
    let Some(host_ports) = parse_port_range(host_spec) else {
        return Vec::new();
    };
    host_ports
        .into_iter()
        .zip(container_ports)
        .map(|(host_port, container_port)| {
            let preview_url = (protocol == "tcp" && is_local_host_ip(host_ip.as_deref()))
                .then(|| format!("http://localhost:{host_port}"));
            PortMapping {
                label: format_port_label(
                    host_ip.as_deref(),
                    Some(host_port),
                    container_port,
                    &protocol,
                ),
                host_ip: host_ip.clone(),
                host_port: Some(host_port),
                container_port,
                protocol: protocol.clone(),
                preview_url,
            }
        })
        .collect()
}

fn parse_port_range(spec: &str) -> Option<Vec<u16>> {
    let spec = spec.trim();
    if let Some((start, end)) = spec.split_once('-') {
        let s: u16 = start.trim().parse().ok()?;
        let e: u16 = end.trim().parse().ok()?;
        if e < s {
            return None;
        }
        let end_capped = s.saturating_add(MAX_PORT_RANGE_EXPAND - 1).min(e);
        Some((s..=end_capped).collect())
    } else {
        Some(vec![spec.parse().ok()?])
    }
}

fn format_port_label(
    host_ip: Option<&str>,
    host_port: Option<u16>,
    container_port: u16,
    protocol: &str,
) -> String {
    let proto_suffix = if protocol == "tcp" {
        String::new()
    } else {
        format!("/{protocol}")
    };
    match host_port {
        Some(hp) if is_local_host_ip(host_ip) => format!("localhost:{hp}{proto_suffix}"),
        Some(hp) => match host_ip {
            Some(ip) if ip.contains(':') => format!("[{ip}]:{hp}{proto_suffix}"),
            Some(ip) => format!("{ip}:{hp}{proto_suffix}"),
            None => format!("localhost:{hp}{proto_suffix}"),
        },
        None => format!("{container_port}{proto_suffix}"),
    }
}

fn push_dedup_port(out: &mut Vec<PortMapping>, entry: PortMapping) {
    if let Some(existing) = out.iter_mut().find(|e| {
        e.host_port == entry.host_port
            && e.container_port == entry.container_port
            && e.protocol == entry.protocol
            && (e.host_ip == entry.host_ip
                || (is_wildcard_ip(e.host_ip.as_deref())
                    && is_wildcard_ip(entry.host_ip.as_deref())))
    }) {
        // Prefer IPv4 wildcard over IPv6 wildcard when Docker lists both.
        if existing.host_ip.as_deref() == Some("::") && entry.host_ip.as_deref() == Some("0.0.0.0")
        {
            *existing = entry;
        }
        return;
    }
    out.push(entry);
}

fn is_local_host_ip(ip: Option<&str>) -> bool {
    matches!(
        ip,
        None | Some("") | Some("0.0.0.0") | Some("::") | Some("127.0.0.1") | Some("::1")
            | Some("localhost")
    )
}

fn is_wildcard_ip(ip: Option<&str>) -> bool {
    matches!(ip, None | Some("") | Some("0.0.0.0") | Some("::"))
}

fn stats_matches(container: &Container, stat: &ContainerStats) -> bool {
    if !stat.id.is_empty() && !container.id.is_empty() {
        if container.id == stat.id {
            return true;
        }
        if container.id.len() >= 12
            && stat.id.len() >= 12
            && (container.id.starts_with(&stat.id) || stat.id.starts_with(&container.id))
        {
            return true;
        }
    }
    !stat.name.is_empty() && container.name == stat.name
}

fn container_uses_image(container: &Container, image: &ImageInfo) -> bool {
    let full_ref = format!("{}:{}", image.repository, image.tag);
    if container.image == full_ref {
        return true;
    }
    if !container.image.contains(':')
        && !container.image.contains('@')
        && format!("{}:latest", container.image) == full_ref
    {
        return true;
    }
    let img_id = image.id.strip_prefix("sha256:").unwrap_or(&image.id);
    let c_id = container
        .image
        .strip_prefix("sha256:")
        .unwrap_or(&container.image);
    img_id.len() >= 12
        && c_id.len() >= 12
        && (img_id.starts_with(c_id) || c_id.starts_with(img_id))
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE_PS: &str = concat!(
        r#"{"ID":"a4b8c1d2e3f4","Names":"acme-crm-api-1","Image":"acme-crm/api:dev","State":"running","Status":"Up 3 days (healthy)","Ports":"0.0.0.0:8000->8000/tcp, [::]:8000->8000/tcp, 5432/tcp","Labels":"com.docker.compose.project=acme-crm,com.docker.compose.service=api,com.docker.compose.project.working_dir=/srv/acme-crm,com.docker.compose.project.config_files=/srv/acme-crm/docker-compose.yml,/srv/acme-crm/override.yml","Networks":"acme-crm_default","Mounts":"acme-crm_uploads"}"#,
        "\n",
        r#"{"ID":"9f4c2a81e3b7","Names":"acme-crm-worker-1","Image":"acme-crm/worker:dev","State":"exited","Status":"Exited (1) 4 minutes ago","Ports":"","Labels":"com.docker.compose.project=acme-crm,com.docker.compose.service=worker","Networks":"acme-crm_default","Mounts":""}"#,
        "\n",
        r#"{"ID":"c7d2e901a4b2","Names":"postgres","Image":"postgres:16-alpine","State":"running","Status":"Up 3 days (healthy)","Ports":"10.0.10.2:5432->5432/tcp","Labels":"com.docker.compose.project=acme-crm,com.docker.compose.service=postgres","Networks":"acme-crm_default","Mounts":"acme-crm_pgdata"}"#,
        "\n",
        r#"{"ID":"111122223333","Names":"scratch","Image":"alpine","State":"running","Status":"Up 5 minutes","Ports":"127.0.0.1:9090->80/tcp","Labels":"","Networks":"bridge","Mounts":""}"#,
        "\n",
    );

    const SAMPLE_COMPOSE_LS: &str = r#"[
        {"Name":"acme-crm","Status":"running(2), exited(1)","ConfigFiles":"/srv/acme-crm/docker-compose.yml,/srv/acme-crm/override.yml"},
        {"Name":"planner","Status":"exited(1)","ConfigFiles":"/srv/planner/docker-compose.yml"}
    ]"#;

    const SAMPLE_IMAGES: &str = concat!(
        r#"{"ID":"sha256:aaaabbbbccccddddeeee","Repository":"acme-crm/api","Tag":"dev","Size":"820MB","CreatedSince":"2 days ago","CreatedAt":"2026-12-18 10:00:00 +0100 CET","Digest":"<none>"}"#,
        "\n",
        r#"{"ID":"sha256:1234567890abcdef1234","Repository":"alpine","Tag":"latest","Size":"7.8MB","CreatedSince":"3 weeks ago","CreatedAt":"2026-11-28 10:00:00 +0100 CET","Digest":"sha256:deadbeef"}"#,
        "\n",
        r#"{"ID":"sha256:ffffffffffff00000000","Repository":"node","Tag":"20-bookworm","Size":"1.2GB","CreatedSince":"4 weeks ago","CreatedAt":"2026-11-20 10:00:00 +0100 CET","Digest":"<none>"}"#,
        "\n",
    );

    const SAMPLE_VOLUMES: &str = concat!(
        r#"{"Name":"acme-crm_pgdata","Driver":"local","Mountpoint":"/var/lib/docker/volumes/acme-crm_pgdata/_data","Scope":"local","Size":"N/A","Labels":"com.docker.compose.project=acme-crm,com.docker.compose.volume=pgdata"}"#,
        "\n",
        r#"{"Name":"old_cache","Driver":"local","Mountpoint":"/var/lib/docker/volumes/old_cache/_data","Scope":"local","Size":"1.1GB","Labels":""}"#,
        "\n",
    );

    const SAMPLE_STATS: &str = concat!(
        r#"{"ID":"a4b8c1d2e3f49999","Name":"acme-crm-api-1","CPUPerc":"6.20%","MemPerc":"2.60%","MemUsage":"312MiB / 11.7GiB","NetIO":"1.2MB / 840kB","BlockIO":"12.3MB / 4.5MB","PIDs":"12"}"#,
        "\n",
        r#"{"ID":"c7d2e901a4b2","Name":"postgres","CPUPerc":"3.40%","MemPerc":"2.30%","MemUsage":"284MiB / 11.7GiB","NetIO":"400kB / 200kB","BlockIO":"5MB / 1MB","PIDs":"8"}"#,
        "\n",
        r#"{"ID":"9f4c2a81e3b7","Name":"acme-crm-worker-1","CPUPerc":"--","MemPerc":"--","MemUsage":"-- / --","NetIO":"--","BlockIO":"--","PIDs":"--"}"#,
        "\n",
    );

    #[test]
    fn parses_ps_compose_grouping_stats_and_usage() {
        let projects = parse_compose_ls(SAMPLE_COMPOSE_LS);
        assert_eq!(projects.len(), 2);
        assert_eq!(projects[0].project_dir.as_deref(), Some("/srv/acme-crm"));
        assert_eq!(
            projects[0].config_files,
            vec!["/srv/acme-crm/docker-compose.yml", "/srv/acme-crm/override.yml"]
        );

        let containers = parse_ps(SAMPLE_PS);
        assert_eq!(containers.len(), 4);
        assert_eq!(containers[0].working_dir.as_deref(), Some("/srv/acme-crm"));
        assert_eq!(
            containers[0].config_files,
            vec!["/srv/acme-crm/docker-compose.yml", "/srv/acme-crm/override.yml"]
        );

        let stats = parse_stats(SAMPLE_STATS);
        assert_eq!(stats.len(), 3);
        assert_eq!(stats[0].cpu_percent, 6.2);
        assert_eq!(stats[0].mem_used_bytes, Some(312 * 1024 * 1024));
        assert_eq!(stats[0].pids, Some(12));
        assert_eq!(stats[2].cpu_percent, 0.0);
        assert_eq!(stats[2].mem_used_bytes, None);

        let mut access = BTreeMap::new();
        access.insert("acme-crm".into(), AgentAccess::ReadLogs);

        let groups = group_containers(&projects, containers, &stats, &access);
        assert_eq!(groups.len(), 3);

        // Compose groups sorted by name, standalone always last.
        assert_eq!(groups[1].name, "planner");
        assert!(groups[1].is_compose);
        assert!(groups[1].containers.is_empty());
        assert_eq!(groups[1].agent_access, AgentAccess::None);

        let crm = &groups[0];
        assert_eq!(crm.name, "acme-crm");
        assert_eq!(crm.agent_access, AgentAccess::ReadLogs);
        assert_eq!(crm.containers.len(), 3);
        let api = &crm.containers[0];
        assert_eq!(api.name, "acme-crm-api-1");
        assert_eq!(api.service.as_deref(), Some("api"));
        assert_eq!(api.health, ContainerHealth::Healthy);
        assert_eq!(api.cpu_percent, 6.2);
        assert_eq!(api.mem_usage.as_deref(), Some("312MiB / 11.7GiB"));
        assert_eq!(api.ports[0].host_port, Some(8000));
        assert_eq!(api.ports[0].container_port, 8000);
        assert_eq!(
            api.ports[0].preview_url.as_deref(),
            Some("http://localhost:8000")
        );
        assert_eq!(api.ports.len(), 2); // 8000 deduped + 5432 exposed

        let standalone = &groups[2];
        assert_eq!(standalone.name, "standalone");
        assert!(!standalone.is_compose);
        assert_eq!(standalone.containers[0].name, "scratch");

        let mut images = parse_images(SAMPLE_IMAGES);
        let mut volumes = parse_volumes(SAMPLE_VOLUMES);
        annotate_usage(&groups, &mut images, &mut volumes);

        assert_eq!(images[0].digest, None);
        assert_eq!(images[0].size_bytes, Some(820_000_000));
        assert_eq!(images[0].used_by, vec!["acme-crm-api-1"]);
        assert_eq!(images[1].digest.as_deref(), Some("sha256:deadbeef"));
        assert_eq!(images[1].used_by, vec!["scratch"]); // "alpine" matched "alpine:latest"
        assert!(images[2].used_by.is_empty());

        assert_eq!(volumes[0].project.as_deref(), Some("acme-crm"));
        assert_eq!(volumes[0].size, None);
        assert_eq!(volumes[0].used_by, vec!["postgres"]);
        assert_eq!(volumes[1].size.as_deref(), Some("1.1GB"));
        assert!(volumes[1].used_by.is_empty());
    }

    #[test]
    fn parses_compose_ls_ndjson_and_empty_input() {
        assert!(parse_compose_ls("").is_empty());
        assert!(parse_compose_ls("[]").is_empty());
        assert!(parse_compose_ls("null").is_empty());
        let ndjson = concat!(
            r#"{"Name":"alpha","Status":"running(1)","ConfigFiles":"/a/docker-compose.yml"}"#,
            "\n",
            r#"{"Name":"beta","Status":"exited(2)","ConfigFiles":"docker-compose.yml"}"#,
            "\nnot json\n",
        );
        let parsed = parse_compose_ls(ndjson);
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0].project_dir.as_deref(), Some("/a"));
        assert_eq!(parsed[1].project_dir, None);
    }

    #[test]
    fn parses_ports_including_ipv6_ranges_and_non_local_binds() {
        let ports = parse_ports(
            "[::]:8000->8000/tcp, 0.0.0.0:8000->8000/tcp, :::8080->80/tcp, 10.0.10.2:5432->5432/tcp, 0.0.0.0:53->53/udp, 6379/tcp, 127.0.0.1:9000-9001->9100-9101/tcp",
        );
        assert_eq!(ports.len(), 7);
        assert_eq!(ports[0].host_ip.as_deref(), Some("0.0.0.0"));
        assert_eq!(ports[0].label, "localhost:8000");
        assert_eq!(
            ports[0].preview_url.as_deref(),
            Some("http://localhost:8000")
        );
        assert_eq!(ports[1].host_port, Some(8080));
        assert_eq!(ports[1].container_port, 80);
        assert_eq!(
            ports[1].preview_url.as_deref(),
            Some("http://localhost:8080")
        );
        assert_eq!(ports[2].label, "10.0.10.2:5432");
        assert_eq!(ports[2].preview_url, None);
        assert_eq!(ports[3].protocol, "udp");
        assert_eq!(ports[3].label, "localhost:53/udp");
        assert_eq!(ports[3].preview_url, None);
        assert_eq!(ports[4].host_port, None);
        assert_eq!(ports[4].container_port, 6379);
        assert_eq!(ports[4].label, "6379");
        assert_eq!(ports[5].host_port, Some(9000));
        assert_eq!(ports[5].container_port, 9100);
        assert_eq!(ports[6].host_port, Some(9001));
        assert_eq!(ports[6].container_port, 9101);
    }

    #[test]
    fn parses_labels_health_percent_and_byte_sizes() {
        let labels = parse_labels(
            "com.docker.compose.project=shop,com.docker.compose.project.config_files=/a/1.yml,/a/2.yml,empty=",
        );
        assert_eq!(labels.get("com.docker.compose.project").map(String::as_str), Some("shop"));
        assert_eq!(
            labels
                .get("com.docker.compose.project.config_files")
                .map(String::as_str),
            Some("/a/1.yml,/a/2.yml")
        );
        assert_eq!(labels.get("empty").map(String::as_str), Some(""));

        assert_eq!(parse_health("Up 2 days (healthy)"), ContainerHealth::Healthy);
        assert_eq!(
            parse_health("Up 2 min (unhealthy)"),
            ContainerHealth::Unhealthy
        );
        assert_eq!(
            parse_health("Up 5 sec (health: starting)"),
            ContainerHealth::Starting
        );
        assert_eq!(parse_health("Exited (0) 3 hours ago"), ContainerHealth::None);

        assert_eq!(parse_percent("12.50%"), 12.5);
        assert_eq!(parse_percent("--"), 0.0);
        assert_eq!(parse_byte_size("0B"), Some(0));
        assert_eq!(parse_byte_size("45.2kB"), Some(45_200));
        assert_eq!(parse_byte_size("312MiB"), Some(327_155_712));
        assert_eq!(parse_byte_size("1.5GB"), Some(1_500_000_000));
        assert_eq!(parse_byte_size("N/A"), None);
        assert_eq!(parse_byte_size("nonsense"), None);
        assert_eq!(
            parse_mem_usage("10MiB / 1GiB"),
            (Some(10 * 1024 * 1024), Some(1024 * 1024 * 1024))
        );
    }

    #[test]
    fn classifies_docker_errors_without_false_positives() {
        assert_eq!(
            classify_error(
                "Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?"
            ),
            DockerError::DaemonDown
        );
        assert_eq!(
            classify_error(
                "error during connect: Get \"http://%2F%2F.%2Fpipe%2Fdocker_engine/v1.45/containers/json\": open //./pipe/docker_engine: The system cannot find the file specified."
            ),
            DockerError::DaemonDown
        );
        assert_eq!(
            classify_error("permission denied while trying to connect to the Docker daemon socket"),
            DockerError::Other(
                "permission denied while trying to connect to the Docker daemon socket".into()
            )
        );
        assert_eq!(
            classify_error("Error response from daemon: No such container: ghost"),
            DockerError::Other("Error response from daemon: No such container: ghost".into())
        );
        assert_eq!(
            map_io_error(std::io::Error::new(std::io::ErrorKind::NotFound, "missing")),
            DockerError::NotInstalled
        );
    }

    #[test]
    fn an_error_of_a_server_gives_its_reason_and_never_blames_this_computer() {
        let server = Engine::remote("ssh://deploy@192.0.2.10").unwrap();
        let ssh = "error during connect: Get \"http://docker.example.com/v1.52/containers/json?all=1\": command [ssh -l deploy -- 192.0.2.10 docker system dial-stdio] has exited with exit status 255, make sure the URL is valid, and Docker 18.09 or later is installed on the remote host: stderr=deploy@192.0.2.10: Permission denied (publickey).\n";
        assert_eq!(
            server.error(ssh),
            DockerError::Other("deploy@192.0.2.10: Permission denied (publickey).".into())
        );
        let tcp = "error during connect: Get \"http://192.0.2.30:2375/v1.52/containers/json?all=1\": dial tcp 192.0.2.30:2375: connect: network is unreachable";
        assert_eq!(
            server.error(tcp),
            DockerError::Other(
                "dial tcp 192.0.2.30:2375: connect: network is unreachable".into()
            )
        );
        assert_eq!(Engine::default().error(tcp), DockerError::DaemonDown);
    }

    #[test]
    fn a_port_of_a_server_never_opens_this_computer() {
        let ports = |raw: &str| {
            let mut ports = parse_ports(raw);
            ports.iter_mut().for_each(|p| move_port_to(p, "192.0.2.10"));
            ports
                .into_iter()
                .map(|p| (p.label, p.preview_url))
                .collect::<Vec<_>>()
        };
        assert_eq!(
            ports("0.0.0.0:8080->80/tcp, 127.0.0.1:9090->90/tcp, 0.0.0.0:53->53/udp, 5432/tcp"),
            vec![
                (":8080".to_string(), Some("http://192.0.2.10:8080".to_string())),
                ("127.0.0.1:9090".to_string(), None),
                (":53/udp".to_string(), None),
                ("5432".to_string(), None),
            ]
        );
    }

    #[test]
    fn persists_agent_access_and_handles_corrupt_file() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("desk-data");
        assert_eq!(get_project_agent_access(&dir, "acme-crm"), AgentAccess::None);

        set_project_agent_access(&dir, "acme-crm", AgentAccess::ReadLogs).unwrap();
        set_project_agent_access(&dir, "shop", AgentAccess::Control).unwrap();
        assert_eq!(
            get_project_agent_access(&dir, "acme-crm"),
            AgentAccess::ReadLogs
        );
        assert_eq!(get_project_agent_access(&dir, "shop"), AgentAccess::Control);
        assert_eq!(
            serde_json::to_string(&AgentAccess::ReadLogs).unwrap(),
            r#""readLogs""#
        );
        assert!(set_project_agent_access(&dir, "   ", AgentAccess::Control).is_err());

        let path = agent_access_path(&dir);
        assert!(!path.with_extension("json.tmp").exists());
        std::fs::write(&path, "{broken").unwrap();
        assert!(load_agent_access(&dir).is_empty());
        assert!(path.with_extension("json.bak").exists());
    }

    #[test]
    fn validates_refs_stopped_states_and_project_dirs() {
        assert!(validate_container_ref("a4b8c1d2e3f4").is_ok());
        assert!(validate_container_ref("acme-crm_api.1").is_ok());
        assert!(validate_container_ref("").is_err());
        assert!(validate_container_ref("--force").is_err());
        assert!(validate_container_ref("bad name").is_err());

        assert!(is_stopped_state("exited"));
        assert!(is_stopped_state("Created"));
        assert!(is_stopped_state("dead"));
        assert!(!is_stopped_state("running"));
        assert!(!is_stopped_state("paused"));
        assert!(!is_stopped_state("restarting"));

        let missing = Path::new("/nonexistent/desk-docker-test-dir");
        assert!(compose_up(missing).is_err());
        assert!(compose_down(missing).is_err());
        assert!(compose_up_project(missing, Some("proj-a"), &[]).is_err());
        assert!(compose_down_project(missing, Some("proj-a"), &[]).is_err());
    }

    #[test]
    fn compose_args_include_explicit_project_name_and_ordered_config_files() {
        let files = vec![
            "/srv/app/compose.base.yml".to_string(),
            "/srv/app/compose.override.yml".to_string(),
        ];
        assert_eq!(
            compose_args(Some("acme-crm_dev"), &files, &["up", "-d"]).unwrap(),
            vec![
                "compose",
                "-p",
                "acme-crm_dev",
                "-f",
                "/srv/app/compose.base.yml",
                "-f",
                "/srv/app/compose.override.yml",
                "up",
                "-d",
            ]
        );
        assert_eq!(
            compose_args(Some("acme-crm_dev"), &files, &["down"]).unwrap(),
            vec![
                "compose",
                "-p",
                "acme-crm_dev",
                "-f",
                "/srv/app/compose.base.yml",
                "-f",
                "/srv/app/compose.override.yml",
                "down",
            ]
        );
        assert_eq!(compose_args(None, &[], &["down"]).unwrap(), vec!["compose", "down"]);
        assert!(compose_args(Some(""), &[], &["down"]).is_err());
        assert!(compose_args(Some("--all"), &[], &["down"]).is_err());
        assert!(compose_args(Some("bad name"), &[], &["down"]).is_err());
        assert!(compose_args(Some("ok"), &["--env-file".into()], &["down"]).is_err());
        assert!(compose_args(Some("ok"), &["a\0b.yml".into()], &["down"]).is_err());
    }

    #[test]
    fn concurrent_agent_access_updates_do_not_lose_entries() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("desk-data");
        let count = 8usize;
        std::thread::scope(|s| {
            let handles: Vec<_> = (0..count)
                .map(|i| {
                    let dir = &dir;
                    s.spawn(move || {
                        set_project_agent_access(dir, &format!("proj-{i}"), AgentAccess::ReadLogs)
                            .unwrap();
                    })
                })
                .collect();
            for h in handles {
                h.join().unwrap();
            }
        });
        let loaded = load_agent_access(&dir);
        assert_eq!(loaded.len(), count);
        for i in 0..count {
            assert_eq!(loaded.get(&format!("proj-{i}")), Some(&AgentAccess::ReadLogs));
        }
        let leftovers: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
            .collect();
        assert!(leftovers.is_empty());
    }

    #[test]
    fn serializes_ui_structs_in_camel_case() {
        let port = PortMapping {
            host_ip: Some("0.0.0.0".into()),
            host_port: Some(8000),
            container_port: 8000,
            protocol: "tcp".into(),
            label: "localhost:8000".into(),
            preview_url: Some("http://localhost:8000".into()),
        };
        let json = serde_json::to_value(&port).unwrap();
        assert_eq!(json["hostIp"], "0.0.0.0");
        assert_eq!(json["hostPort"], 8000);
        assert_eq!(json["containerPort"], 8000);
        assert_eq!(json["previewUrl"], "http://localhost:8000");

        let err = serde_json::to_value(DockerError::DaemonDown).unwrap();
        assert_eq!(err["kind"], "daemonDown");
        let other = serde_json::to_value(DockerError::Other("boom".into())).unwrap();
        assert_eq!(other["kind"], "other");
        assert_eq!(other["message"], "boom");
    }
}
