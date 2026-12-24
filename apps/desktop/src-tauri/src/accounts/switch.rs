//! Prepare one exact-project transcript before the UI stops a Claude tile.

use std::{
    io,
    path::{Component, Path},
};

pub fn prepare_account_switch(
    support: &Path,
    home: &Path,
    path: &Path,
    from_account: &str,
    to_account: &str,
    resume: Option<&str>,
) -> Result<Option<String>, String> {
    if !path.is_absolute() || path.components().any(|c| c == Component::ParentDir) || !path.is_dir()
    {
        return Err(tr!("Nieprawidłowy folder projektu", "Invalid project folder").into());
    }
    let accounts = super::list(support, home);
    let resolve = |id: &str| {
        accounts
            .iter()
            .find(|a| a.agent == "claude" && a.id == id)
            .map(|a| Path::new(&a.dir))
            .ok_or_else(|| {
                tr!(
                    "Wybrane konto Claude nie jest już dostępne",
                    "The chosen Claude account is no longer available"
                )
                .to_string()
            })
    };
    let from = resolve(from_account)?;
    let to = resolve(to_account)?;
    if from == to {
        return Err(tr!(
            "Konta Claude używają tego samego katalogu",
            "The Claude accounts use the same folder"
        )
        .into());
    }
    if [from, to]
        .iter()
        .any(|dir| !dir.is_absolute() || dir.components().any(|c| c == Component::ParentDir))
    {
        return Err(tr!(
            "Nieprawidłowy katalog konta Claude",
            "Invalid Claude account directory"
        )
        .into());
    }
    crate::conversations::prepare_transfer(from, to, path, resume).map_err(|e| {
        let reason = match e.kind() {
            io::ErrorKind::InvalidInput | io::ErrorKind::InvalidData => {
                tr!(
                    "brak właściwego pliku rozmowy albo nieprawidłowy katalog konta",
                    "the expected transcript is missing or the account folder is invalid"
                )
            }
            io::ErrorKind::NotFound => tr!(
                "nie ma katalogu konta docelowego",
                "the destination account folder is missing"
            ),
            io::ErrorKind::PermissionDenied => tr!(
                "brak dostępu do pliku lub katalogu",
                "no access to the file or folder"
            ),
            _ => tr!(
                "błąd odczytu lub zapisu rozmowy",
                "could not read or write the transcript"
            ),
        };
        tr!(
            format!("Nie udało się przygotować rozmowy: {reason}. Sesja nie została zakończona."),
            format!("Could not prepare the conversation: {reason}. The session was not stopped.")
        )
    })
}

