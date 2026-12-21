//! Desk-owned, on-demand llama-server package. The archive is verified before
//! it is parsed. The app never runs an installer or resolves an ambient PATH.
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Seek, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use super::model::CANCELLED;

const RELEASE: &str = "b13548";
const ASSET_ROOT: &str = "https://github.com/ggml-org/llama.cpp/releases/download";
const MAX_ARCHIVE: u64 = 64 * 1024 * 1024;
const MAX_UNPACKED: u64 = 256 * 1024 * 1024;
const MAX_ENTRIES: usize = 512;
const VERIFIED: &str = "verified.sha256";

#[derive(Clone, Copy)]
pub struct BundleSpec {
    suffix: &'static str,
    sha256: &'static str,
    server: &'static str,
}

impl BundleSpec {
    fn url(self) -> String {
        format!("{ASSET_ROOT}/{RELEASE}/llama-{RELEASE}-bin-{}", self.suffix)
    }

    fn folder(self) -> String {
        format!("llama-{RELEASE}-{}", &self.sha256[..12])
    }
}

/// SHA-256 subjects from the publisher's release workflow:
/// https://github.com/ggml-org/llama.cpp/attestations/84207119
fn bundle_for(os: &str, arch: &str) -> Option<BundleSpec> {
    let (suffix, sha256) = match (os, arch) {
        ("macos", "aarch64") => (
            "macos-arm64.tar.gz",
            "f636cd17f194e4965781d7f43c45feff663b0bb81afa3563735dfd15deaa6840",
        ),
        ("linux", "x86_64") => (
            "ubuntu-x64.tar.gz",
            "ea0c732567beda2c65be51c31c452db904b911b94f651e3f4c03e265969bb727",
        ),
        ("linux", "aarch64") => (
            "ubuntu-arm64.tar.gz",
            "8118072c05ec0029dbd07fe0ecb95954184336feb565c3f99ff438fb3f5e6ef2",
        ),
        ("windows", "x86_64") => (
            "win-cpu-x64.zip",
            "1513a0fd44d607b42828b6499f56ff6b3c7a94bd91770e8305c90d408f44cbc6",
        ),
        ("windows", "aarch64") => (
            "win-cpu-arm64.zip",
            "140cdff283ec6e5fada521c9cc6325fdffea17ae6bd088ce67c9a65e913d28f1",
        ),
        _ => return None,
    };
    Some(BundleSpec {
        suffix,
        sha256,
        server: if os == "windows" {
            "llama-server.exe"
        } else {
            "llama-server"
        },
    })
}

pub fn current_spec() -> Option<BundleSpec> {
    bundle_for(std::env::consts::OS, std::env::consts::ARCH)
}

fn ordinary_dir(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| m.file_type().is_dir())
}

fn ordinary_file(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| m.file_type().is_file())
}

fn parent_dirs(support: &Path) -> [PathBuf; 2] {
    [
        support.join("guardian"),
        support.join("guardian").join("runtime"),
    ]
}

fn bundle_path(support: &Path, spec: BundleSpec) -> PathBuf {
    parent_dirs(support)[1].join(spec.folder())
}

pub fn installed_server(support: &Path, spec: BundleSpec) -> Option<PathBuf> {
    if !parent_dirs(support).iter().all(|p| ordinary_dir(p)) {
        return None;
    }
    let dir = bundle_path(support, spec);
    let server = dir.join(spec.server);
    let marker = dir.join(VERIFIED);
    if !ordinary_dir(&dir) || !ordinary_file(&server) || !ordinary_file(&marker) {
        return None;
    }
    // Reject redirected dependencies too. This marker only identifies our
    // installation within the app's per-user storage, not a system trust root.
    if fs::read_dir(&dir)
        .ok()?
        .any(|e| !e.is_ok_and(|e| ordinary_file(&e.path())))
    {
        return None;
    }
    let mut digest = String::new();
    File::open(marker)
        .ok()?
        .take(65)
        .read_to_string(&mut digest)
        .ok()?;
    (digest == spec.sha256).then_some(server)
}

fn check_cancel(cancel: &AtomicBool) -> io::Result<()> {
    if cancel.load(Ordering::Acquire) {
        Err(io::Error::other(CANCELLED))
    } else {
        Ok(())
    }
}

pub fn download(
    support: &Path,
    spec: BundleSpec,
    cancel: &AtomicBool,
    progress: impl FnMut(u64, u64),
) -> Result<PathBuf, String> {
    let client = ureq::AgentBuilder::new()
        .https_only(true)
        .redirects(4)
        .try_proxy_from_env(false)
        .timeout_connect(Duration::from_secs(20))
        .timeout_read(Duration::from_secs(45))
        .timeout(Duration::from_secs(180))
        .build();
    install(
        support,
        spec,
        cancel,
        || {
            let response = client.get(&spec.url()).call().map_err(|e| match e {
                ureq::Error::Status(code, _) => format!("Pobieranie runtime: HTTP {code}."),
                ureq::Error::Transport(_) => "Nie można pobrać runtime.".into(),
            })?;
            let size = response
                .header("Content-Length")
                .and_then(|v| v.parse().ok());
            Ok((response.into_reader(), size))
        },
        progress,
    )
}

