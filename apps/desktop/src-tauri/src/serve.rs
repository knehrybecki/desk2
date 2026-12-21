//! "Dodaj serwer": installs the small Desk session server (`apps/serve`) on
//! user@host over the owner's own `ssh`, in the user's home, never with sudo,
//! and updates or removes it the same way.
//!
//! Trust model. The host key is read once (`probe`), shown to the owner and
//! pinned into Desk's own known_hosts file only after the owner confirms. Every
//! later ssh call uses that file with `StrictHostKeyChecking=yes`, so a changed
//! key stops the connection with `HOST_KEY_CHANGED`. The session token is made
//! on the server, fetched over the pinned ssh channel and kept in a 0600 file;
//! it is never logged, never in a URL path and never in the repo.
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const KEY_TYPE: &str = "ssh-ed25519";
pub const DEFAULT_DIR: &str = ".desk-serve";

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostKey {
    pub key_type: String,
    pub key_b64: String,
    pub fingerprint: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServeHost {
    pub alias: String,
    pub user: String,
    pub host: String,
    pub port: u16,
    /// Install folder: relative to the user's home, or absolute.
    pub dir: String,
    pub key: HostKey,
    pub version: Option<String>,
}

/// What the UI gets: never the token.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostView {
    pub alias: String,
    pub user: String,
    pub host: String,
    pub port: u16,
    pub fingerprint: String,
    pub version: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct ExecOut {
    pub code: i32,
    pub stdout: String,
    pub stderr: String,
}

/// Runs a command on the host. `SshTransport` shells out to OpenSSH; tests use a fake.
pub trait Transport {
    fn exec(&self, host: &ServeHost, remote: &str, stdin: Option<&[u8]>) -> Result<ExecOut, String>;
}

pub fn validate_target(user: &str, host: &str, port: u16) -> Result<(), String> {
    let atom = |s: &str| !s.is_empty() && s.len() <= 255 && !s.starts_with('-') && s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | ':'));
    if !atom(user) || !atom(host) || port == 0 {
        return Err("Podaj poprawnego użytkownika, host i port SSH.".into());
    }
    Ok(())
}

/// `user@host` or `user@host:port`.
pub fn parse_target(text: &str) -> Result<(String, String, u16), String> {
    let (user, rest) = text.trim().split_once('@').ok_or("Wpisz użytkownik@host.")?;
    let (host, port) = match rest.rsplit_once(':') {
        Some((h, p)) if !h.contains(':') => (h, p.parse::<u16>().map_err(|_| "Nieprawidłowy port.")?),
        _ => (rest, 22),
    };
    validate_target(user, host, port)?;
    Ok((user.into(), host.into(), port))
}

pub fn validate_dir(dir: &str) -> Result<(), String> {
    let ok_chars = !dir.is_empty() && dir.len() <= 200 && dir.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | '/')) && !dir.split('/').any(|p| p == "..");
    let last = dir.trim_end_matches('/').rsplit('/').next().unwrap_or("");
    // The folder is removed on uninstall: only a folder named like ours may be.
    let named = last.trim_start_matches('.').starts_with("desk-serve");
    if !ok_chars || !named {
        return Err("Nieprawidłowy folder instalacji (musi nazywać się desk-serve).".into());
    }
    Ok(())
}

fn remote_dir(dir: &str) -> String {
    if dir.starts_with('/') { dir.to_string() } else { format!("\"$HOME\"/{dir}") }
}
/// Shell prefix that runs the installed binary with its own state folder.
fn remote_bin(dir: &str, args: &str) -> String {
    let d = remote_dir(dir);
    format!("DESK_SERVE_HOME={d} {d}/bin/desk-serve {args}")
}

pub fn host_key_fingerprint(key_b64: &str) -> Result<String, String> {
    let blob = base64::engine::general_purpose::STANDARD.decode(key_b64).map_err(|_| "Nieczytelny klucz hosta.")?;
    let digest = Sha256::digest(&blob);
    Ok(format!("SHA256:{}", base64::engine::general_purpose::STANDARD_NO_PAD.encode(digest)))
}

/// Parses `ssh-keyscan` output, keeping only the ed25519 key.
pub fn parse_keyscan(out: &str) -> Result<HostKey, String> {
    for line in out.lines().filter(|l| !l.starts_with('#')) {
        let parts: Vec<&str> = line.split_whitespace().collect();
        if parts.len() >= 3 && parts[1] == KEY_TYPE {
            return Ok(HostKey { key_type: KEY_TYPE.into(), key_b64: parts[2].into(), fingerprint: host_key_fingerprint(parts[2])? });
        }
    }
    Err("Host nie pokazał klucza ed25519. Desk przypina tylko ten typ klucza.".into())
}

pub fn known_hosts_line(host: &str, port: u16, key: &HostKey) -> String {
    let name = if port == 22 { host.to_string() } else { format!("[{host}]:{port}") };
    format!("{name} {} {}\n", key.key_type, key.key_b64)
}

