//! Console policy shared with the desktop host. Does not apply to user terminals.
use std::{ffi::{OsStr, OsString}, path::Path, process::Command};

pub fn command(program: impl AsRef<OsStr>) -> Command {
    #[cfg(target_os = "macos")]
    let program = in_path(program.as_ref());
    #[cfg_attr(not(target_os = "linux"), expect(unused_mut))]
    let mut child = Command::new(program);
    #[cfg(target_os = "linux")]
    for (name, value) in appimage_changes(child.get_program()) {
        match value {
            Some(value) => child.env(name, value),
            None => child.env_remove(name),
        };
    }
    #[cfg(windows)]
    let child = {
        let mut child = child;
        configure(&mut child, 0);
        child
    };
    child
}

/// What to change in the environment of a program that Desk starts from its AppImage. The loader of an AppImage puts its
/// own folders in front of the libraries, Python and much more. Desk's window needs that. An agent, git or a shell of the
/// person does not: with the older libraries of the package `ls`, `curl` and `python3` do not even start.
/// Programs of the package itself get the environment as it is. Outside an AppImage there is nothing to change.
pub fn appimage_changes(program: &OsStr) -> Vec<(OsString, Option<OsString>)> {
    if !cfg!(target_os = "linux") { return vec![]; }
    match std::env::var_os("APPDIR") {
        Some(mount) if !Path::new(program).starts_with(&mount) => without_appimage(std::env::vars_os()),
        _ => vec![],
    }
}

/// The changes that take an AppImage out of these variables: a new value, or none. Only what lies in its folder goes, so
/// what the person has set stays.
pub fn without_appimage(vars: impl IntoIterator<Item = (OsString, OsString)>) -> Vec<(OsString, Option<OsString>)> {
    let vars: Vec<_> = vars.into_iter().collect();
    let get = |name: &str| vars.iter().find(|(key, _)| key == name).map(|(_, value)| Path::new(value));
    let Some(mount) = get("APPDIR").filter(|mount| mount.is_absolute() && mount.parent().is_some()) else { return vec![] };
    let ours = |name: &str| get(name).is_some_and(|value| value.starts_with(mount));
    // These hold no folder of the package, but its loader sets them together with one that does.
    let (gtk, python) = (ours("GTK_DATA_PREFIX"), ours("PYTHONHOME"));
    vars.iter().filter_map(|(name, value)| {
        let gone = ["APPDIR", "APPIMAGE", "ARGV0", "OWD"].iter().any(|own| name == own)
            || gtk && name == "GTK_THEME"
            || python && name == "PYTHONDONTWRITEBYTECODE";
        if gone { return Some((name.clone(), None)); }
        let parts: Vec<_> = std::env::split_paths(value).collect();
        if !parts.iter().any(|part| part.starts_with(mount)) { return None; }
        // An empty part would mean the current folder.
        let kept: Vec<_> = parts.into_iter().filter(|part| !part.as_os_str().is_empty() && !part.starts_with(mount)).collect();
        // The loader adds /usr/share itself. Alone it would hide /usr/local/share, which counts when nothing is set.
        let only_added = name == "XDG_DATA_DIRS" && kept.iter().all(|part| part == Path::new("/usr/share"));
        Some((name.clone(), if only_added || kept.is_empty() { None } else { std::env::join_paths(kept).ok() }))
    }).collect()
}

/// Setting creation flags replaces the previous flags, including CREATE_NO_WINDOW.
#[cfg(windows)]
pub fn configure(command: &mut Command, flags: u32) {
    use std::os::windows::process::CommandExt;
    command.creation_flags(0x0800_0000 | flags);
}

/// The full path of a tool Desk starts all the time. With a bare name macOS makes a new process for every folder of
/// PATH where the tool is not, and checks each of them.
#[cfg(target_os = "macos")]
fn in_path(program: &OsStr) -> std::ffi::OsString {
    let often = ["git", "ps", "lsof"].iter().any(|name| program == *name);
    often
        .then(|| std::env::var_os("PATH"))
        .flatten()
        .and_then(|path| {
            use std::os::unix::fs::PermissionsExt;
            std::env::split_paths(&path)
                .filter(|dir| dir.is_absolute())
                .map(|dir| dir.join(program))
                .find(|file| file.metadata().is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0))
        })
        .map_or_else(|| program.to_os_string(), Into::into)
}

#[cfg(test)]
mod tests {
    #[cfg(unix)]
    fn changed(vars: &[(&str, &str)]) -> Vec<(String, Option<String>)> {
        super::without_appimage(vars.iter().map(|(name, value)| (name.into(), value.into()))).into_iter()
            .map(|(name, value)| (name.into_string().unwrap(), value.map(|value| value.into_string().unwrap()))).collect()
    }