fn install<R: Read>(
    support: &Path,
    spec: BundleSpec,
    cancel: &AtomicBool,
    fetch: impl FnOnce() -> Result<(R, Option<u64>), String>,
    mut progress: impl FnMut(u64, u64),
) -> Result<PathBuf, String> {
    check_cancel(cancel).map_err(|e| e.to_string())?;
    if let Some(server) = installed_server(support, spec) {
        return Ok(server);
    }
    let parents = parent_dirs(support);
    for dir in &parents {
        match fs::create_dir(dir) {
            Ok(()) => {}
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists && ordinary_dir(dir) => {}
            Err(e) => return Err(format!("Nie można przygotować katalogu runtime: {e}")),
        }
    }
    let dest = bundle_path(support, spec);
    match fs::symlink_metadata(&dest) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => {}
        _ => {
            return Err(
                "Istniejąca instalacja runtime nie przeszła kontroli. Nie została nadpisana."
                    .into(),
            );
        }
    }
    let mut archive = tempfile::tempfile_in(&parents[1]).map_err(|e| e.to_string())?;
    let (mut reader, size) = fetch()?;
    let result = (|| -> io::Result<PathBuf> {
        if size.is_some_and(|n| n == 0 || n > MAX_ARCHIVE) {
            return Err(io::Error::other("nieprawidłowy rozmiar archiwum"));
        }
        let mut bytes = 0u64;
        let mut reported = 0u64;
        let mut digest = Sha256::new();
        let mut buf = vec![0u8; 128 * 1024];
        progress(0, size.unwrap_or(0));
        loop {
            check_cancel(cancel)?;
            let n = reader.read(&mut buf)?;
            if n == 0 {
                break;
            }
            bytes += n as u64;
            if bytes > MAX_ARCHIVE || size.is_some_and(|size| bytes > size) {
                return Err(io::Error::other("przekroczony rozmiar archiwum"));
            }
            archive.write_all(&buf[..n])?;
            digest.update(&buf[..n]);
            if bytes - reported >= 256 * 1024 {
                progress(bytes, size.unwrap_or(0));
                reported = bytes;
            }
        }
        if size.is_some_and(|size| size != bytes)
            || format!("{:x}", digest.finalize()) != spec.sha256
        {
            return Err(io::Error::other("niezgodny rozmiar lub SHA-256 archiwum"));
        }
        archive.rewind()?;
        let stage = tempfile::tempdir_in(&parents[1])?;
        unpack(archive, stage.path(), spec, cancel)?;
        if !ordinary_file(&stage.path().join(spec.server)) {
            return Err(io::Error::other("brak llama-server w archiwum"));
        }
        fs::write(stage.path().join(VERIFIED), spec.sha256)?;
        check_cancel(cancel)?;
        fs::rename(stage.path(), &dest)?;
        progress(bytes, bytes);
        Ok(dest.join(spec.server))
    })();
    result.map_err(|e| format!("Runtime strażnika: {e}"))
}

fn simple_name(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('.')
        && !name.ends_with('.')
        && name.len() <= 120
        && name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'-' | b'_'))
}

fn library_name(name: &str) -> bool {
    simple_name(name)
        && ((name.starts_with("lib")
            && (name.ends_with(".dylib")
                || name.ends_with(".so")
                || name.split_once(".so.").is_some_and(|(_, version)| {
                    !version.is_empty() && version.bytes().all(|b| b.is_ascii_digit() || b == b'.')
                })))
            || (name.ends_with(".dll")
                && !matches!(
                    name.split('.')
                        .next()
                        .unwrap_or("")
                        .to_ascii_uppercase()
                        .as_str(),
                    "CON"
                        | "NUL"
                        | "AUX"
                        | "PRN"
                        | "COM1"
                        | "COM2"
                        | "COM3"
                        | "COM4"
                        | "COM5"
                        | "COM6"
                        | "COM7"
                        | "COM8"
                        | "COM9"
                        | "LPT1"
                        | "LPT2"
                        | "LPT3"
                        | "LPT4"
                        | "LPT5"
                        | "LPT6"
                        | "LPT7"
                        | "LPT8"
                        | "LPT9"
                )))
}

