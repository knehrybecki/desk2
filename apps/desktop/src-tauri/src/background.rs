//! Use the same Windows console policy for Desk and its standalone frontend checker.
use std::ffi::OsStr;
pub(crate) use front_check::background::command;
#[cfg(windows)]
pub(crate) use front_check::background::configure;

/// A program for a terminal that Desk opens, with the same environment as `command` gives.
pub(crate) fn pty_command(program: impl AsRef<OsStr>) -> portable_pty::CommandBuilder {
    let mut cmd = portable_pty::CommandBuilder::new(&program);
    for (name, value) in front_check::background::appimage_changes(program.as_ref()) {
        match value {
            Some(value) => cmd.env(name, value),
            None => cmd.env_remove(name),
        }
    }
    cmd
}

/// PATH without the folders of the AppImage that Desk runs from. None: there are none.
pub(crate) fn path_outside() -> Option<std::ffi::OsString> {
    front_check::background::appimage_changes(OsStr::new("")).into_iter().find(|(name, _)| name == "PATH")?.1
}

pub(crate) fn async_command(program: impl AsRef<OsStr>) -> tokio::process::Command {
    command(program).into()
}

#[test]
fn no_new_console_launches() {
    fn visit(root: &std::path::Path, dir: &std::path::Path) {
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                visit(root, &path);
            } else if path.extension().is_some_and(|ext| ext == "rs") {
                let name = path.strip_prefix(root).unwrap().to_string_lossy().replace('\\', "/");
                let allowed = match name.as_str() {
                    "background.rs" if root.ends_with("front-check/src") => 1,
                    "context_open.rs" => 3, // explicit user terminals
                    _ => 0,
                };
                let source = std::fs::read_to_string(&path).unwrap();
                let count = source.matches(concat!("Command", "::new")).count();
                assert!(count <= allowed, "{name}: use crate::background::command");
                let terminals = source.matches(concat!("CommandBuilder", "::new")).count();
                assert!(terminals <= usize::from(name == "background.rs"), "{name}: use crate::background::pty_command");
            }
        }
    }
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    visit(&root, &root);
    let checker = root.with_file_name("front-check").join("src");
    visit(&checker, &checker);
}
