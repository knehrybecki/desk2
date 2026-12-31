//! An agent whose program is not on this computer: what the person reads, and how its installer runs, at most one at
//! a time for an agent.

use super::{INSTALL_DIRS, catalog, first_word, installer, ps_quote, which};
use crate::tmux::shell_quote;
use std::path::Path;

/// What a terminal does when the agent it was opened for is not installed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Absent {
    /// Nothing opens; whoever asked for the session gets the reason.
    Refuse,
    /// The terminal says what is missing and stays a shell.
    Say,
    /// The installer runs in the terminal, then the agent.
    Install,
}

impl Absent {
    /// Only a click of the person may install. A session that comes back never does: with many of them each would
    /// start an installer of its own, in a terminal that nobody sees.
    pub(crate) fn when_opened(by_hand: bool, restore: bool, has_task: bool) -> Self {
        match (restore, by_hand) {
            (true, _) => Self::Say,
            (false, true) => Self::Install,
            // A shell would take the task and lose it.
            (false, false) if has_task => Self::Refuse,
            (false, false) => Self::Say,
        }
    }
}

/// What a launch script does before an agent that Desk did not find.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum Step {
    /// (POSIX sh, PowerShell)
    Install(&'static str, &'static str),
    Say(String),
}

pub(super) fn step(id: &str, folder: &Path, absent: Absent) -> Step {
    match installer(id).filter(|_| absent == Absent::Install) {
        Some((sh, ps)) => Step::Install(sh, ps),
        None => Step::Say(text(id, id, folder)),
    }
}

/// Which agent is missing, on which computer, and what to do. The conversation can be open on another computer, so
/// the text names the one without the agent. `program`: what an agent added by hand runs.
pub(crate) fn text(agent: &str, program: &str, folder: &Path) -> String {
    let entry = catalog::get(if agent == "agy" { "antigravity" } else { agent });
    // Gemini runs through Antigravity, and Desk installs that one for it.
    let installed_as = if agent == "gemini" && which("agy").is_none() { catalog::get("antigravity") } else { entry };
    let windows = cfg!(windows);
    let help = match installed_as {
        Some(e) => e.installer(windows).map_or(Help::Page(e.home), |command| Help::Command { command, windows }),
        None => Help::Program(program),
    };
    words(crate::i18n::english(), entry.map_or(agent, |e| e.name), &crate::computer_name(), in_wsl(folder), &help)
}

