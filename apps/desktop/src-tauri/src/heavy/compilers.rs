//! One queue for all Rust compilers of the computer: Cargo starts them through a small script (`build.rustc-wrapper`),
//! which lets only so many run at once. The script reads the limit again while it waits, so a change works at once, also for
//! builds that already run.
//!
//! The script and the limit are in the folder of Cargo, not of Desk, and need nothing of Desk: builds work the same with
//! Desk closed, removed or broken. Whatever goes wrong in the script, the compiler starts. In `config.toml` Desk only adds its
//! own line and takes only that line away. A queue that somebody already has (`rustc-queue`) keeps its script: Desk sets its
//! limit and puts the old one back. Any other wrapper (sccache) is left alone, and then there is no limit to set.

use std::path::{Path, PathBuf};
use toml_edit::{DocumentMut, Item, Table, value};

const SCRIPT: &str = r#"#!/bin/sh
# Written by Desk: one queue for all Rust compilers of this computer. Cargo starts them through this file, because of
# `rustc-wrapper` in config.toml next to this folder. The limit is in the file `limit`. It needs no running Desk.
# To get rid of it delete the `rustc-wrapper` line, then this folder.
compiles=
for arg in "$@"; do [ "$arg" = --crate-name ] && compiles=1; done
perl=$(command -v perl 2>/dev/null)
[ -n "$compiles" ] && [ -x "$perl" ] || exec "$@"
exec "$perl" -e '
  my $dir = shift @ARGV;
  # "8", or "2 1767000000 8": 2 until that time, then 8. Anything else: no limit.
  sub limit {
      open(my $f, "<", "$dir/limit") or return 0;
      my $line = <$f> // "";
      return 0 unless $line =~ /^(\d{1,3})(?:\s+(\d+)\s+(\d{1,3}))?\s*$/;
      return defined $2 && time > $2 ? $3 : $1;
  }
  $^F = 255;    # the compiler keeps the lock open and frees it when it ends, however it ends
  mkdir "$dir/slots";
  # A stopped compiler keeps its place, so nobody waits longer than this.
  my $until = time + 600;
  WAIT: while (my $limit = limit()) {
      last if time > $until;
      for my $n (0 .. $limit - 1) {
          open(my $lock, ">>", "$dir/slots/$n") or last WAIT;
          if (flock($lock, 6)) { our $held = $lock; last WAIT }
          close $lock;
      }
      select(undef, undef, undef, 0.1 + rand(0.1));
  }
  exec { $ARGV[0] } @ARGV or die "cannot run $ARGV[0]: $!\n";
' "${0%/*}" "$@"
"#;

const NOTE: &str = "# Desk: one queue for all Rust compilers. This line can be deleted at any time.\n";

/// What stands between Cargo and the compiler.
#[derive(Debug, Clone, PartialEq)]
enum Found {
    /// No Rust here.
    Nothing,
    Free,
    Ours,
    /// The queue somebody set up by hand; its limit is in this file.
    Theirs(PathBuf),
    /// Something else, or a config Desk cannot read.
    Other,
}

pub struct Compilers {
    home: PathBuf,
    cargo_home: PathBuf,
    rust: bool,
    /// The limit of somebody's own queue before Desk set it, and what Desk wrote.
    memo: PathBuf,
}

impl Compilers {
    /// None on Windows, and in a Desk under development: that one never touches the Rust of the computer.
    pub fn of_this_computer(support: &Path) -> Option<Self> {
        if cfg!(windows) {
            return None;
        }
        // To try it out on a folder of one's own.
        if let Some(home) = std::env::var_os("DESK_CARGO_TEST_HOME").map(PathBuf::from) {
            return Some(Self::new(&home, home.join(".cargo"), true, support));
        }
        if crate::env::is_dev() || ["RUSTC_WRAPPER", "CARGO_BUILD_RUSTC_WRAPPER"].iter().any(|k| std::env::var_os(k).is_some()) {
            return None;
        }
        let home = crate::env::home();
        let cargo_home = std::env::var_os("CARGO_HOME").map(PathBuf::from).filter(|p| p.is_absolute()).unwrap_or_else(|| home.join(".cargo"));
        let rust = cargo_home.join("bin/cargo").exists() || crate::agents::which("cargo").is_some();
        Some(Self::new(&home, cargo_home, rust, support))
    }