fn copy_exact(reader: impl Read, path: &Path, bytes: u64, cancel: &AtomicBool) -> io::Result<()> {
    let mut file = OpenOptions::new().write(true).create_new(true).open(path)?;
    if io::copy(
        &mut super::model::Cancellable(reader.take(bytes + 1), cancel),
        &mut file,
    )? != bytes
    {
        return Err(io::Error::other("niezgodny rozmiar pliku runtime"));
    }
    Ok(())
}

fn write_entry(
    entry: impl Read,
    dir: &Path,
    name: &str,
    size: u64,
    spec: BundleSpec,
    cancel: &AtomicBool,
) -> io::Result<()> {
    let path = dir.join(name);
    copy_exact(entry, &path, size, cancel)?;
    #[cfg(unix)]
    if name == spec.server {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o700))?;
    }
    let _ = spec;
    Ok(())
}

fn count_bytes(total: &mut u64, bytes: u64) -> io::Result<()> {
    *total = total.saturating_add(bytes);
    if *total > MAX_UNPACKED {
        return Err(io::Error::other("za duże rozpakowane archiwum"));
    }
    Ok(())
}

fn unpack(archive: File, dir: &Path, spec: BundleSpec, cancel: &AtomicBool) -> io::Result<()> {
    if spec.suffix.ends_with(".zip") {
        #[cfg(windows)]
        return unpack_zip(archive, dir, spec, cancel);
        #[cfg(not(windows))]
        return Err(io::Error::other("niewłaściwa platforma archiwum"));
    }
    let mut tar =
        tar::Archive::new(flate2::read::GzDecoder::new(archive).take(MAX_UNPACKED + 1024 * 1024));
    let root = format!("llama-{RELEASE}/");
    let mut names = BTreeSet::new();
    let mut aliases = BTreeMap::new();
    let mut total = 0;
    for (i, entry) in tar.entries()?.enumerate() {
        check_cancel(cancel)?;
        if i >= MAX_ENTRIES {
            return Err(io::Error::other("za dużo wpisów archiwum"));
        }
        let entry = entry?;
        let size = entry.size();
        count_bytes(&mut total, size)?;
        let key = entry.path_bytes();
        let name = std::str::from_utf8(&key).map_err(io::Error::other)?;
        let Some(name) = name.strip_prefix(&root) else {
            continue;
        };
        if name != spec.server && name != "LICENSE" && !library_name(name) {
            continue;
        }
        let name = name.to_string();
        if !names.insert(name.to_ascii_lowercase()) {
            return Err(io::Error::other("powtórzony plik runtime"));
        }
        let typ = entry.header().entry_type();
        if typ.is_file() {
            write_entry(entry, dir, &name, size, spec, cancel)?;
        } else if (typ.is_symlink() || typ.is_hard_link()) && library_name(&name) {
            // Resolve only the vendor archive's flat library aliases. Never
            // create a symlink or use a filesystem path from a link target.
            let link = entry
                .link_name_bytes()
                .ok_or_else(|| io::Error::other("brak nazwy biblioteki"))?;
            let alias = std::str::from_utf8(&link).map_err(io::Error::other)?;
            let alias = alias.strip_prefix(&root).unwrap_or(alias);
            if !library_name(alias) {
                return Err(io::Error::other("błędna nazwa biblioteki"));
            }
            aliases.insert(name, alias.to_owned());
        } else {
            return Err(io::Error::other("niewłaściwy typ wpisu runtime"));
        }
    }
    if tar.into_inner().limit() == 0 {
        return Err(io::Error::other("za duże dane archiwum"));
    }
    for (name, alias) in &aliases {
        let mut base = alias;
        for _ in 0..aliases.len() {
            match aliases.get(base) {
                Some(next) => base = next,
                None => break,
            }
        }
        if aliases.contains_key(base) {
            return Err(io::Error::other("cykl nazw bibliotek runtime"));
        }
        let target = dir.join(base);
        let file = File::open(&target)?;
        let size = file.metadata()?.len();
        count_bytes(&mut total, size)?;
        write_entry(file, dir, name, size, spec, cancel)?;
    }
    Ok(())
}

