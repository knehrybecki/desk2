//! Resumable, pinned model downloads. Partial files are never inference models.
use super::tts::ReverbPart;
use serde::{Deserialize, Serialize};
use std::{fs::{self, File, OpenOptions}, io::{self, Read, Write}, path::{Path, PathBuf}, sync::atomic::{AtomicBool, Ordering}};

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Range { pub start: u64, pub etag: String }
pub(super) struct Response<R> {
    pub status: u16,
    pub etag: Option<String>,
    pub content_range: Option<String>,
    pub body: R,
}

#[derive(Serialize, Deserialize)]
struct Metadata { url: String, sha256: String, bytes: u64, etag: String }

fn paths(part: &ReverbPart, dir: &Path) -> (PathBuf, PathBuf) {
    (dir.join(format!(".{}.part", part.name)), dir.join(format!(".{}.part.json", part.name)))
}

fn regular(path: &Path) -> Result<Option<u64>, String> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_file() => Ok(Some(meta.len())),
        Ok(_) => Err("Plik pobierania nie jest zwykłym plikiem".into()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

fn open(path: &Path, write: bool) -> Result<File, String> {
    let mut options = OpenOptions::new();
    options.read(true).write(write).create(write);
    #[cfg(unix)] {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW).mode(0o600);
    }
    options.open(path).map_err(|e| e.to_string())
}

fn strong_etag(value: &str) -> bool {
    value.len() >= 2 && value.len() <= 512 && value.starts_with('"') && value.ends_with('"')
        && !value.chars().any(|c| c.is_control())
}

fn saved_range(part: &ReverbPart, url: &str, dir: &Path) -> Result<Option<Range>, String> {
    let (data, meta) = paths(part, dir);
    let size = regular(&data)?;
    let meta_size = regular(&meta)?;
    let (Some(size), Some(meta_size)) = (size, meta_size) else { return Ok(None); };
    if size == 0 || size > part.bytes || meta_size > 4096 { return Ok(None); }
    let Ok(meta) = serde_json::from_reader::<_, Metadata>(open(&meta, false)?.take(4096)) else { return Ok(None); };
    Ok((meta.url == url && Some(meta.sha256.as_str()) == part.sha256 && meta.bytes == part.bytes
        && strong_etag(&meta.etag)).then_some(Range { start: size, etag: meta.etag }))
}

pub(super) fn partial_bytes(part: &ReverbPart, url: &str, dir: &Path) -> u64 {
    saved_range(part, url, dir).ok().flatten().map_or(0, |r| r.start)
}

fn discard(part: &ReverbPart, dir: &Path) -> Result<(), String> {
    for path in [paths(part, dir).0, paths(part, dir).1] {
        if regular(&path)?.is_some() { fs::remove_file(path).map_err(|e| e.to_string())?; }
    }
    Ok(())
}

fn save_metadata(part: &ReverbPart, url: &str, etag: &str, dir: &Path) -> Result<(), String> {
    let meta = Metadata { url: url.into(), sha256: part.sha256.unwrap_or_default().into(), bytes: part.bytes, etag: etag.into() };
    let mut file = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
    serde_json::to_writer(&mut file, &meta).map_err(|e| e.to_string())?;
    file.as_file().sync_all().map_err(|e| e.to_string())?;
    file.persist(paths(part, dir).1).map_err(|e| e.to_string())?;
    Ok(())
}

fn publish(part: &ReverbPart, dir: &Path) -> Result<(), String> {
    let (data, meta) = paths(part, dir);
    if let Err(e) = part.copy_verified(open(&data, false)?, io::sink(), |_| {}) {
        discard(part, dir)?;
        return Err(e.to_string());
    }
    // Inference only sees the complete, hash-verified file, never a partial.
    regular(&dir.join(part.name))?;
    fs::rename(data, dir.join(part.name)).map_err(|e| e.to_string())?;
    if regular(&meta)?.is_some() { fs::remove_file(meta).map_err(|e| e.to_string())?; }
    Ok(())
}

