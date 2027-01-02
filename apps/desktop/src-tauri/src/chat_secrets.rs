//! Prywatny magazyn sekretów przekazywanych agentowi bez wklejania do czatu (`/secret`).
//! Wartości trafiają wyłącznie do prywatnych plików w `<app_data_dir>/chat-secrets/`
//! (`0600` na Unixie, ACL właściciela na Windowsie) i znikają po 24h albo po usunięciu.
//! Żadna komenda Tauri nie zwraca wartości sekretu z powrotem do interfejsu.

use rand::RngCore;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager, State};

pub const TTL_MS: i64 = 24 * 60 * 60 * 1000;
const PRUNE_INTERVAL: Duration = Duration::from_secs(15 * 60);
const MAX_LABEL_CHARS: usize = 80;
const MAX_VALUE_BYTES: usize = 64 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SecretMeta {
    pub id: String,
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub conversation_id: Option<String>,
    pub created_at_ms: i64,
    pub expires_at_ms: i64,
    pub revoked: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SecretStatus {
    pub id: String,
    /// "active" | "revoked" | "expired" | "missing"
    pub state: String,
    pub expires_at_ms: Option<i64>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct IndexFile {
    version: u8,
    items: Vec<SecretMeta>,
}

struct Inner {
    items: HashMap<String, SecretMeta>,
    /// Aktywne wartości trzymane wyłącznie w pamięci rdzenia do redakcji odpowiedzi agenta.
    active_values: HashMap<String, String>,
}

pub struct Store {
    dir: PathBuf,
    inner: Mutex<Inner>,
}

pub struct AppSecrets(pub Arc<Store>);

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn is_valid_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

fn random_id() -> String {
    let mut bytes = [0u8; 16];
    rand::rng().fill_bytes(&mut bytes);
    let mut out = String::with_capacity(32);
    for b in bytes {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

fn ensure_private_dir(dir: &Path) -> Result<(), String> {
    if let Ok(meta) = fs::symlink_metadata(dir) {
        if meta.file_type().is_symlink() {
            return Err("Katalog sekretów nie może być dowiązaniem symbolicznym.".into());
        }
        if !meta.is_dir() {
            return Err("Ścieżka katalogu sekretów nie jest katalogiem.".into());
        }
    } else {
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            fs::DirBuilder::new()
                .recursive(true)
                .mode(0o700)
                .create(dir)
                .map_err(|e| format!("Nie udało się utworzyć katalogu sekretów: {e}"))?;
        }
        #[cfg(not(unix))]
        {
            fs::create_dir_all(dir)
                .map_err(|e| format!("Nie udało się utworzyć katalogu sekretów: {e}"))?;
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(dir, fs::Permissions::from_mode(0o700))
            .map_err(|e| format!("Nie udało się ustawić uprawnień katalogu sekretów: {e}"))?;
    }
    #[cfg(windows)]
    {
        restrict_windows_acl(dir)?;
    }
    Ok(())
}

#[cfg(windows)]
fn restrict_windows_acl(path: &Path) -> Result<(), String> {
    let who = crate::background::command("whoami")
        .args(["/user", "/fo", "csv", "/nh"])
        .output()
        .map_err(|e| format!("whoami nie powiodło się: {e}"))?;
    if !who.status.success() {
        return Err(format!("whoami zwróciło błąd {}", who.status));
    }
    let out = String::from_utf8_lossy(&who.stdout);
    let sid = out
        .trim()
        .rsplit(',')
        .next()
        .map(|s| s.trim().trim_matches('"'))
        .filter(|s| {
            s.len() > 4
                && s.starts_with("S-1-")
                && !s.ends_with('-')
                && s[4..].bytes().all(|b| b.is_ascii_digit() || b == b'-')
        })
        .ok_or_else(|| "Nie udało się ustalić SID bieżącego użytkownika Windows.".to_string())?;
    let grant = format!("*{sid}:(F)");
    let status = crate::background::command("icacls")
        .arg(path)
        .args(["/inheritance:r", "/grant:r", &grant])
        .output()
        .map_err(|e| format!("icacls nie powiodło się: {e}"))?;
    if !status.status.success() {
        return Err(format!(
            "icacls zwróciło błąd ({}): {}",
            status.status,
            String::from_utf8_lossy(&status.stderr).trim()
        ));
    }
    Ok(())
}

fn overwrite_and_remove(path: &Path) {
    if let Ok(meta) = fs::symlink_metadata(path) {
        if meta.file_type().is_symlink() {
            let _ = fs::remove_file(path);
            return;
        }
        let len = meta.len() as usize;
        if len > 0
            && let Ok(mut file) = OpenOptions::new().write(true).open(path)
        {
            let zeros = vec![0u8; len.min(MAX_VALUE_BYTES)];
            let _ = file.write_all(&zeros);
            let _ = file.sync_all();
        }
        let _ = fs::remove_file(path);
    }
}

fn sanitize_label(raw: &str) -> Result<String, String> {
    let clean: String = raw
        .trim()
        .chars()
        .filter(|c| !c.is_control())
        .take(MAX_LABEL_CHARS)
        .collect();
    if clean.is_empty() {
        return Err("Podaj nazwę sekretu (np. STRIPE_TEST_KEY).".into());
    }
    Ok(clean)
}

impl Store {
    pub fn new(dir: PathBuf) -> Self {
        let mut items = HashMap::new();
        let index_path = dir.join("index.json");
        if let Ok(raw) = fs::read_to_string(&index_path)
            && let Ok(parsed) = serde_json::from_str::<IndexFile>(&raw)
        {
            for item in parsed.items {
                if is_valid_id(&item.id) {
                    items.insert(item.id.clone(), item);
                }
            }
        }
        Self {
            dir,
            inner: Mutex::new(Inner {
                items,
                active_values: HashMap::new(),
            }),
        }
    }

    pub fn secret_path(&self, id: &str) -> Result<PathBuf, String> {
        if !is_valid_id(id) {
            return Err("Nieprawidłowy identyfikator sekretu.".into());
        }
        Ok(self.dir.join(format!("{id}.secret")))
    }

    fn save_index_locked(&self, items: &HashMap<String, SecretMeta>) -> Result<(), String> {
        ensure_private_dir(&self.dir)?;
        let mut list: Vec<SecretMeta> = items.values().cloned().collect();
        list.sort_by_key(|m| m.created_at_ms);
        let payload = serde_json::to_string_pretty(&IndexFile {
            version: 1,
            items: list,
        })
        .map_err(|e| format!("Błąd serializacji rejestru sekretów: {e}"))?;
        let index_path = self.dir.join("index.json");
        let tmp_path = self.dir.join(format!("index.{}.tmp", random_id()));
        {
            let mut opts = OpenOptions::new();
            opts.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                opts.mode(0o600);
            }
            let mut f = opts
                .open(&tmp_path)
                .map_err(|e| format!("Nie udało się zapisać rejestru sekretów: {e}"))?;
            f.write_all(payload.as_bytes())
                .map_err(|e| format!("Nie udało się zapisać rejestru sekretów: {e}"))?;
            let _ = f.sync_all();
        }
        #[cfg(windows)]
        let _ = restrict_windows_acl(&tmp_path);
        fs::rename(&tmp_path, &index_path).map_err(|e| {
            let _ = fs::remove_file(&tmp_path);
            format!("Nie udało się podmienić rejestru sekretów: {e}")
        })?;
        Ok(())
    }

    pub fn create(
        &self,
        label: &str,
        value: &str,
        conversation_id: Option<String>,
    ) -> Result<SecretMeta, String> {
        self.create_at(label, value, conversation_id, now_ms())
    }

    pub fn create_at(
        &self,
        label: &str,
        value: &str,
        conversation_id: Option<String>,
        now: i64,
    ) -> Result<SecretMeta, String> {
        let label = sanitize_label(label)?;
        if value.trim().is_empty() {
            return Err("Wartość sekretu nie może być pusta.".into());
        }
        if value.len() > MAX_VALUE_BYTES {
            return Err("Wartość sekretu jest za długa (maks. 64 KB).".into());
        }
        ensure_private_dir(&self.dir)?;

        let id = random_id();
        let path = self.secret_path(&id)?;
        {
            let mut opts = OpenOptions::new();
            opts.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                opts.mode(0o600);
            }
            let mut file = opts
                .open(&path)
                .map_err(|e| format!("Nie udało się utworzyć pliku sekretu: {e}"))?;
            file.write_all(value.as_bytes()).map_err(|e| {
                overwrite_and_remove(&path);
                format!("Nie udało się zapisać wartości sekretu: {e}")
            })?;
            let _ = file.sync_all();
        }
        #[cfg(windows)]
        if let Err(e) = restrict_windows_acl(&path) {
            overwrite_and_remove(&path);
            return Err(e);
        }

        let meta = SecretMeta {
            id: id.clone(),
            label,
            conversation_id,
            created_at_ms: now,
            expires_at_ms: now + TTL_MS,
            revoked: false,
        };

        let mut inner = self.inner.lock().unwrap();
        inner.items.insert(id.clone(), meta.clone());
        inner.active_values.insert(id, value.to_string());
        if let Err(e) = self.save_index_locked(&inner.items) {
            inner.items.remove(&meta.id);
            inner.active_values.remove(&meta.id);
            overwrite_and_remove(&path);
            return Err(e);
        }
        Ok(meta)
    }

    pub fn revoke(&self, id: &str) -> Result<SecretMeta, String> {
        let path = self.secret_path(id)?;
        overwrite_and_remove(&path);
        let mut inner = self.inner.lock().unwrap();
        inner.active_values.remove(id);
        let meta = inner
            .items
            .get_mut(id)
            .ok_or_else(|| "Nie znaleziono takiego sekretu.".to_string())?;
        meta.revoked = true;
        let out = meta.clone();
        let _ = self.save_index_locked(&inner.items);
        Ok(out)
    }

    pub fn status(&self, ids: &[String]) -> Vec<SecretStatus> {
        self.status_at(ids, now_ms())
    }

    pub fn status_at(&self, ids: &[String], now: i64) -> Vec<SecretStatus> {
        let inner = self.inner.lock().unwrap();
        ids.iter()
            .map(|id| {
                let Some(meta) = inner.items.get(id) else {
                    return SecretStatus {
                        id: id.clone(),
                        state: "missing".into(),
                        expires_at_ms: None,
                    };
                };
                let state = if meta.revoked {
                    "revoked"
                } else if now >= meta.expires_at_ms {
                    "expired"
                } else if self.secret_path(id).is_ok_and(|p| p.is_file()) {
                    "active"
                } else {
                    "missing"
                };
                SecretStatus {
                    id: id.clone(),
                    state: state.into(),
                    expires_at_ms: Some(meta.expires_at_ms),
                }
            })
            .collect()
    }

    pub fn prune_expired(&self) -> usize {
        self.prune_expired_at(now_ms())
    }

    pub fn prune_expired_at(&self, now: i64) -> usize {
        let mut removed = 0usize;
        let mut inner = self.inner.lock().unwrap();
        let expired_ids: Vec<String> = inner
            .items
            .values()
            .filter(|m| m.revoked || now >= m.expires_at_ms)
            .map(|m| m.id.clone())
            .collect();
        for id in expired_ids {
            if let Ok(path) = self.secret_path(&id)
                && path.exists()
            {
                overwrite_and_remove(&path);
                removed += 1;
            }
            inner.active_values.remove(&id);
        }
        if removed > 0 {
            let _ = self.save_index_locked(&inner.items);
        }
        removed
    }

    /// Buduje krótki opis dla agenta zawierający wyłącznie nazwę i lokalną ścieżkę pliku.
    pub fn format_prompt_note(&self, ids: &[String]) -> Option<String> {
        if ids.is_empty() {
            return None;
        }
        let now = now_ms();
        let inner = self.inner.lock().unwrap();
        let mut lines = Vec::new();
        for id in ids {
            let Some(meta) = inner.items.get(id) else {
                continue;
            };
            if meta.revoked || now >= meta.expires_at_ms {
                continue;
            }
            let Ok(path) = self.secret_path(id) else {
                continue;
            };
            if !path.is_file() {
                continue;
            }
            lines.push(format!(
                "[Sekret: {} — wartość zapisana lokalnie w {}. Użyj jej bezpośrednio z pliku (np. w zmiennej środowiskowej lub poleceniu) i nigdy nie wypisuj jej w odpowiedzi ani w logach.]",
                meta.label,
                path.display()
            ));
        }
        if lines.is_empty() {
            None
        } else {
            Some(lines.join("\n"))
        }
    }

    /// Zastępuje wszystkie aktywne wartości sekretów w podanym tekście przez `[REDACTED]`.
    pub fn redact_active(&self, text: &str) -> String {
        let inner = self.inner.lock().unwrap();
        if inner.active_values.is_empty() {
            return text.to_string();
        }
        let mut out = text.to_string();
        for val in inner.active_values.values() {
            if val.len() >= 4 && out.contains(val.as_str()) {
                out = out.replace(val.as_str(), "[REDACTED]");
            }
        }
        out
    }
}

pub fn setup(app: &AppHandle, support: &Path) {
    let store = Arc::new(Store::new(support.join("chat-secrets")));
    store.prune_expired();
    let bg = Arc::clone(&store);
    std::thread::spawn(move || loop {
        std::thread::sleep(PRUNE_INTERVAL);
        bg.prune_expired();
    });
    app.manage(AppSecrets(store));
}

#[tauri::command]
pub fn chat_secret_create(
    secrets: State<'_, AppSecrets>,
    label: String,
    value: String,
    conversation_id: Option<String>,
) -> Result<SecretMeta, String> {
    secrets.0.create(&label, &value, conversation_id)
}

#[tauri::command]
pub fn chat_secret_revoke(
    secrets: State<'_, AppSecrets>,
    id: String,
) -> Result<SecretMeta, String> {
    secrets.0.revoke(&id)
}

#[tauri::command]
pub fn chat_secret_status(
    secrets: State<'_, AppSecrets>,
    ids: Vec<String>,
) -> Vec<SecretStatus> {
    secrets.0.status(&ids)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn creates_private_file_without_leaking_value_to_index() {
        let tmp = TempDir::new().unwrap();
        let store = Store::new(tmp.path().join("chat-secrets"));
        let secret_val = "sk_test_super_secret_value_999";
        let meta = store
            .create_at("STRIPE_TEST_KEY", secret_val, Some("conv-1".into()), 1_000)
            .unwrap();
        assert_eq!(meta.label, "STRIPE_TEST_KEY");
        assert!(!meta.revoked);

        let path = store.secret_path(&meta.id).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), secret_val);

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let dmode = fs::metadata(tmp.path().join("chat-secrets"))
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            let fmode = fs::metadata(&path).unwrap().permissions().mode() & 0o777;
            assert_eq!(dmode, 0o700);
            assert_eq!(fmode, 0o600);
        }

        let index = fs::read_to_string(tmp.path().join("chat-secrets/index.json")).unwrap();
        assert!(!index.contains(secret_val));
        assert!(index.contains("STRIPE_TEST_KEY"));
    }

    #[test]
    fn rejects_invalid_ids_and_symlink_dir() {
        let tmp = TempDir::new().unwrap();
        let store = Store::new(tmp.path().join("chat-secrets"));
        assert!(store.secret_path("../outside").is_err());
        assert!(store.secret_path("SHORT").is_err());

        #[cfg(unix)]
        {
            let target = tmp.path().join("real");
            fs::create_dir_all(&target).unwrap();
            let link = tmp.path().join("link-secrets");
            std::os::unix::fs::symlink(&target, &link).unwrap();
            let bad = Store::new(link);
            assert!(bad.create_at("KEY", "val12345", None, 1_000).is_err());
        }
    }

    #[test]
    fn ttl_pruning_and_immediate_revoke_delete_file_and_stop_redacting() {
        let tmp = TempDir::new().unwrap();
        let store = Store::new(tmp.path().join("chat-secrets"));
        let val = "ghp_secretTokenValue123456";
        let m1 = store.create_at("GITHUB_TOKEN", val, None, 10_000).unwrap();
        assert_eq!(
            store.redact_active(&format!("Agent wypisał {val} przypadkiem")),
            "Agent wypisał [REDACTED] przypadkiem"
        );

        let p1 = store.secret_path(&m1.id).unwrap();
        assert!(p1.is_file());
        store.revoke(&m1.id).unwrap();
        assert!(!p1.exists());
        assert_eq!(store.status_at(&[m1.id.clone()], 10_001)[0].state, "revoked");

        let m2 = store.create_at("EXPIRING_KEY", "exp_val_12345", None, 20_000).unwrap();
        let p2 = store.secret_path(&m2.id).unwrap();
        assert_eq!(store.prune_expired_at(20_000 + TTL_MS - 1), 0);
        assert!(p2.is_file());
        assert_eq!(store.prune_expired_at(20_000 + TTL_MS), 1);
        assert!(!p2.exists());
        assert_eq!(store.status_at(&[m2.id], 20_000 + TTL_MS)[0].state, "expired");
    }

    #[test]
    fn prompt_note_contains_path_and_never_value() {
        let tmp = TempDir::new().unwrap();
        let store = Store::new(tmp.path().join("chat-secrets"));
        let val = "very_secret_api_password";
        let meta = store.create_at("DB_PASS", val, None, 1_000).unwrap();
        let note = store.format_prompt_note(&[meta.id.clone()]).unwrap();
        assert!(note.contains("DB_PASS"));
        assert!(note.contains(".secret"));
        assert!(!note.contains(val));
    }
}