pub fn probe_with(keyscan: &Path, user: &str, host: &str, port: u16) -> Result<HostKey, String> {
    validate_target(user, host, port)?;
    let out = Command::new(keyscan)
        .args(["-T", "6", "-t", "ed25519", "-p", &port.to_string(), host])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .map_err(|_| "Nie można uruchomić ssh-keyscan.")?;
    parse_keyscan(&String::from_utf8_lossy(&out.stdout)).map_err(|_| format!("Nie udało się odczytać klucza hosta {host}:{port}. Sprawdź adres i czy SSH działa."))
}
pub fn probe(user: &str, host: &str, port: u16) -> Result<HostKey, String> {
    probe_with(Path::new("ssh-keyscan"), user, host, port)
}

/// Maps ssh's stderr to a short code and a message for the owner.
pub fn classify_ssh_error(stderr: &str) -> (&'static str, &'static str) {
    if stderr.contains("REMOTE HOST IDENTIFICATION HAS CHANGED") || stderr.contains("Host key verification failed") || stderr.contains("host key for") {
        ("HOST_KEY_CHANGED", "UWAGA: klucz tego serwera jest inny niż zapamiętany przy dodawaniu. Połączenie zablokowane, bo ktoś mógł się podszyć pod serwer. Jeśli to Ty przeinstalowałeś serwer, usuń go z listy i dodaj ponownie.")
    } else if stderr.contains("Permission denied") {
        ("AUTH_FAILED", "Serwer odrzucił Twój klucz SSH. Sprawdź użytkownika i ssh-agenta (Desk nie czyta plików kluczy).")
    } else if stderr.contains("timed out") || stderr.contains("No route") || stderr.contains("refused") || stderr.contains("Could not resolve") {
        ("UNREACHABLE", "Nie można połączyć się z serwerem. Sprawdź adres, port i sieć.")
    } else {
        ("SSH_FAILED", "Polecenie SSH nie powiodło się.")
    }
}

pub fn ssh_args(host: &ServeHost, known_hosts: &Path) -> Vec<String> {
    vec![
        "-o".into(), format!("UserKnownHostsFile={}", known_hosts.display()),
        "-o".into(), "GlobalKnownHostsFile=/dev/null".into(),
        "-o".into(), "StrictHostKeyChecking=yes".into(),
        "-o".into(), format!("HostKeyAlgorithms={KEY_TYPE}"),
        "-o".into(), "HashKnownHosts=no".into(),
        "-o".into(), "BatchMode=yes".into(),
        "-o".into(), "ForwardAgent=no".into(),
        "-o".into(), "ConnectTimeout=8".into(),
        "-p".into(), host.port.to_string(),
        "-l".into(), host.user.clone(),
    ]
}

pub struct SshTransport {
    pub program: PathBuf,
    pub known_hosts: PathBuf,
    pub timeout: Duration,
    /// Extra ssh options placed before the host (tests pin an identity here).
    pub extra_args: Vec<String>,
}

impl Transport for SshTransport {
    fn exec(&self, host: &ServeHost, remote: &str, stdin: Option<&[u8]>) -> Result<ExecOut, String> {
        validate_target(&host.user, &host.host, host.port)?;
        let mut cmd = Command::new(&self.program);
        cmd.args(ssh_args(host, &self.known_hosts)).args(&self.extra_args).arg(&host.host).arg(remote)
            .stdin(if stdin.is_some() { Stdio::piped() } else { Stdio::null() })
            .stdout(Stdio::piped()).stderr(Stdio::piped());
        let mut child = cmd.spawn().map_err(|_| "Nie można uruchomić SSH.".to_string())?;
        let writer = stdin.map(|data| {
            let mut pipe = child.stdin.take().expect("piped");
            let data = data.to_vec();
            std::thread::spawn(move || { let _ = pipe.write_all(&data); })
        });
        let (mut so, mut se) = (child.stdout.take().expect("piped"), child.stderr.take().expect("piped"));
        let out = std::thread::spawn(move || { let mut b = Vec::new(); let _ = std::io::Read::read_to_end(&mut so, &mut b); b });
        let err = std::thread::spawn(move || { let mut b = Vec::new(); let _ = std::io::Read::read_to_end(&mut se, &mut b); b });
        let start = Instant::now();
        let status = loop {
            match child.try_wait() {
                Ok(Some(s)) => break s,
                Ok(None) if start.elapsed() < self.timeout => std::thread::sleep(Duration::from_millis(15)),
                _ => { let _ = child.kill(); let _ = child.wait(); return Err("Przekroczono czas połączenia SSH.".into()); }
            }
        };
        if let Some(w) = writer { let _ = w.join(); }
        let stdout = String::from_utf8_lossy(&out.join().unwrap_or_default()).into_owned();
        let stderr = String::from_utf8_lossy(&err.join().unwrap_or_default()).into_owned();
        let code = status.code().unwrap_or(-1);
        if code == 255 {
            let (c, m) = classify_ssh_error(&stderr);
            return Err(format!("{c}: {m}"));
        }
        Ok(ExecOut { code, stdout, stderr })
    }
}

