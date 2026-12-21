//! Model catalog, on-demand HTTPS downloader, SHA-256 verification, and
//! `llama-server` binary lookup for the local guardian (`<support>/guardian/`).
//!
//! Model weights are never bundled in the installer or committed to the repo.
//! Every file is downloaded to a `NamedTempFile` in the target directory,
//! checked for exact byte length and SHA-256 digest, and only then atomically
//! persisted. Symlinks and directories are rejected.

use super::bundle;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::time::{Duration, SystemTime};
use tempfile::NamedTempFile;

pub const DEFAULT_MODEL_ID: &str = "qwen3.5-0.8b-q4_k_m";
pub const MAX_RAM_BUDGET_MB: u64 = 1024;
pub const DOWNLOAD_EVENT: &str = "guardian://download";
pub(super) const CANCELLED: &str = "Pobieranie przerwano";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ModelSpec {
    pub id: &'static str,
    pub name: &'static str,
    pub repo: &'static str,
    /// Immutable Hugging Face commit. Downloaded bytes must match its LFS pointer.
    pub revision: &'static str,
    pub filename: &'static str,
    pub bytes: u64,
    pub sha256: &'static str,
    pub license: &'static str,
    /// Estimated total RAM in MB including `llama-server`, ctx 2048, and buffers.
    pub estimated_ram_mb: u64,
    pub recommended: bool,
}

impl ModelSpec {
    pub fn url(&self) -> String {
        format!(
            "https://huggingface.co/{}/resolve/{}/{}",
            self.repo, self.revision, self.filename
        )
    }
}

/// Apache 2.0 GGUF candidates estimated to fit the <= 1 GB total RAM budget
/// (model + `llama-server` + `-c 2048 -np 1 --cache-ram 0`). Vision projector
/// (`mmproj`) is intentionally excluded because the guardian is text-only.
/// These estimates are not measured peak RSS and must be validated before release.
pub const CATALOG: [ModelSpec; 2] = [
    ModelSpec {
        id: "qwen3.5-0.8b-q4_k_m",
        name: "Qwen3.5-0.8B (Q4_K_M)",
        repo: "unsloth/Qwen3.5-0.8B-GGUF",
        revision: "ed4bdcdbcce9f095bb49e8759176c64e45fa294b",
        filename: "Qwen3.5-0.8B-Q4_K_M.gguf",
        bytes: 532_517_120,
        sha256: "bd258782e35f7f458f8aced1adc053e6e92e89bc735ba3be89d38a06121dc517",
        license: "Apache-2.0",
        estimated_ram_mb: 850,
        recommended: true,
    },
    ModelSpec {
        id: "qwen3-0.6b-q4_k_m",
        name: "Qwen3-0.6B (Q4_K_M)",
        repo: "unsloth/Qwen3-0.6B-GGUF",
        revision: "f2d6f9ca53a254cc379437c49e4b2eb447f779df",
        filename: "Qwen3-0.6B-Q4_K_M.gguf",
        bytes: 396_705_472,
        sha256: "ac2d97712095a558e31573f62f466a3f9d93990898b0ec79d7c974c1780d524a",
        license: "Apache-2.0",
        estimated_ram_mb: 680,
        recommended: false,
    },
];

pub fn find_spec(model_id: &str) -> Option<&'static ModelSpec> {
    CATALOG.iter().find(|m| m.id == model_id)
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GuardianModelInfo {
    pub id: String,
    pub name: String,
    pub license: String,
    pub size_bytes: u64,
    pub estimated_ram_mb: u64,
    pub recommended: bool,
    /// `"missing" | "downloading" | "ready" | "error"`
    pub state: String,
    /// 0..100
    pub progress: u8,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DownloadEvent {
    pub model_id: String,
    pub part: &'static str,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    /// 0..100
    pub percent: u8,
    pub done: bool,
    pub error: Option<String>,
}

pub(crate) fn percent(done: u64, total: u64) -> u8 {
    if total == 0 {
        return 0;
    }
    (done.min(total) * 100 / total) as u8
}

pub(super) struct Cancellable<'a, R>(pub(super) R, pub(super) &'a AtomicBool);