    fn new(home: &Path, cargo_home: PathBuf, rust: bool, support: &Path) -> Self {
        Self { home: home.into(), cargo_home, rust, memo: support.join("desk2-rustc-limit") }
    }

    fn own_dir(&self) -> PathBuf {
        self.cargo_home.join("desk")
    }

    fn script(&self) -> PathBuf {
        self.own_dir().join("rustc-queue")
    }

    /// The file Cargo reads: the old name wins when both exist.
    fn config(&self) -> PathBuf {
        let old = self.cargo_home.join("config");
        if old.is_file() { old } else { self.cargo_home.join("config.toml") }
    }

    /// None: there is one, but it does not read.
    fn document(&self) -> Option<DocumentMut> {
        match std::fs::read_to_string(self.config()) {
            Ok(text) => text.parse().ok(),
            Err(e) => (e.kind() == std::io::ErrorKind::NotFound).then(DocumentMut::new),
        }
    }

    fn find(&self) -> Found {
        if !self.rust {
            return Found::Nothing;
        }
        let Some(doc) = self.document() else { return Found::Other };
        let Some(wrapper) = doc.get("build").and_then(|b| b.get("rustc-wrapper")) else { return Found::Free };
        let Some(path) = wrapper.as_str().map(Path::new) else { return Found::Other };
        if path == self.script() {
            return Found::Ours;
        }
        let limit = self.home.join(".config/heavy-work/rustc-limit");
        let theirs = path.file_name().is_some_and(|n| n == "rustc-queue") && std::fs::read_to_string(path).is_ok_and(|text| text.contains("heavy-work/rustc-limit"));
        if theirs { Found::Theirs(limit) } else { Found::Other }
    }

    /// How many compilers one build starts at once.
    fn jobs(&self) -> u32 {
        let cores = std::thread::available_parallelism().map_or(4, |n| n.get() as u32);
        let set = self.document().and_then(|d| d.get("build")?.get("jobs")?.as_integer());
        // Without a setting one build takes every core it finds free: two of them share a computer well with half.
        set.filter(|n| *n > 0).map_or(cores.div_ceil(2), |n| n as u32).clamp(1, cores)
    }

    /// Whether Desk can set how many compilers run.
    pub fn can_limit(&self) -> bool {
        !matches!(self.find(), Found::Nothing | Found::Other)
    }

    /// The limit for so many builds at once. `eased`: for now only a part of it, because the person needs the computer.
    /// Returns the limit in force; None: there is nothing to limit here.
    pub fn set(&self, builds: u32, eased: bool) -> Option<u32> {
        let cores = std::thread::available_parallelism().map_or(4, |n| n.get() as u32);
        let normal = (builds * self.jobs()).clamp(1, cores.max(1));
        let limit = if eased { (normal / 4).max(1) } else { normal };
        let done = match self.find() {
            Found::Nothing | Found::Other => return None,
            Found::Theirs(file) => self.set_theirs(&file, limit, eased),
            Found::Free => self.install(limit, normal),
            Found::Ours => self.write_own(limit, normal),
        };
        if let Err(e) = done {
            eprintln!("compilers: {e}");
            return None;
        }
        Some(limit)
    }

    fn write_own(&self, limit: u32, normal: u32) -> std::io::Result<()> {
        std::fs::create_dir_all(self.own_dir().join("slots"))?;
        if std::fs::read_to_string(self.script()).ok().as_deref() != Some(SCRIPT) {
            write_file(&self.script(), SCRIPT, true)?;
        }
        // After a crash of Desk the full limit comes back by itself.
        let until = crate::remote::now() + super::POWER.as_secs() + 60;
        let text = if limit == normal { format!("{limit}\n") } else { format!("{limit} {until} {normal}\n") };
        write_file(&self.own_dir().join("limit"), &text, false)
    }