/// `Linux x86_64` -> `desk-serve-linux-x86_64`, `Darwin arm64` -> `desk-serve-darwin-aarch64`.
pub fn artifact_name(uname: &str) -> Result<String, String> {
    let mut it = uname.split_whitespace();
    let os = it.next().unwrap_or("").to_ascii_lowercase();
    let arch = match it.next().unwrap_or("") { "arm64" | "aarch64" => "aarch64", "x86_64" | "amd64" => "x86_64", other => return Err(format!("Nieobsługiwana architektura serwera: {other}.")) };
    match os.as_str() {
        "linux" | "darwin" => Ok(format!("desk-serve-{os}-{arch}")),
        _ => Err(format!("Nieobsługiwany system serwera: {os}.")),
    }
}

pub fn sha256_hex(data: &[u8]) -> String {
    Sha256::digest(data).iter().map(|b| format!("{b:02x}")).collect()
}

fn must_ok(r: ExecOut, what: &str) -> Result<ExecOut, String> {
    if r.code == 0 { Ok(r) } else { Err(format!("{what} nie powiodło się (kod {}): {}", r.code, r.stderr.trim())) }
}

/// Where the per-platform server binaries are looked up.
pub fn find_artifact(dirs: &[PathBuf], name: &str) -> Result<Vec<u8>, String> {
    for d in dirs {
        if let Ok(bytes) = std::fs::read(d.join(name)) { return Ok(bytes); }
    }
    Err(format!("Brak pliku serwera {name}. Zbuduj go: cd apps/serve && cargo build --release (na tej platformie) i wskaż folder w DESK_SERVE_ARTIFACTS."))
}

pub struct Installed { pub version: String, pub token: String }
impl std::fmt::Debug for Installed {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { write!(f, "Installed {{ version: {:?}, token: <hidden> }}", self.version) }
}

/// Uploads the binary (checking its hash on the host), starts the server and
/// returns the token. The same call updates an older install: sessions keep
/// running, because they belong to tmux and not to the server process.
pub fn install(t: &dyn Transport, host: &ServeHost, artifacts: &[PathBuf]) -> Result<Installed, String> {
    validate_dir(&host.dir)?;
    let uname = must_ok(t.exec(host, "uname -sm", None)?, "Rozpoznanie systemu")?;
    let name = artifact_name(uname.stdout.trim())?;
    let bytes = find_artifact(artifacts, &name)?;
    let d = remote_dir(&host.dir);
    must_ok(t.exec(host, &format!("umask 077 && mkdir -p {d}/bin && cat > {d}/bin/desk-serve.new && chmod 700 {d}/bin/desk-serve.new"), Some(&bytes))?, "Wysłanie pliku")?;
    let sum = must_ok(t.exec(host, &format!("(sha256sum {d}/bin/desk-serve.new 2>/dev/null || shasum -a 256 {d}/bin/desk-serve.new) | cut -d' ' -f1"), None)?, "Weryfikacja pliku")?;
    if sum.stdout.trim() != sha256_hex(&bytes) {
        let _ = t.exec(host, &format!("rm -f {d}/bin/desk-serve.new"), None);
        return Err("Wysłany plik jest uszkodzony (inna suma kontrolna). Spróbuj ponownie.".into());
    }
    // Stop the old process first, then swap the file, then start the new one.
    let _ = t.exec(host, &remote_bin(&host.dir, "stop"), None);
    must_ok(t.exec(host, &format!("mv -f {d}/bin/desk-serve.new {d}/bin/desk-serve"), None)?, "Podmiana pliku")?;
    must_ok(t.exec(host, &remote_bin(&host.dir, "init"), None)?, "Przygotowanie tokenu")?;
    must_ok(t.exec(host, &remote_bin(&host.dir, "start"), None)?, "Start serwera")?;
    let version = must_ok(t.exec(host, &remote_bin(&host.dir, "version"), None)?, "Odczyt wersji")?.stdout.trim().to_string();
    let token = must_ok(t.exec(host, &remote_bin(&host.dir, "token"), None)?, "Odczyt tokenu")?.stdout.trim().to_string();
    if token.len() < 32 { return Err("Serwer zwrócił nieprawidłowy token.".into()); }
    Ok(Installed { version, token })
}