/// The same copy for a chat without a session. No account named: the default one, which may be the other of the two.
/// True: the conversation can go on there.
pub fn carry_session(support: &Path, home: &Path, path: &Path, from: Option<&str>, to: Option<&str>, session: &str) -> Result<bool, String> {
    let named = |account: Option<&str>| {
        super::resolve_env(support, home, "claude", account).map(|(id, _)| id.unwrap_or_default())
    };
    let (from, to) = (named(from)?, named(to)?);
    if from == to {
        return Ok(true);
    }
    prepare_account_switch(support, home, path, &from, &to, Some(session)).map(|taken| taken.is_some())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{accounts, conversations};
    use serde_json::json;
    use std::{
        fs,
        path::PathBuf,
        time::{Duration, SystemTime},
    };

    const OLDER: &str = "11111111-2222-4333-8444-555555555555";
    const NEWER: &str = "22222222-2222-4333-8444-555555555555";
    const MISSING: &str = "33333333-2222-4333-8444-555555555555";

    struct Fixture {
        _temp: tempfile::TempDir,
        home: PathBuf,
        support: PathBuf,
        cwd: PathBuf,
        to_id: String,
        from: PathBuf,
        to: PathBuf,
    }

    impl Fixture {
        fn new() -> Self {
            let temp = tempfile::tempdir().unwrap();
            let root = temp.path().canonicalize().unwrap();
            let home = root.join("fictional-home");
            let support = root.join("fictional-desk");
            let cwd = root.join("project test");
            fs::create_dir(&home).unwrap();
            fs::create_dir(&cwd).unwrap();
            let from = home.join(".claude");
            fs::create_dir(&from).unwrap();
            let to = accounts::add(&support, &home, "claude", "Fikcyjne biuro")
                .unwrap()
                .account;
            Self {
                _temp: temp,
                home,
                support,
                cwd,
                to_id: to.id,
                from,
                to: PathBuf::from(to.dir),
            }
        }

        fn transcript(&self, account: &Path, id: &str) -> PathBuf {
            conversations::folder(&account.join("projects"), &self.cwd).join(format!("{id}.jsonl"))
        }

        fn write(
            &self,
            account: &Path,
            id: &str,
            cwd: &Path,
            prompt: &str,
            seconds: u64,
        ) -> String {
            let path = self.transcript(account, id);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            let bytes = format!(
                "{}\n",
                json!({
                    "type": "user", "entrypoint": "cli", "cwd": cwd, "sessionId": id,
                    "message": {"role":"user","content":prompt}
                })
            );
            fs::write(&path, &bytes).unwrap();
            // Windows refuses to change the time of a read-only handle.
            fs::File::options()
                .write(true)
                .open(&path)
                .unwrap()
                .set_modified(SystemTime::UNIX_EPOCH + Duration::from_secs(seconds))
                .unwrap();
            bytes
        }

        fn prepare(&self, resume: Option<&str>) -> Result<Option<String>, String> {
            prepare_account_switch(
                &self.support,
                &self.home,
                &self.cwd,
                "claude-default",
                &self.to_id,
                resume,
            )
        }
    }

    #[test]
    fn copies_only_the_requested_project_transcript_to_the_selected_account() {
        let f = Fixture::new();
        let wanted = f.write(&f.from, OLDER, &f.cwd, "Właściwa rozmowa testowa", 10);
        f.write(&f.from, NEWER, &f.cwd, "Inna rozmowa", 20);
        assert_eq!(f.prepare(Some(OLDER)).unwrap().as_deref(), Some(OLDER));
        assert_eq!(
            fs::read_to_string(f.transcript(&f.to, OLDER)).unwrap(),
            wanted
        );
        assert_eq!(
            fs::read_to_string(f.transcript(&f.from, OLDER)).unwrap(),
            wanted
        );
        assert!(!f.transcript(&f.to, NEWER).exists());
        assert_eq!(
            fs::read_dir(f.transcript(&f.to, OLDER).parent().unwrap())
                .unwrap()
                .count(),
            1
        );
    }

    #[test]
    fn preserves_an_existing_target_transcript() {
        let f = Fixture::new();
        f.write(&f.from, OLDER, &f.cwd, "Nie zastępuje celu", 10);
        let existing = f.write(&f.to, OLDER, &f.cwd, "Nowszy ciąg na drugim koncie", 20);
        assert_eq!(f.prepare(Some(OLDER)).unwrap().as_deref(), Some(OLDER));
        assert_eq!(
            fs::read_to_string(f.transcript(&f.to, OLDER)).unwrap(),
            existing
        );
        assert_eq!(
            fs::read_dir(f.transcript(&f.to, OLDER).parent().unwrap())
                .unwrap()
                .count(),
            1
        );
    }

    #[test]
    fn switching_back_brings_what_was_said_on_the_other_account() {
        let f = Fixture::new();
        let first = f.write(&f.from, OLDER, &f.cwd, "Pierwsze pytanie", 10);
        f.prepare(Some(OLDER)).unwrap();
        // The conversation goes on at the second account: Claude appends to its transcript.
        let longer = format!("{first}{}\n", json!({ "type": "assistant", "sessionId": OLDER }));
        fs::write(f.transcript(&f.to, OLDER), &longer).unwrap();
        let back = prepare_account_switch(&f.support, &f.home, &f.cwd, &f.to_id, "claude-default", Some(OLDER));
        assert_eq!(back.unwrap().as_deref(), Some(OLDER));
        assert_eq!(fs::read_to_string(f.transcript(&f.from, OLDER)).unwrap(), longer);
        assert_eq!(fs::read_dir(f.transcript(&f.from, OLDER).parent().unwrap()).unwrap().count(), 1, "no temporary file stays");
    }

    #[test]
    fn a_chat_is_carried_from_the_default_account_that_has_no_name() {
        let f = Fixture::new();
        let said = f.write(&f.from, OLDER, &f.cwd, "Rozmowa bez sesji", 10);
        let carry = |from, to| carry_session(&f.support, &f.home, &f.cwd, from, to, OLDER);
        assert_eq!(carry(None, Some("claude-default")), Ok(true), "one account under two names: nothing to copy");
        assert!(!f.to.join("projects").exists());
        assert_eq!(carry(None, Some(&f.to_id)), Ok(true));
        assert_eq!(fs::read_to_string(f.transcript(&f.to, OLDER)).unwrap(), said);
        assert!(carry(None, Some("nie-ma-takiego")).is_err());
    }

    #[test]
    fn a_longer_conversation_that_went_another_way_replaces_nothing() {
        let f = Fixture::new();
        f.write(&f.from, OLDER, &f.cwd, "Długa rozmowa, która poszła własną drogą i nie zawiera tamtej", 10);
        let other = f.write(&f.to, OLDER, &f.cwd, "Inna", 20);
        f.prepare(Some(OLDER)).unwrap();
        assert_eq!(fs::read_to_string(f.transcript(&f.to, OLDER)).unwrap(), other);
    }

    #[test]
    fn ignores_credentials_and_non_transcript_files() {
        let f = Fixture::new();
        f.write(&f.from, OLDER, &f.cwd, "Rozmowa", 10);
        let credentials = f.from.join(".credentials.json");
        fs::write(&credentials, "fikcyjne poświadczenia").unwrap();
        fs::write(
            f.transcript(&f.from, OLDER)
                .with_file_name(".credentials.json"),
            "fikcyjna przynęta",
        )
        .unwrap();
        fs::write(
            f.transcript(&f.from, OLDER)
                .with_file_name(".credentials.jsonl"),
            "fikcyjna przynęta",
        )
        .unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&credentials, fs::Permissions::from_mode(0o000)).unwrap();
        }
        let target_credentials = f.to.join(".credentials.json");
        fs::write(&target_credentials, "poświadczenia fikcyjnego celu").unwrap();
        assert_eq!(f.prepare(None).unwrap().as_deref(), Some(OLDER));
        assert_eq!(
            fs::read_to_string(target_credentials).unwrap(),
            "poświadczenia fikcyjnego celu"
        );
        assert_eq!(
            fs::read_dir(f.transcript(&f.to, OLDER).parent().unwrap())
                .unwrap()
                .count(),
            1
        );
    }

    #[test]
    fn absent_explicit_id_uses_latest_source_conversation_for_exact_project() {
        let f = Fixture::new();
        f.write(&f.from, OLDER, &f.cwd, "Starsza rozmowa", 10);
        let newest = f.write(&f.from, NEWER, &f.cwd, "Najnowsza rozmowa", 20);
        // Same dashed directory, but a different working directory in the transcript.
        f.write(
            &f.from,
            MISSING,
            &f.cwd.with_file_name("project-test"),
            "Inny projekt",
            30,
        );
        assert!(f.prepare(Some(MISSING)).is_err());
        assert_eq!(f.prepare(None).unwrap().as_deref(), Some(NEWER));
        assert_eq!(
            fs::read_to_string(f.transcript(&f.to, NEWER)).unwrap(),
            newest
        );
        assert!(!f.transcript(&f.to, MISSING).exists());
        fs::remove_file(f.transcript(&f.from, MISSING)).unwrap();
        assert!(f.prepare(Some(MISSING)).is_err());
        assert_eq!(f.prepare(None).unwrap().as_deref(), Some(NEWER));
    }

    #[test]
    fn no_source_conversation_uses_no_id_even_with_target_history() {
        let f = Fixture::new();
        let existing = f.write(&f.to, NEWER, &f.cwd, "Nie wznawiaj tej rozmowy", 20);
        assert!(f.prepare(Some(MISSING)).is_err());
        assert_eq!(f.prepare(None).unwrap(), None);
        assert_eq!(
            fs::read_to_string(f.transcript(&f.to, NEWER)).unwrap(),
            existing
        );
        assert!(!f.from.join("projects").exists());
    }

    #[test]
    fn rejects_other_agents_and_a_path_instead_of_a_session_id() {
        let f = Fixture::new();
        assert!(f.prepare(Some("../.credentials.json")).is_err());
        assert!(
            prepare_account_switch(
                &f.support,
                &f.home,
                &f.cwd,
                "claude-default",
                "codex-default",
                None
            )
            .is_err()
        );
        assert!(!f.to.join("projects").exists());
    }

    #[cfg(unix)]
    #[test]
    fn rejects_symlink_and_hard_link_to_a_non_transcript_file() {
        use std::os::unix::fs::symlink;
        let f = Fixture::new();
        f.write(&f.from, OLDER, &f.cwd, "Dobra rozmowa", 10);
        let credentials = f.from.join(".credentials.json");
        fs::write(&credentials, "fikcyjna przynęta").unwrap();
        let link = f.transcript(&f.from, NEWER);
        symlink(&credentials, &link).unwrap();
        assert!(f.prepare(Some(NEWER)).is_err());
        fs::remove_file(&link).unwrap();
        fs::hard_link(&credentials, &link).unwrap();
        assert!(f.prepare(Some(NEWER)).is_err());
        assert!(!f.to.join("projects").exists());
    }

    #[cfg(unix)]
    #[test]
    fn refuses_redirected_project_dirs_and_destination_files() {
        use std::os::unix::fs::symlink;
        let f = Fixture::new();
        f.write(&f.from, OLDER, &f.cwd, "Rozmowa", 10);
        let outside = f.home.join("not-an-account");
        fs::create_dir(&outside).unwrap();
        symlink(&outside, f.to.join("projects")).unwrap();
        assert!(f.prepare(Some(OLDER)).is_err());
        assert_eq!(fs::read_dir(&outside).unwrap().count(), 0);

        fs::remove_file(f.to.join("projects")).unwrap();
        let target = f.transcript(&f.to, OLDER);
        fs::create_dir_all(target.parent().unwrap()).unwrap();
        let protected = outside.join("unrelated");
        fs::write(&protected, "nie nadpisuj").unwrap();
        symlink(&protected, &target).unwrap();
        assert!(f.prepare(Some(OLDER)).is_err());
        assert!(fs::symlink_metadata(&target).unwrap().is_symlink());
        assert_eq!(fs::read_to_string(protected).unwrap(), "nie nadpisuj");
        assert_eq!(fs::read_dir(target.parent().unwrap()).unwrap().count(), 1);
    }

    #[test]
    fn two_preparations_install_only_one_complete_copy() {
        let f = Fixture::new();
        let expected = f.write(&f.from, OLDER, &f.cwd, "Warsztat testowy", 10);
        let barrier = std::sync::Barrier::new(2);
        let prepare = || {
            barrier.wait();
            f.prepare(Some(OLDER)).unwrap()
        };
        std::thread::scope(|s| {
            let first = s.spawn(&prepare);
            assert_eq!(prepare().as_deref(), Some(OLDER));
            assert_eq!(first.join().unwrap().as_deref(), Some(OLDER));
        });
        let path = f.transcript(&f.to, OLDER);
        assert_eq!(fs::read_to_string(&path).unwrap(), expected);
        assert_eq!(fs::read_dir(path.parent().unwrap()).unwrap().count(), 1);
    }
}