#[cfg(windows)]
fn unpack_zip(archive: File, dir: &Path, spec: BundleSpec, cancel: &AtomicBool) -> io::Result<()> {
    let mut archive = zip::ZipArchive::new(archive).map_err(io::Error::other)?;
    if archive.len() > MAX_ENTRIES {
        return Err(io::Error::other("za dużo wpisów archiwum"));
    }
    let mut total = 0;
    let mut names = BTreeSet::new();
    for i in 0..archive.len() {
        check_cancel(cancel)?;
        let entry = archive.by_index(i).map_err(io::Error::other)?;
        let size = entry.size();
        count_bytes(&mut total, size)?;
        // zip 9 returns the entry name as a Result (invalid UTF-8 is an error).
        let name = entry.name().map_err(io::Error::other)?.into_owned();
        if name != spec.server && name != "LICENSE" && !library_name(&name) {
            continue;
        }
        if !names.insert(name.to_ascii_lowercase()) || !entry.is_file() || entry.is_symlink() {
            return Err(io::Error::other("błędny lub powtórzony wpis runtime"));
        }
        write_entry(entry, dir, &name, size, spec, cancel)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::{Compression, write::GzEncoder};

    fn fixture() -> Vec<u8> {
        let mut tar = tar::Builder::new(GzEncoder::new(Vec::new(), Compression::fast()));
        for (name, bytes) in [
            ("llama-server", b"fixture binary".as_slice()),
            ("libggml.so.1.0", b"fixture library"),
        ] {
            let mut h = tar::Header::new_gnu();
            h.set_mode(0o644);
            h.set_size(bytes.len() as u64);
            h.set_cksum();
            tar.append_data(&mut h, format!("llama-{RELEASE}/{name}"), bytes)
                .unwrap();
        }
        let mut link = tar::Header::new_gnu();
        link.set_entry_type(tar::EntryType::Symlink);
        link.set_size(0);
        link.set_mode(0o777);
        tar.append_link(
            &mut link,
            format!("llama-{RELEASE}/libggml.so.1"),
            "libggml.so.1.0",
        )
        .unwrap();
        tar.into_inner().unwrap().finish().unwrap()
    }

    #[test]
    fn bundle_specs_are_publisher_pins_not_ambient_executables() {
        let spec = bundle_for("macos", "aarch64").unwrap();
        assert_eq!(spec.sha256.len(), 64);
        assert!(
            spec.url()
                .ends_with("b13548/llama-b13548-bin-macos-arm64.tar.gz")
        );
        assert!(bundle_for("macos", "x86_64").is_none());
        assert!(bundle_for("android", "aarch64").is_none());
        assert!(!library_name("folder/libggml.so"));
    }

    #[test]
    fn digest_is_required_and_only_verified_complete_package_becomes_visible() {
        let tmp = tempfile::tempdir().unwrap();
        let data = fixture();
        let mut spec = BundleSpec {
            suffix: "test.tar.gz",
            sha256: "0000000000000000000000000000000000000000000000000000000000000000",
            server: "llama-server",
        };
        let cancel = AtomicBool::new(false);
        let open = || Ok((data.as_slice(), Some(data.len() as u64)));
        assert!(install(tmp.path(), spec, &cancel, open, |_, _| {}).is_err());
        assert!(!bundle_path(tmp.path(), spec).exists());
        spec.sha256 = Box::leak(format!("{:x}", Sha256::digest(&data)).into_boxed_str());
        let installed = install(tmp.path(), spec, &cancel, open, |_, _| {}).unwrap();
        assert_eq!(fs::read(&installed).unwrap(), b"fixture binary");
        assert_eq!(
            fs::read(installed.with_file_name("libggml.so.1")).unwrap(),
            b"fixture library"
        );
        assert_eq!(installed_server(tmp.path(), spec), Some(installed));
    }

    #[cfg(unix)]
    #[test]
    fn rejects_redirected_managed_directory_before_fetch() {
        let tmp = tempfile::tempdir().unwrap();
        let outside = tmp.path().join("elsewhere");
        fs::create_dir(&outside).unwrap();
        fs::create_dir(tmp.path().join("guardian")).unwrap();
        std::os::unix::fs::symlink(&outside, &parent_dirs(tmp.path())[1]).unwrap();
        let spec = bundle_for("macos", "aarch64").unwrap();
        let cancel = AtomicBool::new(false);
        assert!(
            install(
                tmp.path(),
                spec,
                &cancel,
                || -> Result<(&[u8], Option<u64>), String> {
                    panic!("no fetch on redirected storage")
                },
                |_, _| {}
            )
            .is_err()
        );
        assert_eq!(fs::read_dir(outside).unwrap().count(), 0);
    }

    #[test]
    fn cancellation_and_missing_server_do_not_publish_any_files() {
        let tmp = tempfile::tempdir().unwrap();
        let data = fixture();
        let dummy = BundleSpec {
            suffix: "test.tar.gz",
            sha256: Box::leak(format!("{:x}", Sha256::digest(&data)).into_boxed_str()),
            server: "other-server",
        };
        let cancel = AtomicBool::new(true);
        assert!(
            install(
                tmp.path(),
                dummy,
                &cancel,
                || -> Result<(&[u8], Option<u64>), String> { panic!("no fetch on cancel") },
                |_, _| {}
            )
            .is_err()
        );
        cancel.store(false, Ordering::Release);
        assert!(
            install(
                tmp.path(),
                dummy,
                &cancel,
                || Ok((data.as_slice(), None)),
                |_, _| {}
            )
            .is_err()
        );
        assert!(!bundle_path(tmp.path(), dummy).exists());
    }
}