impl<R: Read> Read for Cancellable<'_, R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.1.load(Ordering::Acquire) {
            return Err(io::Error::other(CANCELLED));
        }
        self.0.read(buf)
    }
}

fn copy_verified(
    mut src: impl Read,
    mut dst: impl Write,
    expected_bytes: u64,
    expected_sha256: &str,
    mut progress: impl FnMut(u64),
) -> io::Result<()> {
    let mut buf = vec![0u8; 128 * 1024];
    let mut hash = Sha256::new();
    let mut len = 0u64;
    let mut reported = 0u64;
    loop {
        let n = src.read(&mut buf)?;
        if n == 0 {
            break;
        }
        len = len.saturating_add(n as u64);
        if len > expected_bytes {
            return Err(io::Error::other("exceeds published size"));
        }
        hash.update(&buf[..n]);
        dst.write_all(&buf[..n])?;
        if len - reported >= 1024 * 1024 && len < expected_bytes {
            progress(len);
            reported = len;
        }
    }
    if len != expected_bytes {
        return Err(io::Error::other(format!(
            "expected {expected_bytes} bytes, got {len}"
        )));
    }
    let digest = format!("{:x}", hash.finalize());
    if !digest.eq_ignore_ascii_case(expected_sha256) {
        return Err(io::Error::other("SHA-256 mismatch"));
    }
    Ok(())
}

pub struct ModelStore {
    support_dir: PathBuf,
    models_dir: PathBuf,
    download_lock: Mutex<()>,
    // Avoid rehashing ~500 MB on every status poll; recheck after restart or mtime change.
    verified: Mutex<HashMap<String, SystemTime>>,
    cancel: AtomicBool,
    inflight_percent: AtomicU8,
    active_model: Mutex<Option<String>>,
    errors: Mutex<HashMap<String, String>>,
}

impl ModelStore {
    pub fn new(support_dir: &Path) -> Self {
        Self {
            support_dir: support_dir.to_path_buf(),
            models_dir: support_dir.join("guardian").join("models"),
            download_lock: Mutex::new(()),
            verified: Mutex::default(),
            cancel: AtomicBool::new(false),
            inflight_percent: AtomicU8::new(0),
            active_model: Mutex::default(),
            errors: Mutex::default(),
        }
    }

    fn managed_directories_safe(&self) -> bool {
        [self.support_dir.join("guardian"), self.models_dir.clone()]
            .iter()
            .all(|p| fs::symlink_metadata(p).is_ok_and(|m| m.file_type().is_dir()))
    }

    fn ensure_model_directory(&self) -> Result<(), String> {
        for path in [self.support_dir.join("guardian"), self.models_dir.clone()] {
            match fs::symlink_metadata(&path) {
                Ok(meta) if meta.file_type().is_dir() => {}
                Ok(_) => return Err("Katalog modelu nie może być dowiązaniem ani plikiem.".into()),
                Err(e) if e.kind() == io::ErrorKind::NotFound => {
                    fs::create_dir(&path).map_err(|e| e.to_string())?
                }
                Err(e) => return Err(e.to_string()),
            }
        }
        Ok(())
    }

    pub fn model_path(&self, spec: &ModelSpec) -> PathBuf {
        self.models_dir.join(spec.filename)
    }

    pub fn runtime_binary(&self) -> Option<PathBuf> {
        bundle::installed_server(&self.support_dir, bundle::current_spec()?)
    }