    fn install(&self, limit: u32, normal: u32) -> std::io::Result<()> {
        self.write_own(limit, normal)?;
        let mut doc = self.document().ok_or(std::io::ErrorKind::InvalidData)?;
        let build = doc.entry("build").or_insert(Item::Table(Table::new()));
        let build = build.as_table_like_mut().ok_or(std::io::ErrorKind::InvalidData)?;
        build.insert("rustc-wrapper", value(self.script().display().to_string()));
        if let Some(table) = doc["build"].as_table_mut()
            && let Some(mut key) = table.key_mut("rustc-wrapper")
        {
            key.leaf_decor_mut().set_prefix(NOTE);
        }
        write_file(&self.config(), &doc.to_string(), false)
    }

    fn set_theirs(&self, file: &Path, limit: u32, eased: bool) -> std::io::Result<()> {
        let now = std::fs::read_to_string(file).unwrap_or_default();
        let wrote = limit.to_string();
        if let Some((_, prev_wrote, prev_eased)) = self.read_memo()
            && now.trim() == wrote
            && prev_wrote == wrote
            && prev_eased == eased
        {
            return Ok(());
        }
        let was = match self.read_memo() {
            // Still what Desk wrote: what it was before stays the same.
            Some((was, prev_wrote, _)) if prev_wrote == now.trim() => was,
            _ => now.trim().to_string(),
        };
        let mark = if eased { "eased\n" } else { "" };
        std::fs::write(&self.memo, format!("{was}\n{wrote}\n{mark}"))?;
        write_file(file, &format!("{wrote}\n"), false)
    }

    /// `(was, wrote, eased)`: the limit before Desk touched it, what Desk wrote, and whether it was temporarily eased
    /// ("I need the power"). A crash while eased leaves the lowered number in their file (their script does not know a
    /// timed entry); the next start puts it back in `tidy`.
    fn read_memo(&self) -> Option<(String, String, bool)> {
        let text = std::fs::read_to_string(&self.memo).ok()?;
        let mut lines = text.lines();
        let was = lines.next()?.to_string();
        let wrote = lines.next()?.to_string();
        let eased = lines.next() == Some("eased");
        Some((was, wrote, eased))
    }

    /// As if Desk had never been here. The script stays until Desk starts again: builds that run now still use it.
    pub fn undo(&self) {
        let done = match self.find() {
            Found::Ours => self.remove_line().and_then(|()| write_file(&self.own_dir().join("limit"), "0\n", false)),
            Found::Theirs(file) => match self.read_memo() {
                Some((was, wrote, _)) if std::fs::read_to_string(&file).is_ok_and(|now| now.trim() == wrote) => {
                    if was.is_empty() { std::fs::remove_file(&file) } else { write_file(&file, &format!("{was}\n"), false) }
                }
                // Somebody chose another limit since.
                _ => Ok(()),
            },
            _ => Ok(()),
        };
        match done {
            Ok(()) => drop(std::fs::remove_file(&self.memo)),
            Err(e) => eprintln!("compilers: {e}"),
        }
    }

    fn remove_line(&self) -> std::io::Result<()> {
        let mut doc = self.document().ok_or(std::io::ErrorKind::InvalidData)?;
        let Some(build) = doc.get_mut("build").and_then(Item::as_table_like_mut) else { return Ok(()) };
        build.remove("rustc-wrapper");
        if build.is_empty() {
            doc.remove("build");
        }
        let text = doc.to_string();
        // Nothing else in it: Desk made the file.
        if text.trim().is_empty() { std::fs::remove_file(self.config()) } else { write_file(&self.config(), &text, false) }
    }

    /// At the start of Desk: the folder that `undo` left, once nothing points at it, and the limit of somebody's own
    /// queue if the previous Desk crashed while "I need the power" held it down.
    pub fn tidy(&self) {
        if let Found::Theirs(file) = self.find()
            && let Some((was, wrote, true)) = self.read_memo()
        {
            if std::fs::read_to_string(&file).is_ok_and(|now| now.trim() == wrote) {
                let _ = if was.is_empty() { std::fs::remove_file(&file) } else { write_file(&file, &format!("{was}\n"), false) };
            }
            let _ = std::fs::remove_file(&self.memo);
        }
        if self.find() != Found::Ours && self.document().is_some_and(|d| !d.to_string().contains("desk/rustc-queue")) {
            let _ = std::fs::remove_dir_all(self.own_dir());
        }
    }
}

