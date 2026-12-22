//! What Desk itself can tell the next session about a case that broke off: the files
//! changed so far and the last words of the session that worked on it.
use std::path::Path;

/// In characters, all of it together.
#[cfg(test)]
const MOST: usize = 8000;
const FILES: usize = 2500;
const SIZES: usize = 1500;
const WORDS: usize = 3500;

/// The prompt fences it off as data: part of it was written by an agent.
pub fn describe(dir: &Path, said: &str) -> String {
    // Read the way the file panel does it: nothing named in the project's git settings runs.
    let ask = |args: &[&str]| {
        let out = crate::file_panel::git(dir, args, 4 * 1024 * 1024).unwrap_or_default();
        String::from_utf8_lossy(&out).into_owned()
    };
    let files = ask(&["status", "--porcelain=v1", "-z", "--no-renames", "--ignore-submodules=all", "--", "."]).replace('\0', "\n");
    let sizes = ask(&["diff", "--stat", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "--ignore-submodules=all", "HEAD", "--", "."]);
    let parts = [
        (tr!("Zmienione pliki (git status):", "Changed files (git status):"), beginning(files.trim_end(), FILES)),
        (tr!("Rozmiar zmian (git diff --stat):", "Size of the changes (git diff --stat):"), end(sizes.trim_end(), SIZES)),
        (tr!("Ostatnie słowa poprzedniej sesji:", "Last words of the previous session:"), end(said.trim(), WORDS)),
    ];
    parts.into_iter().filter(|(_, text)| !text.is_empty()).map(|(title, text)| format!("{title}\n{text}")).collect::<Vec<_>>().join("\n\n")
}

fn beginning(text: &str, most: usize) -> String {
    match text.char_indices().nth(most) {
        Some((cut, _)) => format!("{}\n…", &text[..cut]),
        None => text.into(),
    }
}

/// The sum of a list and the conclusion of an answer stand at the end.
fn end(text: &str, most: usize) -> String {
    let skip = text.chars().count().saturating_sub(most);
    if skip == 0 { text.into() } else { format!("…{}", text.chars().skip(skip).collect::<String>()) }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::orchestrator::git;

    fn project() -> tempfile::TempDir {
        let t = tempfile::tempdir().unwrap();
        git(t.path(), &["init", "-q"]).unwrap();
        std::fs::write(t.path().join("cart.ts"), "a\nb\n").unwrap();
        git(t.path(), &["add", "."]).unwrap();
        git(t.path(), &["-c", "user.name=T", "-c", "user.email=t@localhost", "commit", "-q", "-m", "s"]).unwrap();
        t
    }

    #[test]
    fn the_changed_files_and_the_last_words_are_named() {
        let t = project();
        std::fs::write(t.path().join("cart.ts"), "a\nb\nc\n").unwrap();
        std::fs::write(t.path().join("żółty test.ts"), "x\n").unwrap();
        let text = describe(t.path(), "Poprawiłem cart.ts, został test.");
        assert!(text.contains(" M cart.ts") && text.contains("?? żółty test.ts"), "{text}");
        assert!(text.contains("1 file changed, 1 insertion(+)"), "{text}");
        assert!(text.contains("Poprawiłem cart.ts, został test."), "{text}");
    }

    #[test]
    fn it_stays_short_and_keeps_the_end_of_the_answer() {
        let t = project();
        for n in 0..400 {
            std::fs::write(t.path().join(format!("plik-o-dosc-dlugiej-nazwie-{n}.ts")), "x").unwrap();
        }
        let text = describe(t.path(), &format!("{} Został test zwrotów.", "ż".repeat(20_000)));
        assert!(text.chars().count() <= MOST, "{}", text.chars().count());
        assert!(text.contains("plik-o-dosc-dlugiej-nazwie-0.ts") && text.ends_with("Został test zwrotów."), "{text}");
    }

    #[test]
    fn without_changes_and_words_there_is_nothing_to_say() {
        let t = project();
        assert_eq!(describe(t.path(), " \n"), "");
        // A folder that is no repository: only the words are left.
        let plain = tempfile::tempdir().unwrap();
        let text = describe(plain.path(), "Szukałem w koszyku.");
        assert!(text.contains("Szukałem w koszyku.") && !text.contains("git"), "{text}");
    }
}