    #[cfg(unix)]
    #[test]
    fn a_program_from_outside_gets_nothing_of_the_appimage() {
        let m = "/tmp/.mount_Desk.1";
        let at = |rest: &str| format!("{m}{rest}");
        let path = format!("/home/a/bin:{m}/usr/bin/:{m}/sbin/:/usr/bin");
        let libs = format!("{m}/usr/lib/:{m}/lib64/:");
        let mixed = format!("{m}/usr/lib/:/opt/mine/lib");
        let data = format!("{m}/usr/share/:{m}/usr/share:/usr/share:/usr/share/gnome:/usr/share/");
        let (home, prefix, modules, exe) = (at("/usr/"), at(""), at("//usr/lib/gio/modules"), at("/usr/bin/desk-2"));
        let vars = [
            ("APPDIR", m), ("APPIMAGE", "/home/a/Desk.AppImage"), ("ARGV0", "./Desk.AppImage"), ("OWD", "/home/a"),
            ("PATH", &path), ("LD_LIBRARY_PATH", &libs), ("PERLLIB", &mixed), ("XDG_DATA_DIRS", &data),
            ("PYTHONHOME", &home), ("PYTHONDONTWRITEBYTECODE", "1"), ("GTK_DATA_PREFIX", &prefix), ("GTK_THEME", "Adwaita:light"),
            ("GIO_MODULE_DIR", &modules), ("_", &exe),
            // The person's own.
            ("GTK_MODULES", "gail:atk-bridge"), ("GDK_BACKEND", "x11"), ("QT_QPA_PLATFORM", "wayland"), ("HOME", "/home/a"), ("MY_DIR", "/tmp/.mount_Desk.12/x"),
        ];
        let some = |name: &str, value: &str| (name.to_string(), Some(value.to_string()));
        let none = |name: &str| (name.to_string(), None);
        assert_eq!(changed(&vars), [
            none("APPDIR"), none("APPIMAGE"), none("ARGV0"), none("OWD"),
            some("PATH", "/home/a/bin:/usr/bin"), none("LD_LIBRARY_PATH"), some("PERLLIB", "/opt/mine/lib"),
            some("XDG_DATA_DIRS", "/usr/share:/usr/share/gnome:/usr/share/"),
            none("PYTHONHOME"), none("PYTHONDONTWRITEBYTECODE"), none("GTK_DATA_PREFIX"), none("GTK_THEME"), none("GIO_MODULE_DIR"), none("_"),
        ]);
        // Nothing was set before the AppImage: only its own /usr/share is left.
        assert_eq!(changed(&[("APPDIR", m), ("XDG_DATA_DIRS", &format!("{m}/usr/share/:{m}/usr/share:/usr/share:"))]), [none("APPDIR"), none("XDG_DATA_DIRS")]);
    }

    #[cfg(unix)]
    #[test]
    fn without_an_appimage_nothing_changes() {
        let own = [("LD_LIBRARY_PATH", "/opt/x:"), ("PYTHONHOME", "/opt/py"), ("PYTHONDONTWRITEBYTECODE", "1"), ("GTK_THEME", "Adwaita"), ("XDG_DATA_DIRS", "/usr/share"), ("ARGV0", "x")];
        assert!(changed(&own).is_empty());
        for odd in ["", "/", "here"] {
            assert!(changed(&[&own[..], &[("APPDIR", odd)]].concat()).is_empty(), "{odd:?}");
        }
    }

    /// Runs itself again as Desk in an AppImage, because the environment of a test belongs to all the tests.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_command_from_an_appimage_starts_clean() {
        const NAME: &str = "background::tests::a_command_from_an_appimage_starts_clean";
        if std::env::var_os("DESK_TEST_APPIMAGE").is_none() {
            let out = super::command(std::env::current_exe().unwrap()).args([NAME, "--exact", "--nocapture"])
                .envs([("DESK_TEST_APPIMAGE", "1"), ("APPDIR", "/tmp/.mount_Desk.1"), ("LD_LIBRARY_PATH", "/tmp/.mount_Desk.1/usr/lib/:"), ("PYTHONHOME", "/tmp/.mount_Desk.1/usr/")])
                .output().unwrap();
            return assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stdout));
        }
        let out = super::command("/bin/sh").args(["-c", "echo \"[$APPDIR$LD_LIBRARY_PATH$PYTHONHOME]\""]).output().unwrap();
        assert_eq!(String::from_utf8_lossy(&out.stdout).trim(), "[]");
        assert!(std::env::var_os("LD_LIBRARY_PATH").is_some(), "Desk itself keeps its own");
        assert_eq!(super::command("/tmp/.mount_Desk.1/usr/bin/desk-stt-helper").get_envs().count(), 0, "a program of the package");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_tool_started_often_goes_by_its_full_path() {
        assert!(std::path::Path::new(super::command("ps").get_program()).is_absolute());
        assert_eq!(super::command("my-own-tool").get_program(), "my-own-tool");
        assert_eq!(super::command("/bin/sh").get_program(), "/bin/sh");
    }
}