/// Whole or not at all, in the place a link points to, with the rights the file had.
fn write_file(path: &Path, text: &str, runs: bool) -> std::io::Result<()> {
    use std::io::Write;
    let path = path.canonicalize().unwrap_or_else(|_| path.into());
    let dir = path.parent().ok_or(std::io::ErrorKind::InvalidInput)?;
    std::fs::create_dir_all(dir)?;
    let mut file = tempfile::NamedTempFile::new_in(dir)?;
    file.write_all(text.as_bytes())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let had = std::fs::metadata(&path).ok().map(|m| m.permissions().mode()).filter(|_| !runs);
        let mode = had.unwrap_or(if runs { 0o755 } else { 0o644 });
        file.as_file().set_permissions(std::fs::Permissions::from_mode(mode))?;
    }
    #[cfg(not(unix))]
    let _ = runs;
    file.persist(&path)?;
    Ok(())
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::process::Command;
    use std::time::{Duration, Instant};

    fn home() -> (tempfile::TempDir, Compilers) {
        let dir = tempfile::tempdir().unwrap();
        // A home with a space in its name.
        let home = dir.path().join("my home");
        std::fs::create_dir_all(home.join(".cargo")).unwrap();
        std::fs::create_dir_all(home.join("support")).unwrap();
        let c = Compilers::new(&home, home.join(".cargo"), true, &home.join("support"));
        (dir, c)
    }

    fn read(path: &Path) -> String {
        std::fs::read_to_string(path).unwrap()
    }

    #[test]
    fn adds_one_line_to_the_config_and_takes_only_that_line_away() {
        let (_dir, c) = home();
        let config = c.cargo_home.join("config.toml");
        for before in [
            "# mine\n[build]\nincremental = false # why\njobs = 1\n\n[net]\ngit-fetch-with-cli = true\n",
            "[target.x86_64-unknown-linux-gnu]\nlinker = \"clang\"\n",
            "build = { jobs = 1 }\n",
        ] {
            std::fs::write(&config, before).unwrap();
            assert!(c.set(2, false).is_some());
            let with = read(&config);
            assert!(before.lines().all(|l| with.contains(l) || l.starts_with("build = ")), "{with}");
            assert_eq!(c.find(), Found::Ours);
            // Again and again changes nothing more.
            c.set(1, true);
            c.set(2, false);
            assert_eq!(read(&config), with);
            c.undo();
            assert_eq!(read(&config).replace(' ', ""), before.replace(' ', ""));
            assert_eq!(c.find(), Found::Free);
        }
        // Builds that run now still find the script; the next start clears it away.
        assert!(c.script().exists());
        c.tidy();
        assert!(!c.own_dir().exists());
    }

    #[test]
    fn a_config_made_by_desk_goes_away_with_it_and_a_link_stays_a_link() {
        let (_dir, c) = home();
        let config = c.cargo_home.join("config.toml");
        c.set(2, false);
        assert!(config.exists());
        c.undo();
        assert!(!config.exists());
        let real = c.home.join("dotfiles.toml");
        std::fs::write(&real, "[build]\njobs = 1\n").unwrap();
        std::os::unix::fs::symlink(&real, &config).unwrap();
        c.set(2, false);
        assert!(config.is_symlink() && read(&real).contains("rustc-wrapper"));
        c.undo();
        assert_eq!(read(&real), "[build]\njobs = 1\n");
    }

    #[test]
    fn leaves_alone_what_is_not_its_own() {
        let (_dir, mut c) = home();
        let config = c.cargo_home.join("config.toml");
        for text in ["[build]\nrustc-wrapper = \"sccache\"\n", "[build\nbroken"] {
            std::fs::write(&config, text).unwrap();
            assert_eq!((c.can_limit(), c.set(2, false)), (false, None));
            c.undo();
            assert_eq!(read(&config), text);
        }
        assert!(!c.own_dir().exists());
        // No Rust: nothing appears.
        std::fs::remove_file(&config).unwrap();
        c.rust = false;
        assert_eq!((c.can_limit(), c.set(2, false)), (false, None));
        assert!(!config.exists());
    }

    #[test]
    fn sets_the_limit_of_a_queue_somebody_has_and_puts_it_back() {
        let (_dir, c) = home();
        let theirs = c.home.join("bin/rustc-queue");
        std::fs::create_dir_all(theirs.parent().unwrap()).unwrap();
        std::fs::write(&theirs, "# limit in ~/.config/heavy-work/rustc-limit\n").unwrap();
        let config = c.cargo_home.join("config.toml");
        let text = format!("[build]\njobs = 1\nrustc-wrapper = \"{}\"\n", theirs.display());
        std::fs::write(&config, &text).unwrap();
        let limit = c.home.join(".config/heavy-work/rustc-limit");
        std::fs::create_dir_all(limit.parent().unwrap()).unwrap();
        std::fs::write(&limit, "7\n").unwrap();
        assert_eq!(c.set(2, false), Some(2));
        assert_eq!(c.set(1, false), Some(1));
        assert_eq!(read(&limit), "1\n");
        c.undo();
        assert_eq!(read(&limit), "7\n");
        // A limit chosen by hand in the meantime is the one that counts.
        c.set(2, false);
        std::fs::write(&limit, "5\n").unwrap();
        c.undo();
        assert_eq!(read(&limit), "5\n");
        assert_eq!(read(&config), text);
        assert!(!c.own_dir().exists());
    }

    #[test]
    fn restores_eased_limit_of_their_queue_on_next_start_after_crash() {
        let (_dir, c) = home();
        let theirs = c.home.join("bin/rustc-queue");
        std::fs::create_dir_all(theirs.parent().unwrap()).unwrap();
        std::fs::write(&theirs, "# limit in ~/.config/heavy-work/rustc-limit\n").unwrap();
        let config = c.cargo_home.join("config.toml");
        std::fs::write(&config, format!("[build]\njobs = 2\nrustc-wrapper = \"{}\"\n", theirs.display())).unwrap();
        let limit = c.home.join(".config/heavy-work/rustc-limit");
        std::fs::create_dir_all(limit.parent().unwrap()).unwrap();
        std::fs::write(&limit, "7\n").unwrap();
        // Normal limit, then "I need the power" lowers it, then Desk crashes without calling end/undo.
        // Two builds of two compilers each, on a computer with fewer cores as many as it has.
        let cores = std::thread::available_parallelism().map_or(4, |n| n.get() as u32);
        assert_eq!(c.set(2, false), Some(cores.min(4)));
        assert_eq!(c.set(2, true), Some(1));
        assert_eq!(read(&limit), "1\n");
        let next = Compilers::new(&c.home, c.cargo_home.clone(), true, &c.home.join("support"));
        next.tidy();
        assert_eq!(read(&limit), "7\n");
        assert!(!next.memo.exists());
        // If the owner changed the file by hand after the crash, tidy keeps their number.
        assert_eq!(next.set(2, true), Some(1));
        std::fs::write(&limit, "6\n").unwrap();
        next.tidy();
        assert_eq!(read(&limit), "6\n");
    }

    /// Runs the script like Cargo: the program and its arguments.
    fn queued(c: &Compilers, args: &[&str]) -> Command {
        let mut cmd = Command::new(c.script());
        cmd.args(args);
        cmd
    }

    #[test]
    fn the_script_runs_so_many_at_once_and_follows_the_limit() {
        let (_dir, c) = home();
        c.write_own(1, 1).unwrap();
        let start = Instant::now();
        let mut first = queued(&c, &["/bin/sh", "-c", "sleep 3", "x", "--crate-name", "a"]).spawn().unwrap();
        std::thread::sleep(Duration::from_millis(300));
        let mut second = queued(&c, &["/bin/sh", "-c", "sleep 1", "x", "--crate-name", "a"]).spawn().unwrap();
        // A question is no compilation and never waits: the answer comes while the only place is still taken.
        assert_eq!(queued(&c, &["/bin/echo", "a b"]).output().unwrap().stdout, b"a b\n");
        assert!(first.try_wait().unwrap().is_none(), "answered after {:?}", start.elapsed());
        first.wait().unwrap();
        second.wait().unwrap();
        assert!(start.elapsed() >= Duration::from_secs(4), "{:?}", start.elapsed());

        // A higher limit lets in who already waits.
        let mut long = queued(&c, &["/bin/sh", "-c", "sleep 8", "x", "--crate-name", "a"]).spawn().unwrap();
        std::thread::sleep(Duration::from_millis(300));
        let mut waits = queued(&c, &["/bin/sh", "-c", "exit 3", "x", "--crate-name", "a"]).spawn().unwrap();
        std::thread::sleep(Duration::from_millis(500));
        assert!(waits.try_wait().unwrap().is_none());
        c.write_own(2, 2).unwrap();
        // The exit code of the compiler comes through.
        assert_eq!(waits.wait().unwrap().code(), Some(3));
        assert!(long.try_wait().unwrap().is_none());
        long.kill().unwrap();
        long.wait().unwrap();
    }

    /// A real Cargo with a home of its own: with the queue, after Desk is gone, and undone.
    #[test]
    fn cargo_builds_through_the_queue_and_without_desk() {
        let (dir, c) = home();
        let project = dir.path().join("hello");
        std::fs::create_dir_all(project.join("src")).unwrap();
        std::fs::write(project.join("Cargo.toml"), "[package]\nname = \"hello\"\nversion = \"0.1.0\"\nedition = \"2021\"\n").unwrap();
        std::fs::write(project.join("src/main.rs"), "fn main() {}\n").unwrap();
        let cargo = std::env::var("CARGO").unwrap_or_else(|_| "cargo".into());
        let build = || {
            let mut cmd = Command::new(&cargo);
            cmd.args(["build", "--offline", "-j", "1"]).current_dir(&project).env("CARGO_HOME", &c.cargo_home).env("CARGO_TARGET_DIR", project.join("target"));
            for name in ["RUSTC_WRAPPER", "RUSTC_WORKSPACE_WRAPPER", "CARGO_BUILD_RUSTC_WRAPPER"] {
                cmd.env_remove(name);
            }
            let _ = std::fs::remove_dir_all(project.join("target"));
            let out = cmd.output().unwrap();
            assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
            assert!(project.join("target/debug/hello").exists());
        };
        let places = || std::fs::read_dir(c.own_dir().join("slots")).unwrap().count();
        c.set(1, false).unwrap();
        build();
        assert!(places() > 0, "the compiler did not go through the queue");
        // The folder of Desk is deleted: Cargo has all it needs in its own.
        std::fs::remove_dir_all(c.home.join("support")).unwrap();
        std::fs::remove_dir_all(c.own_dir().join("slots")).unwrap();
        build();
        assert!(places() > 0);
        c.undo();
        c.tidy();
        build();
        assert!(!c.own_dir().exists());
    }

    #[test]
    fn a_broken_queue_never_stops_a_build() {
        let (_dir, c) = home();
        c.write_own(1, 1).unwrap();
        let ok = |c: &Compilers| queued(c, &["/bin/sh", "-c", "exit 0", "x", "--crate-name", "a"]).status().unwrap().success();
        for limit in ["", "nonsense", "0", "1 5 0"] {
            std::fs::write(c.own_dir().join("limit"), limit).unwrap();
            assert!(ok(&c), "{limit}");
        }
        std::fs::remove_file(c.own_dir().join("limit")).unwrap();
        assert!(ok(&c));
        std::fs::remove_dir_all(c.own_dir().join("slots")).unwrap();
        std::fs::write(c.own_dir().join("slots"), "a file").unwrap();
        std::fs::write(c.own_dir().join("limit"), "1").unwrap();
        assert!(ok(&c));
        // Without perl.
        let out = queued(&c, &["/bin/sh", "-c", "exit 0", "x", "--crate-name", "a"]).env("PATH", "/nowhere").status().unwrap();
        assert!(out.success());
    }
}