/// Stops the server and deletes its folder. Sessions are left running unless asked.
pub fn remove(t: &dyn Transport, host: &ServeHost, kill_sessions: bool) -> Result<(), String> {
    validate_dir(&host.dir)?;
    let d = remote_dir(&host.dir);
    if kill_sessions {
        let _ = t.exec(host, &format!("tmux -L desk-serve kill-server 2>/dev/null; true"), None);
    }
    let _ = t.exec(host, &remote_bin(&host.dir, "stop"), None);
    must_ok(t.exec(host, &format!("rm -rf {d}"), None)?, "Usunięcie folderu")?;
    Ok(())
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteSession { pub id: String, pub created: u64, pub attached: u32, pub cwd: String, pub command: String }

pub fn sessions(t: &dyn Transport, host: &ServeHost) -> Result<Vec<RemoteSession>, String> {
    let r = must_ok(t.exec(host, &remote_bin(&host.dir, "list"), None)?, "Lista sesji")?;
    serde_json::from_str(r.stdout.trim()).map_err(|_| "Nieczytelna lista sesji z serwera.".into())
}

pub fn new_session(t: &dyn Transport, host: &ServeHost, name: &str, cwd: Option<&str>) -> Result<(), String> {
    if name.is_empty() || name.len() > 48 || !name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_')) {
        return Err("Nazwa sesji: litery, cyfry, - i _.".into());
    }
    let q = crate::tmux::shell_quote;
    let args = format!("new {} {}", q(name), q(cwd.unwrap_or("")));
    must_ok(t.exec(host, &remote_bin(&host.dir, &args), None)?, "Nowa sesja")?;
    Ok(())
}

/// Command for a local Desk terminal that attaches to the live session on the host.
pub fn attach_command(host: &ServeHost, known_hosts: &Path, session: &str) -> Result<String, String> {
    validate_target(&host.user, &host.host, host.port)?;
    if session.is_empty() || !session.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_')) {
        return Err("Nieprawidłowa nazwa sesji.".into());
    }
    let q = crate::tmux::shell_quote;
    let mut parts = vec!["ssh".to_string(), "-t".into()];
    parts.extend(ssh_args(host, known_hosts).iter().map(|a| q(a)));
    parts.push(q(&host.host));
    parts.push(q(&format!("tmux -L desk-serve attach-session -t ={session}")));
    Ok(parts.join(" "))
}

// ---- storage ----

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct Hosts { hosts: Vec<ServeHost> }

/// Tokens live apart from the host list, in a 0600 file. `Debug` hides them.
#[derive(Clone, Default, Serialize, Deserialize)]
struct Tokens(std::collections::BTreeMap<String, String>);
impl std::fmt::Debug for Tokens {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { write!(f, "Tokens(<{} hidden>)", self.0.len()) }
}

pub struct Store { dir: PathBuf }

fn write_private(path: &Path, data: &[u8]) -> Result<(), String> {
    let tmp = path.with_extension("tmp");
    let _ = std::fs::remove_file(&tmp);
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut opts, 0o600);
    opts.open(&tmp).and_then(|mut f| { f.write_all(data)?; f.sync_all() }).map_err(|e| format!("Zapis nieudany: {e}"))?;
    std::fs::rename(tmp, path).map_err(|e| format!("Zapis nieudany: {e}"))
}

impl Store {
    pub fn new(dir: &Path) -> Self { Self { dir: dir.join("serve") } }
    pub fn known_hosts(&self) -> PathBuf { self.dir.join("known_hosts") }
    fn hosts_path(&self) -> PathBuf { self.dir.join("hosts.json") }
    fn tokens_path(&self) -> PathBuf { self.dir.join("tokens.json") }
    fn ensure(&self) -> Result<(), String> { std::fs::create_dir_all(&self.dir).map_err(|e| format!("Zapis nieudany: {e}")) }
    pub fn hosts(&self) -> Vec<ServeHost> {
        std::fs::read_to_string(self.hosts_path()).ok().and_then(|s| serde_json::from_str::<Hosts>(&s).ok()).map(|h| h.hosts).unwrap_or_default()
    }
    pub fn host(&self, alias: &str) -> Result<ServeHost, String> {
        self.hosts().into_iter().find(|h| h.alias == alias).ok_or_else(|| "Nie znaleziono serwera.".into())
    }
    fn tokens(&self) -> Tokens { std::fs::read_to_string(self.tokens_path()).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default() }
    pub fn token(&self, alias: &str) -> Option<String> { self.tokens().0.get(alias).cloned() }
    pub fn view(&self) -> Vec<HostView> {
        self.hosts().into_iter().map(|h| HostView { alias: h.alias, user: h.user, host: h.host, port: h.port, fingerprint: h.key.fingerprint, version: h.version }).collect()
    }
    /// Pins the key and saves the host. Refuses a second host with the same alias.
    pub fn add(&self, host: &ServeHost) -> Result<(), String> {
        self.ensure()?;
        let mut all = self.hosts();
        if all.iter().any(|h| h.alias == host.alias) { return Err("Ten serwer jest już na liście.".into()); }
        let kh = self.known_hosts();
        let mut text = std::fs::read_to_string(&kh).unwrap_or_default();
        text.push_str(&known_hosts_line(&host.host, host.port, &host.key));
        write_private(&kh, text.as_bytes())?;
        all.push(host.clone());
        write_private(&self.hosts_path(), serde_json::to_string_pretty(&Hosts { hosts: all }).map_err(|e| e.to_string())?.as_bytes())
    }
    pub fn set_token(&self, alias: &str, token: &str, version: &str) -> Result<(), String> {
        self.ensure()?;
        let mut t = self.tokens();
        t.0.insert(alias.into(), token.into());
        write_private(&self.tokens_path(), serde_json::to_string(&t).map_err(|e| e.to_string())?.as_bytes())?;
        let mut all = self.hosts();
        for h in all.iter_mut().filter(|h| h.alias == alias) { h.version = Some(version.into()); }
        write_private(&self.hosts_path(), serde_json::to_string_pretty(&Hosts { hosts: all }).map_err(|e| e.to_string())?.as_bytes())
    }
    /// Forgets the host, its pinned key and its token.
    pub fn forget(&self, alias: &str) -> Result<(), String> {
        let host = self.host(alias)?;
        let all: Vec<_> = self.hosts().into_iter().filter(|h| h.alias != alias).collect();
        write_private(&self.hosts_path(), serde_json::to_string_pretty(&Hosts { hosts: all }).map_err(|e| e.to_string())?.as_bytes())?;
        let mut t = self.tokens();
        t.0.remove(alias);
        write_private(&self.tokens_path(), serde_json::to_string(&t).map_err(|e| e.to_string())?.as_bytes())?;
        let line = known_hosts_line(&host.host, host.port, &host.key);
        let rest: String = std::fs::read_to_string(self.known_hosts()).unwrap_or_default().lines().filter(|l| format!("{l}\n") != line).map(|l| format!("{l}\n")).collect();
        write_private(&self.known_hosts(), rest.as_bytes())
    }
}