pub(super) fn transfer<R: Read>(
    part: &ReverbPart, url: &str, dir: &Path, cancel: &AtomicBool,
    fetch: &mut impl FnMut(&str, Option<&Range>) -> Result<Response<R>, String>,
    progress: &mut impl FnMut(u64),
) -> Result<(), String> {
    if part.sha256.is_none() { return Err("Brak sumy SHA-256 modelu".into()); }
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let mut range = saved_range(part, url, dir)?;
    if range.as_ref().is_some_and(|r| r.start == part.bytes) {
        if publish(part, dir).is_ok() { progress(part.bytes); return Ok(()); }
        range = None;
    }
    if range.is_none() { discard(part, dir)?; }
    // A changed entity, invalid range, or 416 gets one full restart, not a loop.
    for attempt in 0..2 {
        if cancel.load(Ordering::Acquire) { return Err("Pobieranie przerwano".into()); }
        progress(range.as_ref().map_or(0, |r| r.start));
        let response = fetch(url, range.as_ref())?;
        let append = response.status == 206 && range.as_ref().is_some_and(|r| {
            response.etag.as_deref() == Some(r.etag.as_str())
                && response.content_range.as_deref() == Some(format!("bytes {}-{}/{}", r.start, part.bytes - 1, part.bytes).as_str())
        });
        if response.status != 200 && !append {
            if attempt == 0 && range.is_some() && matches!(response.status, 206 | 416) {
                discard(part, dir)?; range = None; continue;
            }
            return Err(format!("Pobieranie Reverb: HTTP {} lub nieprawidłowy zakres", response.status));
        }
        let mut size = if append { range.as_ref().unwrap().start } else { 0 };
        if !append { discard(part, dir)?; }
        let etag = response.etag.filter(|e| strong_etag(e));
        let mut file = open(&paths(part, dir).0, true)?;
        if append {
            use std::io::{Seek, SeekFrom};
            file.seek(SeekFrom::Start(size)).map_err(|e| e.to_string())?;
        } else { file.set_len(0).map_err(|e| e.to_string())?; }
        if let Some(etag) = &etag { save_metadata(part, url, etag, dir)?; }
        let mut body = response.body;
        let result = (|| {
            let mut buffer = vec![0; 128 * 1024];
            loop {
                if cancel.load(Ordering::Acquire) { return Err("Pobieranie przerwano".to_string()); }
                let count = body.read(&mut buffer).map_err(|e| e.to_string())?;
                if count == 0 { break; }
                if size + count as u64 > part.bytes { return Err("exceeds published size".into()); }
                file.write_all(&buffer[..count]).map_err(|e| e.to_string())?;
                size += count as u64;
                progress(size);
            }
            if size != part.bytes { return Err(format!("expected {} bytes, got {size}", part.bytes)); }
            Ok(())
        })();
        file.sync_all().map_err(|e| e.to_string())?;
        drop(file);
        if let Err(e) = result {
            if etag.is_none() || e == "exceeds published size" { discard(part, dir)?; }
            return Err(e);
        }
        return publish(part, dir);
    }
    Err("Nie udało się wznowić pobierania Reverb".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, io::{self, Cursor}, sync::atomic::Ordering};
    const PART: ReverbPart = ReverbPart { name: "model.gguf", repo_path: "model.gguf", bytes: 6,
        sha256: Some("bef57ec7f53a6d40beb640a780a639c83bc29ac8a9816f1fc6c5c6dcd93c4721") };
    fn response(status: u16, etag: Option<&str>, range: Option<&str>, bytes: &[u8]) -> Response<Box<dyn Read>> {
        Response { status, etag: etag.map(str::to_string), content_range: range.map(str::to_string), body: Box::new(Cursor::new(bytes.to_vec())) }
    }
    struct Interrupted(Cursor<Vec<u8>>);
    impl Read for Interrupted {
        fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
            let n = self.0.read(out)?;
            if n == 0 { Err(io::Error::other("connection interrupted")) } else { Ok(n) }
        }
    }
    fn partial(dir: &Path) {
        let response = Response { status: 200, etag: Some("\"v1\"".into()), content_range: None,
            body: Box::new(Interrupted(Cursor::new(b"abc".to_vec()))) as Box<dyn Read> };
        let mut once = Some(response);
        assert!(transfer(&PART, "https://models.test/pinned", dir, &AtomicBool::new(false),
            &mut |_, _| Ok(once.take().unwrap()), &mut |_| {}).is_err());
        assert!(!dir.join(PART.name).exists());
    }
    #[test]
    fn resumes_after_interruption_with_range_and_if_range_then_verifies_full_hash() {
        let tmp = tempfile::tempdir().unwrap();
        partial(tmp.path());
        let mut progress = Vec::new();
        transfer(&PART, "https://models.test/pinned", tmp.path(), &AtomicBool::new(false), &mut |_, range| {
            assert_eq!(range, Some(&Range { start: 3, etag: "\"v1\"".into() }));
            Ok(response(206, Some("\"v1\""), Some("bytes 3-5/6"), b"def"))
        }, &mut |n| progress.push(n)).unwrap();
        assert_eq!(fs::read(tmp.path().join(PART.name)).unwrap(), b"abcdef");
        assert!(progress.contains(&3));
        assert_eq!(progress.last(), Some(&6));
        assert_eq!(fs::read_dir(tmp.path()).unwrap().count(), 1);
    }
    #[test]
    fn ignored_range_200_restarts_instead_of_appending_and_hash_mismatch_never_publishes() {
        let tmp = tempfile::tempdir().unwrap();
        partial(tmp.path());
        transfer(&PART, "https://models.test/pinned", tmp.path(), &AtomicBool::new(false), &mut |_, range| {
            assert_eq!(range.unwrap().start, 3);
            Ok(response(200, Some("\"v2\""), None, b"abcdef"))
        }, &mut |_| {}).unwrap();
        assert_eq!(fs::read(tmp.path().join(PART.name)).unwrap(), b"abcdef");
        fs::remove_file(tmp.path().join(PART.name)).unwrap();
        assert!(transfer(&PART, "https://models.test/pinned", tmp.path(), &AtomicBool::new(false), &mut |_, _| {
            Ok(response(200, Some("\"v3\""), None, b"abcdeg"))
        }, &mut |_| {}).unwrap_err().contains("SHA-256"));
        assert!(!tmp.path().join(PART.name).exists());
    }
    #[test]
    fn invalid_content_range_changed_etag_and_416_restart_once_without_mixing_bytes() {
        for (status, etag, range) in [(206, "\"v1\"", "bytes 0-2/6"), (206, "\"v2\"", "bytes 3-5/6"), (416, "\"v1\"", "bytes */6")] {
            let tmp = tempfile::tempdir().unwrap(); partial(tmp.path());
            let mut calls = 0;
            transfer(&PART, "https://models.test/pinned", tmp.path(), &AtomicBool::new(false), &mut |_, request| {
                calls += 1;
                if calls == 1 { assert!(request.is_some()); Ok(response(status, Some(etag), Some(range), b"bad")) }
                else { assert!(request.is_none()); Ok(response(200, Some("\"v2\""), None, b"abcdef")) }
            }, &mut |_| {}).unwrap();
            assert_eq!(calls, 2);
            assert_eq!(fs::read(tmp.path().join(PART.name)).unwrap(), b"abcdef");
        }
    }
    #[test]
    fn cancellation_keeps_resumable_bytes_but_never_installs_a_partial_model() {
        let tmp = tempfile::tempdir().unwrap(); let cancelled = AtomicBool::new(false);
        assert!(transfer(&PART, "https://models.test/pinned", tmp.path(), &cancelled, &mut |_, _| {
            Ok(response(200, Some("\"v1\""), None, b"abcdef"))
        }, &mut |n| { if n > 0 { cancelled.store(true, Ordering::Release); } }).is_err());
        assert!(!tmp.path().join(PART.name).exists());
        cancelled.store(false, Ordering::Release);
        transfer(&PART, "https://models.test/pinned", tmp.path(), &cancelled, &mut |_, _| -> Result<Response<Cursor<Vec<u8>>>, String> {
            panic!("a complete retained file is hash-verified locally before any retry")
        }, &mut |_| {}).unwrap();
    }
    #[test]
    fn weak_or_missing_etag_never_resumes_and_revision_changes_restart() {
        for etag in [None, Some("W/\"weak\"")] {
            let tmp = tempfile::tempdir().unwrap();
            assert!(transfer(&PART, "https://models.test/pinned", tmp.path(), &AtomicBool::new(false), &mut |_, _| {
                Ok(Response { status: 200, etag: etag.map(str::to_string), content_range: None,
                    body: Interrupted(Cursor::new(b"abc".to_vec())) })
            }, &mut |_| {}).is_err());
            assert_eq!(fs::read_dir(tmp.path()).unwrap().count(), 0);
        }
        let tmp = tempfile::tempdir().unwrap(); partial(tmp.path());
        transfer(&PART, "https://models.test/new-revision", tmp.path(), &AtomicBool::new(false), &mut |_, range| {
            assert!(range.is_none()); Ok(response(200, Some("\"v2\""), None, b"abcdef"))
        }, &mut |_| {}).unwrap();
    }
    #[cfg(unix)]
    #[test]
    fn refuses_partial_symlinks_without_touching_the_target() {
        let tmp = tempfile::tempdir().unwrap(); let untouched = tmp.path().join("untouched");
        fs::write(&untouched, b"private fixture").unwrap();
        std::os::unix::fs::symlink(&untouched, tmp.path().join(".model.gguf.part")).unwrap();
        assert!(transfer(&PART, "https://models.test/pinned", tmp.path(), &AtomicBool::new(false), &mut |_, _| {
            Ok(response(200, Some("\"v1\""), None, b"abcdef"))
        }, &mut |_| {}).is_err());
        assert_eq!(fs::read(&untouched).unwrap(), b"private fixture");
    }
}