    pub fn reserve_download(&self, model_id: &str) -> Result<(), String> {
        let mut active = self.active_model.lock().unwrap_or_else(|e| e.into_inner());
        if active.is_some() {
            return Err("Pobieranie modelu strażnika już trwa.".into());
        }
        self.cancel.store(false, Ordering::Release);
        self.inflight_percent.store(0, Ordering::Release);
        *active = Some(model_id.to_string());
        Ok(())
    }

    pub fn finish_download(&self) {
        let mut active = self.active_model.lock().unwrap_or_else(|e| e.into_inner());
        self.inflight_percent.store(0, Ordering::Release);
        *active = None;
    }

    pub fn is_downloading(&self) -> bool {
        self.active_model
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .is_some()
    }

    pub fn is_valid(&self, spec: &ModelSpec) -> bool {
        if !self.managed_directories_safe() {
            return false;
        }
        let path = self.model_path(spec);
        let Ok(meta) = fs::symlink_metadata(&path) else {
            return false;
        };
        if !meta.file_type().is_file() || meta.len() != spec.bytes {
            return false;
        }
        let modified = meta.modified().ok();
        if modified.is_some()
            && self
                .verified
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .get(spec.id)
                .copied()
                == modified
        {
            return true;
        }
        let Ok(file) = File::open(&path) else {
            return false;
        };
        if copy_verified(file, io::sink(), spec.bytes, spec.sha256, |_| {}).is_err() {
            return false;
        }
        if let Some(time) = modified {
            self.verified
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .insert(spec.id.to_string(), time);
        }
        true
    }

    /// Cheap metadata-only check (does not hash the whole file).
    pub fn installed_metadata(&self, model_id: &str) -> bool {
        if !self.managed_directories_safe() {
            return false;
        }
        let Some(spec) = find_spec(model_id) else {
            return false;
        };
        let path = self.model_path(spec);
        fs::symlink_metadata(path).is_ok_and(|m| m.file_type().is_file() && m.len() == spec.bytes)
    }

    pub fn ready_path(&self, model_id: &str) -> Option<PathBuf> {
        let spec = find_spec(model_id)?;
        self.is_valid(spec).then(|| self.model_path(spec))
    }

    pub fn catalog_status(&self) -> Vec<GuardianModelInfo> {
        let active = self
            .active_model
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let errors = self
            .errors
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let inflight = self.inflight_percent.load(Ordering::Acquire);
        CATALOG
            .iter()
            .map(|spec| {
                let ready = self.is_valid(spec);
                let downloading = active.as_deref() == Some(spec.id);
                let error = errors.get(spec.id).cloned();
                let (state, progress) = if downloading {
                    ("downloading", inflight)
                } else if ready {
                    ("ready", 100)
                } else if error.is_some() {
                    ("error", 0)
                } else {
                    ("missing", 0)
                };
                GuardianModelInfo {
                    id: spec.id.to_string(),
                    name: spec.name.to_string(),
                    license: spec.license.to_string(),
                    size_bytes: spec.bytes,
                    estimated_ram_mb: spec.estimated_ram_mb,
                    recommended: spec.recommended,
                    state: state.to_string(),
                    progress,
                    error,
                }
            })
            .collect()
    }

    pub fn cancel(&self, model_id: Option<&str>) -> Result<(), String> {
        if let Some(id) = model_id
            && find_spec(id).is_none()
        {
            return Err(format!("Nieznany model strażnika: {id}"));
        }
        let active = self.active_model.lock().unwrap_or_else(|e| e.into_inner());
        if active.is_some() && (model_id.is_none() || active.as_deref() == model_id) {
            self.cancel.store(true, Ordering::Release);
        }
        Ok(())
    }