pub fn artifact_dirs() -> Vec<PathBuf> {
    let mut v: Vec<PathBuf> = std::env::var_os("DESK_SERVE_ARTIFACTS").map(|p| std::env::split_paths(&p).collect()).unwrap_or_default();
    v.push(crate::env::support_dir().join("serve").join("artifacts"));
    if let Ok(exe) = std::env::current_exe() && let Some(dir) = exe.parent() {
        v.push(dir.join("serve"));
        v.push(dir.join("../Resources/serve"));
    }
    v
}

pub fn ssh_transport(store: &Store) -> SshTransport {
    SshTransport { program: PathBuf::from("ssh"), known_hosts: store.known_hosts(), timeout: Duration::from_secs(90), extra_args: vec![] }
}

/// A running `ssh -N -L` tunnel to the server's loopback port.
pub struct Tunnel { child: std::process::Child, pub local_port: u16 }
impl Drop for Tunnel { fn drop(&mut self) { let _ = self.child.kill(); let _ = self.child.wait(); } }

pub fn open_tunnel(t: &dyn Transport, store: &Store, host: &ServeHost) -> Result<Tunnel, String> {
    let st = must_ok(t.exec(host, &remote_bin(&host.dir, "status"), None)?, "Stan serwera")?;
    let v: serde_json::Value = serde_json::from_str(st.stdout.trim()).map_err(|_| "Nieczytelny stan serwera.")?;
    let remote_port = v["port"].as_u64().filter(|_| v["running"] == true).ok_or("Serwer nie działa. Zaktualizuj go przyciskiem Aktualizuj.")? as u16;
    let local_port = std::net::TcpListener::bind(("127.0.0.1", 0)).and_then(|l| l.local_addr()).map(|a| a.port()).map_err(|e| e.to_string())?;
    let mut args = ssh_args(host, &store.known_hosts());
    args.extend(["-o".into(), "ExitOnForwardFailure=yes".into(), "-N".into(), "-L".into(), format!("127.0.0.1:{local_port}:127.0.0.1:{remote_port}"), host.host.clone()]);
    let mut child = Command::new("ssh").args(args).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::piped()).spawn().map_err(|_| "Nie można uruchomić SSH.")?;
    let start = Instant::now();
    loop {
        if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
            let mut err = String::new();
            if let Some(mut e) = child.stderr.take() { let _ = std::io::Read::read_to_string(&mut e, &mut err); }
            let (c, m) = classify_ssh_error(&err);
            return Err(format!("{c}: {m} (kod {})", status.code().unwrap_or(-1)));
        }
        if std::net::TcpStream::connect_timeout(&([127, 0, 0, 1], local_port).into(), Duration::from_millis(200)).is_ok() { break; }
        if start.elapsed() > Duration::from_secs(12) { let _ = child.kill(); return Err("Tunel SSH nie wystartował.".into()); }
        std::thread::sleep(Duration::from_millis(100));
    }
    Ok(Tunnel { child, local_port })
}

