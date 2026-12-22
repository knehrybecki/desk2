//! The keys that call the bar from any application.

use std::collections::BTreeMap;
use tauri_plugin_global_shortcut::Shortcut;

/// The id in `layout.keys` (src/lib/keys.ts).
const ID: &str = "freefall";
/// Options show the first one. The second is what other assistants use, but
/// macOS takes it on a Mac with more than one keyboard layout.
const OWN: [&str; 2] = ["Alt+Shift+Space", "Control+Space"];

/// What the person has chosen in Options, or the two of Desk's own.
pub fn wanted(keys: &BTreeMap<String, String>) -> Result<Vec<Shortcut>, String> {
    let parse = |keys: &str| keys.parse::<Shortcut>().map_err(|e| tr!(format!("skrót {keys}: {e}"), format!("shortcut {keys}: {e}")));
    match keys.get(ID) {
        None => OWN.into_iter().map(parse).collect(),
        Some(combo) => crate::dropdown::combo_to_accelerator(combo, true)?.iter().map(|keys| parse(keys)).collect(),
    }
}

/// Registers the new keys before it lets go of the old ones. Fails, and
/// changes nothing, only when none of the wanted keys can be had.
pub fn swap<S: Copy + PartialEq>(
    current: &mut Vec<S>,
    wanted: &[S],
    register: impl Fn(S) -> Result<(), String>,
    unregister: impl Fn(S),
) -> Result<(), String> {
    let mut next = Vec::new();
    let mut failed = None;
    for &key in wanted {
        match if current.contains(&key) { Ok(()) } else { register(key) } {
            Ok(()) => next.push(key),
            Err(e) => failed = Some(e),
        }
    }
    if let (true, Some(e)) = (next.is_empty(), failed) {
        return Err(e);
    }
    for old in std::mem::replace(current, next) {
        if !current.contains(&old) {
            unregister(old);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{Shortcut, swap, wanted};
    use std::cell::RefCell;
    use std::collections::BTreeMap;

    fn chosen(combo: &str) -> Result<Vec<Shortcut>, String> {
        wanted(&BTreeMap::from([("freefall".to_string(), combo.to_string())]))
    }
    fn parsed(keys: &[&str]) -> Vec<Shortcut> {
        keys.iter().map(|k| k.parse().unwrap()).collect()
    }

    #[test]
    fn the_keys_chosen_in_options_replace_the_two_of_desk() {
        assert_eq!(wanted(&BTreeMap::new()).unwrap(), parsed(&["Alt+Shift+Space", "Control+Space"]));
        assert_eq!(chosen("⌘⌥J").unwrap(), parsed(&["Super+Alt+KeyJ"]));
        assert_eq!(chosen("⌥⇧Spacja").unwrap(), parsed(&["Alt+Shift+Space"]));
        assert_eq!(chosen("").unwrap(), []);
        assert!(chosen("⌘?").is_err());
    }

    /// Changes `current` to `wanted` on a Mac where `taken` cannot be registered.
    fn change(current: &[&'static str], wanted: &[&'static str], taken: &[&str]) -> (Result<(), String>, Vec<&'static str>, Vec<String>) {
        let mut current = current.to_vec();
        let log = RefCell::new(Vec::new());
        let result = swap(
            &mut current,
            wanted,
            |key| {
                if taken.contains(&key) {
                    return Err(format!("{key} is taken"));
                }
                log.borrow_mut().push(format!("+{key}"));
                Ok(())
            },
            |key| log.borrow_mut().push(format!("-{key}")),
        );
        (result, current, log.into_inner())
    }

    #[test]
    fn a_shortcut_that_cannot_be_had_leaves_the_old_one() {
        let (result, keys, log) = change(&["old"], &["new"], &["new"]);
        assert_eq!(result, Err("new is taken".into()));
        assert_eq!(keys, ["old"]);
        assert!(log.is_empty());
    }

    #[test]
    fn a_change_registers_the_new_keys_and_lets_go_of_the_old_ones() {
        assert_eq!(change(&["a", "b"], &["b", "c"], &[]), (Ok(()), vec!["b", "c"], vec!["+c".into(), "-a".into()]));
        assert_eq!(change(&["a"], &[], &[]), (Ok(()), vec![], vec!["-a".into()]));
    }

    #[test]
    fn one_of_the_two_keys_of_desk_is_enough() {
        assert_eq!(change(&[], &["a", "b"], &["a"]), (Ok(()), vec!["b"], vec!["+b".into()]));
        assert!(change(&[], &["a", "b"], &["a", "b"]).0.is_err());
    }
}