    pub fn remove(&self, model_id: &str) -> Result<(), String> {
        let _guard = self
            .download_lock
            .try_lock()
            .map_err(|_| "Pobieranie modelu strażnika już trwa.".to_string())?;
        if !self.managed_directories_safe() {
            return Err("Nieprawidłowy katalog modelu.".into());
        }
        let spec =
            find_spec(model_id).ok_or_else(|| format!("Nieznany model strażnika: {model_id}"))?;
        let active = self
            .active_model
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        if active.as_deref() == Some(model_id) {
            return Err("Nie można usunąć modelu w trakcie pobierania.".into());
        }
        let path = self.model_path(spec);
        match fs::remove_file(&path) {
            Ok(()) => {}
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            Err(e) => return Err(e.to_string()),
        }
        self.verified
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(model_id);
        self.errors
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(model_id);
        Ok(())
    }

    pub fn download_https(
        &self,
        model_id: &str,
        emit: impl FnMut(DownloadEvent),
    ) -> Result<PathBuf, String> {
        let spec =
            find_spec(model_id).ok_or_else(|| format!("Nieznany model strażnika: {model_id}"))?;
        let runtime = bundle::current_spec()
            .ok_or_else(|| "Brak pakietu runtime dla tego systemu.".to_string())?;
        let client = ureq::AgentBuilder::new()
            .https_only(true)
            .redirects(4)
            .try_proxy_from_env(false)
            .timeout_connect(Duration::from_secs(20))
            .timeout_read(Duration::from_secs(60))
            .build();
        let url = spec.url();
        self.install_with_runtime(
            spec,
            || {
                client
                    .get(&url)
                    .call()
                    .map(|r| r.into_reader())
                    .map_err(|e| match e {
                        ureq::Error::Status(code, _) => format!("Pobieranie modelu: HTTP {code}."),
                        ureq::Error::Transport(_) => "Nie można pobrać modelu.".to_string(),
                    })
            },
            |progress| {
                bundle::download(&self.support_dir, runtime, &self.cancel, progress).map(|_| ())
            },
            emit,
        )
    }

    /// Download and verify `spec` using an injectable reader (used in tests).
    #[cfg(test)]
    fn install_spec<R: Read>(
        &self,
        spec: &ModelSpec,
        fetch: impl FnOnce() -> Result<R, String>,
        emit: impl FnMut(DownloadEvent),
    ) -> Result<PathBuf, String> {
        self.reserve_download(spec.id)?;
        self.install_with_runtime(spec, fetch, |_| Ok(()), emit)
    }