/// The token goes in the URL fragment: browsers never send it to a server or put it in logs.
pub fn web_url(local_port: u16, token: &str) -> String { format!("http://127.0.0.1:{local_port}/#token={token}") }

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    struct Fake { calls: RefCell<Vec<(String, Option<Vec<u8>>)>>, uname: String, sum_override: Option<String>, status: String }
    impl Fake {
        fn new() -> Self { Self { calls: RefCell::new(vec![]), uname: "Linux x86_64".into(), sum_override: None, status: "{\"running\":true,\"port\":4000}".into() } }
        fn cmds(&self) -> Vec<String> { self.calls.borrow().iter().map(|c| c.0.clone()).collect() }
    }
    impl Transport for Fake {
        fn exec(&self, _h: &ServeHost, remote: &str, stdin: Option<&[u8]>) -> Result<ExecOut, String> {
            self.calls.borrow_mut().push((remote.to_string(), stdin.map(|s| s.to_vec())));
            let ok = |s: &str| Ok(ExecOut { code: 0, stdout: s.into(), stderr: String::new() });
            if remote == "uname -sm" { return ok(&self.uname); }
            if remote.contains("sha256sum") { return ok(&self.sum_override.clone().unwrap_or_else(|| sha256_hex(b"BINARY"))); }
            if remote.ends_with(" token") { return ok(&"ab".repeat(32)); }
            if remote.ends_with(" version") { return ok("desk-serve 0.1.0"); }
            if remote.ends_with(" list") { return ok(r#"[{"id":"build","created":1,"attached":2,"cwd":"/srv","command":"zsh"}]"#); }
            if remote.ends_with(" status") { return ok(&self.status); }
            ok("")
        }
    }
    fn key() -> HostKey { HostKey { key_type: KEY_TYPE.into(), key_b64: "AAAAC3NzaC1lZDI1NTE5AAAAIEXAMPLEEXAMPLEEXAMPLEEXAMPLEEXAMPLEEXAMPLE1234".into(), fingerprint: "SHA256:x".into() } }
    fn host() -> ServeHost { ServeHost { alias: "box".into(), user: "dev".into(), host: "box.example.test".into(), port: 22, dir: DEFAULT_DIR.into(), key: key(), version: None } }
    fn artifacts() -> (tempfile::TempDir, Vec<PathBuf>) {
        let d = tempfile::tempdir().unwrap();
        std::fs::write(d.path().join("desk-serve-linux-x86_64"), b"BINARY").unwrap();
        let p = vec![d.path().to_path_buf()];
        (d, p)
    }

    #[test]
    fn target_parsing_and_folder_guard() {
        assert_eq!(parse_target("dev@box.example.test").unwrap(), ("dev".into(), "box.example.test".into(), 22));
        assert_eq!(parse_target("dev@10.0.0.2:2200").unwrap().2, 2200);
        assert!(parse_target("box").is_err());
        assert!(parse_target("-oProxyCommand=x@box").is_err());
        assert!(parse_target("dev@-bad").is_err());
        for ok in [".desk-serve", "desk-serve", "/srv/me/desk-serve", "tools/.desk-serve-2"] { assert!(validate_dir(ok).is_ok(), "{ok}"); }
        for bad in ["", "/", "~", "..", "../desk-serve", "docs", "/home/me", "a b/desk-serve", "$(x)/desk-serve", "desk-serve;rm"] { assert!(validate_dir(bad).is_err(), "{bad}"); }
    }

    #[test]
    fn keyscan_pins_only_ed25519_with_a_sha256_fingerprint() {
        let out = "# box:22\nbox ssh-rsa AAAArsa\nbox ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFoo\n";
        let k = parse_keyscan(out).unwrap();
        assert_eq!(k.key_b64, "AAAAC3NzaC1lZDI1NTE5AAAAIFoo");
        assert!(k.fingerprint.starts_with("SHA256:") && k.fingerprint.len() == 7 + 43);
        assert!(parse_keyscan("box ssh-rsa AAAA\n").is_err());
        assert_eq!(known_hosts_line("box", 22, &k), "box ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFoo\n");
        assert!(known_hosts_line("box", 2200, &k).starts_with("[box]:2200 "));
    }

    #[test]
    fn a_changed_key_is_reported_with_a_clear_warning() {
        let (code, msg) = classify_ssh_error("@@@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @@@");
        assert_eq!(code, "HOST_KEY_CHANGED");
        assert!(msg.starts_with("UWAGA"));
        assert_eq!(classify_ssh_error("Host key verification failed.").0, "HOST_KEY_CHANGED");
        assert_eq!(classify_ssh_error("dev@box: Permission denied (publickey).").0, "AUTH_FAILED");
        assert_eq!(classify_ssh_error("ssh: connect to host box port 22: Connection refused").0, "UNREACHABLE");
        let args = ssh_args(&host(), Path::new("/tmp/kh"));
        assert!(args.contains(&"StrictHostKeyChecking=yes".into()) && args.contains(&"UserKnownHostsFile=/tmp/kh".into()));
        assert!(args.contains(&"GlobalKnownHostsFile=/dev/null".into()) && args.contains(&"ForwardAgent=no".into()));
    }

    #[test]
    fn install_uploads_checks_swaps_and_starts_in_order() {
        let (_d, dirs) = artifacts();
        let f = Fake::new();
        let r = install(&f, &host(), &dirs).unwrap();
        assert_eq!(r.version, "desk-serve 0.1.0");
        assert_eq!(r.token.len(), 64);
        let c = f.cmds();
        assert_eq!(c[0], "uname -sm");
        assert!(c[1].contains("umask 077") && c[1].contains("cat > \"$HOME\"/.desk-serve/bin/desk-serve.new"));
        assert_eq!(f.calls.borrow()[1].1.as_deref(), Some(&b"BINARY"[..]));
        let pos = |needle: &str| c.iter().position(|x| x.contains(needle)).unwrap_or_else(|| panic!("{needle}"));
        assert!(pos("sha256sum") < pos(" stop") && pos(" stop") < pos("mv -f") && pos("mv -f") < pos(" init") && pos(" init") < pos(" start"));
        assert!(!c.iter().any(|x| x.contains("sudo")));
    }

    #[test]
    fn install_refuses_a_corrupt_upload_and_an_unknown_platform() {
        let (_d, dirs) = artifacts();
        let mut f = Fake::new();
        f.sum_override = Some("deadbeef".into());
        assert!(install(&f, &host(), &dirs).unwrap_err().contains("uszkodzony"));
        assert!(!f.cmds().iter().any(|c| c.ends_with(" start") || c.contains("mv -f")));
        let mut f = Fake::new();
        f.uname = "FreeBSD amd64".into();
        assert!(install(&f, &host(), &dirs).is_err());
        let mut f = Fake::new();
        f.uname = "Linux riscv64".into();
        assert!(install(&f, &host(), &dirs).unwrap_err().contains("architektura"));
        assert!(artifact_name("Darwin arm64").unwrap() == "desk-serve-darwin-aarch64");
        let mut bad = host();
        bad.dir = "/".into();
        assert!(install(&Fake::new(), &bad, &dirs).is_err());
    }

    #[test]
    fn remove_stops_the_server_and_deletes_only_its_folder() {
        let f = Fake::new();
        remove(&f, &host(), false).unwrap();
        let c = f.cmds();
        assert!(c[0].ends_with(" stop") && c[1] == "rm -rf \"$HOME\"/.desk-serve");
        assert!(!c.iter().any(|x| x.contains("kill-server")));
        let f = Fake::new();
        remove(&f, &host(), true).unwrap();
        assert!(f.cmds()[0].contains("kill-server"));
        let mut bad = host();
        bad.dir = "/home".into();
        assert!(remove(&Fake::new(), &bad, true).is_err());
    }

    #[test]
    fn lists_sessions_and_builds_an_attach_command() {
        let f = Fake::new();
        let s = sessions(&f, &host()).unwrap();
        assert_eq!(s[0].id, "build");
        assert_eq!(s[0].attached, 2);
        let cmd = attach_command(&host(), Path::new("/tmp/kh dir/known"), "build").unwrap();
        assert!(cmd.starts_with("ssh -t ") && cmd.contains("StrictHostKeyChecking=yes") && cmd.contains("attach-session -t =build"));
        assert!(cmd.contains("'UserKnownHostsFile=/tmp/kh dir/known'"));
        assert!(attach_command(&host(), Path::new("/tmp/kh"), "a;rm -rf /").is_err());
        assert!(new_session(&f, &host(), "x y", None).is_err());
        new_session(&f, &host(), "work", Some("/srv/app")).unwrap();
        assert!(f.cmds().last().unwrap().ends_with("new 'work' '/srv/app'"));
    }

    #[test]
    fn store_pins_the_key_and_keeps_the_token_out_of_everything_else() {
        let d = tempfile::tempdir().unwrap();
        let st = Store::new(d.path());
        st.add(&host()).unwrap();
        assert!(st.add(&host()).is_err());
        assert!(std::fs::read_to_string(st.known_hosts()).unwrap().starts_with("box.example.test ssh-ed25519 "));
        let token = "cd".repeat(32);
        st.set_token("box", &token, "desk-serve 0.1.0").unwrap();
        assert_eq!(st.token("box").as_deref(), Some(token.as_str()));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            for f in ["tokens.json", "hosts.json", "known_hosts"] {
                assert_eq!(std::fs::metadata(d.path().join("serve").join(f)).unwrap().permissions().mode() & 0o777, 0o600, "{f}");
            }
        }
        // The host list, the UI view and Debug output never contain it.
        assert!(!std::fs::read_to_string(d.path().join("serve/hosts.json")).unwrap().contains(&token));
        assert!(!serde_json::to_string(&st.view()).unwrap().contains(&token));
        assert!(!format!("{:?}", st.tokens()).contains(&token));
        assert_eq!(st.view()[0].version.as_deref(), Some("desk-serve 0.1.0"));
        assert_eq!(web_url(5000, &token), format!("http://127.0.0.1:5000/#token={token}"));
        st.forget("box").unwrap();
        assert!(st.hosts().is_empty() && st.token("box").is_none());
        assert!(std::fs::read_to_string(st.known_hosts()).unwrap().is_empty());
    }

    /// A real OpenSSH server on a high loopback port, with throwaway keys and
    /// an install folder inside a temp dir. The install itself is real; only
    /// the uploaded "server" is a tiny script, so this checks the transport,
    /// pinning and the changed-key block, not the Rust server (see apps/serve).
    #[test]
    fn real_sshd_install_pin_and_changed_key_block() {
        let tool = |n: &str| ["/usr/bin", "/usr/sbin", "/opt/homebrew/bin"].iter().map(|d| Path::new(d).join(n)).find(|p| p.exists());
        let (Some(sshd), Some(keygen), Some(keyscan)) = (tool("sshd"), tool("ssh-keygen"), tool("ssh-keyscan")) else { eprintln!("no OpenSSH tools, skipped"); return };
        let tmp = tempfile::tempdir().unwrap();
        let t = tmp.path();
        let gen_key = |name: &str| { assert!(Command::new(&keygen).args(["-q", "-t", "ed25519", "-N", "", "-f"]).arg(t.join(name)).status().unwrap().success()); };
        gen_key("hostkey"); gen_key("client");
        std::fs::copy(t.join("client.pub"), t.join("authorized_keys")).unwrap();
        let port = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap().local_addr().unwrap().port();
        let start_sshd = |hostkey: &str| -> std::process::Child {
            let cfg = t.join("sshd_config");
            std::fs::write(&cfg, format!("Port {port}\nListenAddress 127.0.0.1\nHostKey {}\nPidFile {}\nAuthorizedKeysFile {}\nStrictModes no\nUsePAM no\nPasswordAuthentication no\nKbdInteractiveAuthentication no\nLogLevel ERROR\n", t.join(hostkey).display(), t.join("sshd.pid").display(), t.join("authorized_keys").display())).unwrap();
            let child = Command::new(&sshd).args(["-D", "-f"]).arg(&cfg).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().unwrap();
            for _ in 0..100 { if std::net::TcpStream::connect(("127.0.0.1", port)).is_ok() { return child; } std::thread::sleep(Duration::from_millis(50)); }
            panic!("sshd did not start");
        };
        struct Guard(std::process::Child);
        impl Drop for Guard { fn drop(&mut self) { let _ = self.0.kill(); let _ = self.0.wait(); } }
        let first = Guard(start_sshd("hostkey"));

        let key = probe_with(&keyscan, "me", "127.0.0.1", port).unwrap();
        let expect = String::from_utf8(Command::new(&keygen).arg("-lf").arg(t.join("hostkey.pub")).output().unwrap().stdout).unwrap();
        assert!(expect.contains(&key.fingerprint), "{expect} vs {}", key.fingerprint);

        let user = String::from_utf8(Command::new("id").arg("-un").output().unwrap().stdout).unwrap().trim().to_string();
        let dir = t.join("desk-serve");
        let host = ServeHost { alias: "local".into(), user, host: "127.0.0.1".into(), port, dir: dir.display().to_string(), key, version: None };
        let store = Store::new(t);
        store.add(&host).unwrap();
        let mut tr = ssh_transport(&store);
        tr.extra_args = vec!["-F".into(), "/dev/null".into(), "-i".into(), t.join("client").display().to_string(), "-o".into(), "IdentitiesOnly=yes".into(), "-o".into(), "IdentityAgent=none".into()];

        let uname = String::from_utf8(Command::new("uname").arg("-sm").output().unwrap().stdout).unwrap();
        let art = tempfile::tempdir().unwrap();
        std::fs::write(art.path().join(artifact_name(uname.trim()).unwrap()), "#!/bin/sh\ncase \"$1\" in\n version) echo desk-serve-test;;\n init) mkdir -p \"$DESK_SERVE_HOME\"; [ -f \"$DESK_SERVE_HOME/token\" ] || echo 00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff > \"$DESK_SERVE_HOME/token\";;\n token) cat \"$DESK_SERVE_HOME/token\";;\n list) echo '[{\"id\":\"one\",\"created\":1,\"attached\":0,\"cwd\":\"/\",\"command\":\"sh\"}]';;\nesac\n").unwrap();
        let done = install(&tr, &host, &[art.path().to_path_buf()]).unwrap();
        assert_eq!(done.version, "desk-serve-test");
        assert_eq!(done.token.len(), 64);
        assert!(dir.join("bin/desk-serve").exists());
        assert_eq!(sessions(&tr, &host).unwrap()[0].id, "one");
        // Update runs the same path again.
        install(&tr, &host, &[art.path().to_path_buf()]).unwrap();

        // The host now presents another key on the same address: blocked.
        drop(first);
        gen_key("otherkey");
        let _second = Guard(start_sshd("otherkey"));
        let err = sessions(&tr, &host).unwrap_err();
        assert!(err.starts_with("HOST_KEY_CHANGED: UWAGA"), "{err}");
        assert!(dir.join("bin/desk-serve").exists());
        drop(_second);

        let _third = Guard(start_sshd("hostkey"));
        remove(&tr, &host, false).unwrap();
        assert!(!dir.exists());
    }
}