enum Help<'a> {
    Command { command: &'a str, windows: bool },
    Page(&'a str),
    Program(&'a str),
}

fn words(english: bool, name: &str, computer: &str, wsl: bool, help: &Help) -> String {
    let mut said = match (english, computer.is_empty()) {
        (false, false) => format!("Program {name} nie jest zainstalowany na komputerze {computer}."),
        (false, true) => format!("Program {name} nie jest zainstalowany na tym komputerze."),
        (true, false) => format!("{name} is not installed on the computer {computer}."),
        (true, true) => format!("{name} is not installed on this computer."),
    };
    if wsl {
        said.push_str(if english {
            " The project is in WSL, but Desk on Windows needs the agent installed in Windows: it does not start the one from WSL yet."
        } else {
            " Projekt leży w WSL, ale Desk na Windowsie potrzebuje agenta zainstalowanego w Windowsie: tego z WSL jeszcze nie uruchamia."
        });
    }
    // The command stands last, so that no full stop is copied with it.
    said.push_str(&match (english, help) {
        (false, Help::Command { command, windows }) => format!(" Zainstaluj go tam i spróbuj jeszcze raz. Polecenie do {}: {command}", if *windows { "PowerShella" } else { "terminala" }),
        (true, Help::Command { command, windows }) => format!(" Install it there and try again. Command for {}: {command}", if *windows { "PowerShell" } else { "the terminal" }),
        (false, Help::Page(home)) => format!(" Zainstaluj go tam i spróbuj jeszcze raz. Instrukcja: https://{home}"),
        (true, Help::Page(home)) => format!(" Install it there and try again. Instructions: https://{home}"),
        (false, Help::Program(program)) => format!(" Zainstaluj go tam albo popraw polecenie tego agenta. Desk szuka programu: {program}"),
        (true, Help::Program(program)) => format!(" Install it there or correct the command of this agent. Desk looks for the program: {program}"),
    });
    said
}

/// A folder of a Linux distribution, as Windows sees it.
fn in_wsl(folder: &Path) -> bool {
    let path = folder.to_string_lossy().replace('/', "\\").to_ascii_lowercase();
    let share = path.strip_prefix(r"\\?\unc\").or_else(|| path.strip_prefix(r"\\")).unwrap_or_default();
    share.starts_with(r"wsl.localhost\") || share.starts_with(r"wsl$\")
}

/// The agent when the shell of the terminal finds it after all (its PATH may be newer than Desk's), else the text.
pub(super) fn run_or_say(program: &str, run: &str, text: &str) -> String {
    let script = format!("command -v {} >/dev/null 2>&1 && exec {run}\nprintf '%s\\n' {}", shell_quote(program), shell_quote(text));
    format!("/bin/sh -c {}", shell_quote(&script))
}

pub(super) fn run_or_say_in_powershell(program: &str, run: &str, text: &str) -> String {
    format!("if (Get-Command {} -ErrorAction SilentlyContinue) {{ {run} }} else {{ Write-Host {} }}", ps_quote(program), ps_quote(text))
}

pub(super) fn installing(id: &str, command: &str) -> String {
    tr!(
        format!("desk: {id} nie jest zainstalowany. Instaluję: {command}"),
        format!("desk: {id} is not installed. Installing: {command}")
    )
}

pub(super) fn failed() -> &'static str {
    tr!("desk: instalacja się nie udała", "desk: the install failed")
}

fn already_installing(id: &str) -> String {
    tr!(
        format!("desk: {id} instaluje się już w innym terminalu. Poczekaj, aż skończy, i spróbuj jeszcze raz."),
        format!("desk: {id} is already being installed in another terminal. Wait until it ends and try again.")
    )
}

/// Lines of a `/bin/sh -c` script that install `id` in view and end the script when that fails. The link holds the
/// number of the shell that installs. One left by a closed terminal is recognised by it and does not count.
pub(super) fn install_lines(id: &str, install: &str) -> Vec<String> {
    let need = first_word(install).unwrap_or("sh");
    let hint = if need == "npm" { " (Node.js: https://nodejs.org)" } else { "" };
    let say = |text: &str| format!("echo {}", shell_quote(text));
    vec![
        format!(
            "command -v {need} >/dev/null 2>&1 || {{ {}; exit 1; }}",
            say(&tr!(
                format!("desk: do instalacji potrzebny jest {need}{hint}"),
                format!("desk: installing needs {need}{hint}")
            ))
        ),
        format!("lock=\"${{TMPDIR:-/tmp}}/desk-install-{id}.$(id -u)\""),
        format!("busy() {{ {}; exit 1; }}", say(&already_installing(id))),
        "if ! ln -sn \"$$\" \"$lock\" 2>/dev/null; then".into(),
        format!("case \"$(ps -ww -p \"$(readlink \"$lock\")\" -o args= 2>/dev/null)\" in */desk-install-{id}.*) busy;; esac"),
        "rm -f \"$lock\"".into(),
        // Without a link nobody has it either: a folder that cannot be written to must not stop the install.
        "ln -sn \"$$\" \"$lock\" 2>/dev/null || [ ! -L \"$lock\" ] || busy".into(),
        "fi".into(),
        "trap 'rm -f \"$lock\"' EXIT".into(),
        say(&installing(id, install)),
        format!("{install} || {{ {}; exit 1; }}", say(failed())),
        "rm -f \"$lock\"; trap - EXIT".into(),
        format!("PATH=\"{INSTALL_DIRS}:$PATH\"; export PATH"),
    ]
}

/// The same for PowerShell, as one line. After it `$mine` says whether this terminal installed, and `$ok` how that
/// went. Windows gives the mutex back when its terminal is closed.
pub(super) fn install_in_powershell(id: &str, install: &str) -> String {
    format!(
        "$ok = $false; $lock = New-Object System.Threading.Mutex($false, {}); try {{ $mine = $lock.WaitOne(0) }} catch {{ $mine = $true }}; \
         if ($mine) {{ try {{ Write-Host {}; {install}; $ok = $? }} finally {{ $lock.ReleaseMutex() }} }} else {{ Write-Host {} }}",
        ps_quote(&format!("Local\\desk-install-{id}")),
        ps_quote(&installing(id, install)),
        ps_quote(&already_installing(id)),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_text_names_the_agent_the_computer_and_the_way_out() {
        let ps = Help::Command { command: "irm https://claude.ai/install.ps1 | iex", windows: true };
        let pl = words(false, "Claude Code", "DESK-WINDOWS", false, &ps);
        assert_eq!(pl, "Program Claude Code nie jest zainstalowany na komputerze DESK-WINDOWS. Zainstaluj go tam i spróbuj jeszcze raz. Polecenie do PowerShella: irm https://claude.ai/install.ps1 | iex");
        let en = words(true, "Claude Code", "DESK-WINDOWS", true, &ps);
        assert!(en.starts_with("Claude Code is not installed on the computer DESK-WINDOWS. The project is in WSL, but Desk on Windows needs"), "{en}");
        assert!(words(false, "Claude Code", "DESK-WINDOWS", true, &ps).contains("potrzebuje agenta zainstalowanego w Windowsie: tego z WSL jeszcze nie uruchamia"));
        // Every agent Desk knows, and one added by hand.
        for entry in catalog::CATALOG {
            let said = text(entry.id, entry.cmd, Path::new("/p"));
            assert!(said.contains(entry.name) && said.contains("https://") | said.contains(" install "), "{said}");
            assert!(!said.contains("WSL"), "{said}");
        }
        assert!(text("mine", "my-tool", Path::new("/p")).ends_with(": my-tool"));
    }

    #[test]
    fn folders_of_wsl_are_known_in_every_spelling() {
        for path in [r"\\wsl.localhost\Ubuntu\home\k\sklep", r"\\wsl$\Ubuntu\home", r"\\WSL$\Debian\srv", r"\\?\UNC\wsl.localhost\Ubuntu\home", "//wsl.localhost/Ubuntu/home"] {
            assert!(in_wsl(Path::new(path)), "{path}");
        }
        for path in [r"C:\Projekty\wsl$\x", r"\\serwer\wsl.localhost\x", "/home/k/wsl.localhost/x", r"\\wsl.localhost.firma.pl\x", ""] {
            assert!(!in_wsl(Path::new(path)), "{path}");
        }
    }

    #[test]
    fn only_a_click_installs_and_never_a_session_that_comes_back() {
        assert_eq!(Absent::when_opened(true, false, true), Absent::Install);
        assert_eq!(Absent::when_opened(true, true, false), Absent::Say);
        assert_eq!(Absent::when_opened(false, false, true), Absent::Refuse);
        for absent in [Absent::Say, Absent::Refuse] {
            assert!(matches!(step("claude", Path::new("/p"), absent), Step::Say(said) if said.contains("Claude Code")));
        }
        assert!(matches!(step("claude", Path::new("/p"), Absent::Install), Step::Install(..)));
        // No command is known for this one.
        assert!(matches!(step("grok", Path::new("/p"), Absent::Install), Step::Say(_)));
    }

    #[cfg(unix)]
    mod in_sh {
        use super::*;
        use std::os::unix::fs::PermissionsExt;
        use std::process::{Command, Stdio};

        fn program(path: &Path, body: &str) {
            std::fs::write(path, format!("#!/bin/sh\n{body}\n")).unwrap();
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
        }

        fn sh(script: &str, dir: &Path) -> Command {
            let mut c = crate::background::command("/bin/sh");
            c.args(["-c", script]).env_clear().env("HOME", dir).env("TMPDIR", dir).env("DIR", dir).env("PATH", format!("{}:/usr/bin:/bin", dir.display()));
            c
        }

        #[test]
        fn two_terminals_do_not_install_the_same_agent_at_once() {
            let tmp = tempfile::tempdir().unwrap();
            let dir = tmp.path();
            // Installs until the test lets it end.
            program(&dir.join("npm"), "echo x >> \"$DIR/runs\"\nuntil [ -e \"$DIR/go\" ]; do sleep 0.05; done");
            let script = install_lines("codex", "npm install").join("\n") + "\necho done";
            let runs = || std::fs::read_to_string(dir.join("runs")).unwrap_or_default().lines().count();
            let first = sh(&script, dir).stdout(Stdio::piped()).spawn().unwrap();
            let start = std::time::Instant::now();
            while runs() == 0 {
                assert!(start.elapsed().as_secs() < 20, "the installer did not start");
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            let second = sh(&script, dir).output().unwrap();
            // Another agent does not wait for this one.
            std::fs::write(dir.join("go"), "").unwrap();
            let first = first.wait_with_output().unwrap();
            let said = |out: &std::process::Output| String::from_utf8_lossy(&out.stdout).into_owned();
            assert!(said(&second).contains(&already_installing("codex")) && !said(&second).contains("done"), "{}", said(&second));
            assert!(said(&first).ends_with("done\n"), "{}", said(&first));
            assert_eq!(runs(), 1);
            // Free again, also after a terminal that was closed in the middle and left its link.
            let uid = String::from_utf8(crate::background::command("id").arg("-u").output().unwrap().stdout).unwrap();
            std::os::unix::fs::symlink("999999", dir.join(format!("desk-install-codex.{}", uid.trim()))).unwrap();
            assert!(said(&sh(&script, dir).output().unwrap()).ends_with("done\n"));
            assert_eq!(runs(), 2);
        }

        #[test]
        fn a_terminal_without_the_agent_says_so_and_runs_one_that_its_shell_finds() {
            let tmp = tempfile::tempdir().unwrap();
            let out = |script: &str| String::from_utf8(sh(script, tmp.path()).output().unwrap().stdout).unwrap();
            let script = run_or_say("claude", "claude --x", "it's missing");
            assert_eq!(out(&script), "it's missing\n");
            program(&tmp.path().join("claude"), "echo ran \"$@\"");
            assert_eq!(out(&script), "ran --x\n");
        }
    }
}