    fn install_with_runtime<R: Read>(
        &self,
        spec: &ModelSpec,
        fetch: impl FnOnce() -> Result<R, String>,
        prepare_runtime: impl FnOnce(&mut dyn FnMut(u64, u64)) -> Result<(), String>,
        mut emit: impl FnMut(DownloadEvent),
    ) -> Result<PathBuf, String> {
        let _guard = self.download_lock.lock().unwrap_or_else(|e| e.into_inner());
        self.errors
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(spec.id);

        let mut part = "runtime";
        let result = (|| -> Result<PathBuf, String> {
            if self.cancel.load(Ordering::Acquire) {
                return Err(CANCELLED.into());
            }
            self.ensure_model_directory()?;
            prepare_runtime(&mut |n, total| {
                let progress = percent(n, total);
                self.inflight_percent.store(progress, Ordering::Release);
                emit(DownloadEvent {
                    model_id: spec.id.to_string(),
                    part: "runtime",
                    downloaded_bytes: n,
                    total_bytes: total,
                    percent: progress,
                    done: false,
                    error: None,
                });
            })?;
            part = "model";
            if self.cancel.load(Ordering::Acquire) {
                return Err(CANCELLED.into());
            }
            self.inflight_percent.store(0, Ordering::Release);
            let target = self.model_path(spec);
            if fs::symlink_metadata(&target).is_ok_and(|m| !m.file_type().is_file()) {
                return Err("Plik modelu nie może być dowiązaniem ani katalogiem.".into());
            }
            if self.is_valid(spec) {
                emit(DownloadEvent {
                    model_id: spec.id.to_string(),
                    part,
                    downloaded_bytes: spec.bytes,
                    total_bytes: spec.bytes,
                    percent: 100,
                    done: true,
                    error: None,
                });
                return Ok(target);
            }
            emit(DownloadEvent {
                model_id: spec.id.to_string(),
                part,
                downloaded_bytes: 0,
                total_bytes: spec.bytes,
                percent: 0,
                done: false,
                error: None,
            });
            let mut tmp = NamedTempFile::new_in(&self.models_dir).map_err(|e| e.to_string())?;
            let reader = fetch()?;
            copy_verified(
                Cancellable(reader, &self.cancel),
                &mut tmp,
                spec.bytes,
                spec.sha256,
                |n| {
                    let progress = percent(n, spec.bytes);
                    self.inflight_percent.store(progress, Ordering::Release);
                    emit(DownloadEvent {
                        model_id: spec.id.to_string(),
                        part,
                        downloaded_bytes: n,
                        total_bytes: spec.bytes,
                        percent: progress,
                        done: false,
                        error: None,
                    });
                },
            )
            .map_err(|e| format!("{}: {e}", spec.filename))?;
            if self.cancel.load(Ordering::Acquire) {
                return Err(CANCELLED.into());
            }
            let saved = tmp.persist(&target).map_err(|e| e.to_string())?;
            if let Ok(time) = saved.metadata().and_then(|m| m.modified()) {
                self.verified
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .insert(spec.id.to_string(), time);
            }
            emit(DownloadEvent {
                model_id: spec.id.to_string(),
                part,
                downloaded_bytes: spec.bytes,
                total_bytes: spec.bytes,
                percent: 100,
                done: true,
                error: None,
            });
            Ok(target)
        })();

        self.finish_download();
        if let Err(err) = &result {
            let is_cancel = err.ends_with(CANCELLED);
            if !is_cancel {
                self.errors
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .insert(spec.id.to_string(), err.clone());
            }
            emit(DownloadEvent {
                model_id: spec.id.to_string(),
                part,
                downloaded_bytes: 0,
                total_bytes: 0,
                percent: 0,
                done: true,
                error: if is_cancel { None } else { Some(err.clone()) },
            });
        }
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const TINY_SPEC: ModelSpec = ModelSpec {
        id: "tiny-test",
        name: "Tiny Test",
        repo: "example/tiny",
        revision: "main",
        filename: "tiny.gguf",
        bytes: 3,
        // SHA-256 of "abc"
        sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
        license: "Apache-2.0",
        estimated_ram_mb: 100,
        recommended: false,
    };

    #[test]
    fn catalog_models_stay_under_ram_budget_and_apache_license() {
        assert!(!CATALOG.is_empty());
        assert_eq!(CATALOG.iter().filter(|m| m.recommended).count(), 1);
        for spec in &CATALOG {
            assert_eq!(spec.license, "Apache-2.0");
            assert!(
                spec.estimated_ram_mb <= MAX_RAM_BUDGET_MB,
                "{} exceeds 1 GB budget",
                spec.id
            );
            assert!(spec.bytes < 700 * 1024 * 1024, "{} GGUF too large", spec.id);
            assert_eq!(spec.sha256.len(), 64);
            assert!(spec.sha256.chars().all(|c| c.is_ascii_hexdigit()));
            assert!(spec.url().starts_with("https://huggingface.co/"));
        }
    }

    #[test]
    fn install_rejects_bad_size_bad_hash_and_cleans_temp_files() {
        let tmp = tempfile::tempdir().unwrap();
        let store = ModelStore::new(tmp.path());
        for bad in ["ab", "abcd", "xyz"] {
            let mut events = Vec::new();
            assert!(
                store
                    .install_spec(&TINY_SPEC, || Ok(bad.as_bytes()), |e| events.push(e))
                    .is_err()
            );
            assert_eq!(fs::read_dir(&store.models_dir).unwrap().count(), 0);
            assert!(events.last().unwrap().done);
            assert!(events.last().unwrap().error.is_some());
        }
        assert!(store.errors.lock().unwrap().contains_key(TINY_SPEC.id));
    }

    #[test]
    fn install_verifies_persists_caches_and_skips_repeat() {
        let tmp = tempfile::tempdir().unwrap();
        let store = ModelStore::new(tmp.path());
        let mut events = Vec::new();
        let path = store
            .install_spec(&TINY_SPEC, || Ok("abc".as_bytes()), |e| events.push(e))
            .unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"abc");
        assert!(store.is_valid(&TINY_SPEC));
        assert!(events.last().unwrap().done);
        assert_eq!(events.last().unwrap().percent, 100);

        // Second call sees valid file and skips fetching.
        store
            .install_spec(
                &TINY_SPEC,
                || Err::<&[u8], String>("should not fetch".into()),
                |_| {},
            )
            .unwrap();
    }

