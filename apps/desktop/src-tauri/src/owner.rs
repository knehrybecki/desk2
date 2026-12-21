//! A local display label only; never used as an account or authorization identity.
use std::sync::OnceLock;

static FIRST_NAME: OnceLock<Option<String>> = OnceLock::new();

/// Cache failures too: refreshing Bootstrap never repeats an account lookup.
pub fn first_name() -> Option<String> {
    cached_first_name(&FIRST_NAME, local_full_name)
}

fn cached_first_name(cache: &OnceLock<Option<String>>, read: impl FnOnce() -> Option<String>) -> Option<String> {
    cache.get_or_init(|| read()?.split_whitespace().next().map(str::to_owned)).clone()
}

#[cfg(all(target_os = "macos", not(test)))]
fn local_full_name() -> Option<String> {
    // Fixed system executable, no shell, account files, credentials or network service.
    let output = std::process::Command::new("/usr/bin/id")
        .arg("-F")
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .output().ok()?;
    output.status.success().then(|| String::from_utf8(output.stdout).ok()).flatten()
}

// Unsupported systems have nameless greetings. Tests never inspect the real account.
#[cfg(any(not(target_os = "macos"), test))]
fn local_full_name() -> Option<String> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    #[test]
    fn uses_only_the_first_word_of_the_local_full_name() {
        for (full, first) in [("  Zofia Example\n", "Zofia"), ("Łukasz\u{a0}Example", "Łukasz"), ("Jean-Luc Example", "Jean-Luc")] {
            assert_eq!(cached_first_name(&OnceLock::new(), || Some(full.into())), Some(first.into()));
        }
    }

    #[test]
    fn reads_the_account_once_including_an_unavailable_or_empty_name() {
        for (full, expected) in [(Some("Zofia Example"), Some("Zofia")), (Some(" \n\t"), None), (None, None)] {
            let cache = OnceLock::new();
            let calls = Cell::new(0);
            for _ in 0..3 {
                assert_eq!(cached_first_name(&cache, || {
                    calls.set(calls.get() + 1);
                    full.map(str::to_owned)
                }), expected.map(str::to_owned));
            }
            assert_eq!(calls.get(), 1);
        }
    }

    #[test]
    fn an_account_read_failure_never_uses_an_environment_or_fixture_name() {
        let cache = OnceLock::new();
        let calls = Cell::new(0);
        assert_eq!(cached_first_name(&cache, || { calls.set(1); None }), None);
        assert_eq!(calls.get(), 1);
        assert_eq!(cached_first_name(&cache, || Some("Unexpected Name".into())), None);
    }
}
