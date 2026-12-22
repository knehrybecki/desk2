//! The system spell checker's word for a typo. What may be corrected and when is decided in `src/lib/autocorrect.ts`.

/// Runs on the main thread (a command that is not async), where AppKit's checker belongs.
#[tauri::command]
pub fn autocorrect(word: String, lang: String) -> Option<String> {
    let single = word.chars().count() <= 64 && word.chars().all(char::is_alphabetic);
    if word.is_empty() || !single || !matches!(lang.as_str(), "pl" | "en") {
        return None;
    }
    system(&word, &lang)
}

#[cfg(target_os = "macos")]
fn system(word: &str, lang: &str) -> Option<String> {
    use objc2_app_kit::NSSpellChecker;
    use objc2_foundation::{NSRange, NSString};

    let checker = NSSpellChecker::sharedSpellChecker();
    let text = NSString::from_str(word);
    let correct = |lang: &str| {
        let lang = NSString::from_str(lang);
        // SAFETY: the word count is optional and null here.
        let wrong = unsafe {
            checker.checkSpellingOfString_startingAt_language_wrap_inSpellDocumentWithTag_wordCount(&text, 0, Some(&lang), false, 0, std::ptr::null_mut())
        };
        wrong.length == 0
    };
    let language = NSString::from_str(lang);
    let all = NSRange::new(0, text.length());
    let fixed = checker.correctionForWordRange_inString_language_inSpellDocumentWithTag(all, &text, &language, 0)?;
    // An English word in a Polish sentence, or the other way round, is no typo.
    if !correct(lang) && correct(if lang == "pl" { "en" } else { "pl" }) {
        return None;
    }
    Some(fixed.to_string())
}

#[cfg(not(target_os = "macos"))]
fn system(_word: &str, _lang: &str) -> Option<String> {
    None
}

#[cfg(test)]
mod tests {
    use super::autocorrect;

    #[test]
    fn only_a_single_word_reaches_the_checker() {
        for word in ["", "dwa slowa", "plik.rs", "a1", &"a".repeat(65)] {
            assert_eq!(autocorrect(word.into(), "pl".into()), None);
        }
        assert_eq!(autocorrect("wszedzie".into(), "xx".into()), None);
    }

    /// Needs the dictionaries of the Mac it runs on.
    #[cfg(target_os = "macos")]
    #[test]
    #[ignore]
    fn the_system_knows_polish_typos() {
        let fix = |word: &str| autocorrect(word.into(), "pl".into());
        assert_eq!(fix("wszedzie").as_deref(), Some("wszędzie"));
        assert_eq!(fix("iwesz").as_deref(), Some("wiesz"));
        assert_eq!(fix("commit"), None);
        assert_eq!(fix("rozmowy"), None);
    }
}