    #[test]
    fn cancel_discards_temp_file_without_setting_error() {
        let tmp = tempfile::tempdir().unwrap();
        let store = ModelStore::new(tmp.path());
        let mut events = Vec::new();
        let res = store.install_spec(
            &TINY_SPEC,
            || {
                store.cancel.store(true, Ordering::Release);
                Ok("abc".as_bytes())
            },
            |e| events.push(e),
        );
        assert!(res.unwrap_err().ends_with(CANCELLED));
        assert_eq!(fs::read_dir(&store.models_dir).unwrap().count(), 0);
        assert!(!store.errors.lock().unwrap().contains_key(TINY_SPEC.id));
        assert!(events.last().unwrap().done);
        assert!(events.last().unwrap().error.is_none());
    }

    #[test]
    fn download_slot_is_reserved_before_spawn_and_early_cancel_does_not_fetch() {
        let tmp = tempfile::tempdir().unwrap();
        let store = ModelStore::new(tmp.path());
        store.reserve_download(TINY_SPEC.id).unwrap();
        assert!(store.reserve_download(DEFAULT_MODEL_ID).is_err());
        store.cancel(None).unwrap();
        let err = store.install_with_runtime(
            &TINY_SPEC,
            || -> Result<&[u8], String> { panic!("no model fetch") },
            |_| panic!("no runtime fetch"),
            |_| {},
        );
        assert_eq!(err.unwrap_err(), CANCELLED);
        assert!(!store.is_downloading());
        store.reserve_download(DEFAULT_MODEL_ID).unwrap();
        assert!(!store.cancel.load(Ordering::Acquire));
    }

    #[cfg(unix)]
    #[test]
    fn symlink_is_rejected_for_model() {
        let tmp = tempfile::tempdir().unwrap();
        let store = ModelStore::new(tmp.path());
        let real = tmp.path().join("real.gguf");
        fs::write(&real, b"abc").unwrap();
        fs::create_dir_all(&store.models_dir).unwrap();
        std::os::unix::fs::symlink(&real, store.model_path(&TINY_SPEC)).unwrap();
        assert!(!store.is_valid(&TINY_SPEC));
    }

    #[cfg(unix)]
    #[test]
    fn install_rejects_managed_directory_symlink_without_fetching() {
        let tmp = tempfile::tempdir().unwrap();
        let outside = tmp.path().join("outside");
        fs::create_dir(&outside).unwrap();
        fs::write(outside.join("keep.txt"), b"unchanged").unwrap();
        std::os::unix::fs::symlink(&outside, tmp.path().join("guardian")).unwrap();
        let store = ModelStore::new(tmp.path());
        let result = store.install_spec(
            &TINY_SPEC,
            || -> Result<&[u8], String> { panic!("must not fetch") },
            |_| {},
        );
        assert!(result.is_err());
        assert_eq!(fs::read(outside.join("keep.txt")).unwrap(), b"unchanged");
        assert_eq!(fs::read_dir(&outside).unwrap().count(), 1);
    }
}
