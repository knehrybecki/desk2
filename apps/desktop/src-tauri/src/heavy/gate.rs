//! The gate before heavy commands of Claude: a PreToolUse hook that asks Desk and waits for its answer.
//!
//! The time in a hook does not count towards the time limit of the command, so waiting never makes a command fail, and
//! afterwards the agent is told that it waited. Codex and the other agents have no such gate: their hooks need the trust of the
//! person, which Desk does not give by itself.
//!
//! The files, in `desk2-runtime/queue`: `on` holds the pid of Desk and is written anew every few seconds; without it, or
//! with one that is old, no hook waits. `<id>.req` is a question (the pid of the agent, then what the hook was given),
//! `<id>.go` the answer: what the hook prints, often nothing.

use super::{Kind, Reason};
use serde_json::json;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// Longer than anything should wait, and under the limit of the hook, so it always ends by itself.
const LONGEST: u64 = 3_500;
pub const HOOK_TIMEOUT: u64 = 3_600;
/// Waiting that nobody needs to hear about.
const NOTABLE: Duration = Duration::from_secs(5);

pub const SCRIPT: &str = r#"#!/bin/sh
# Written by Desk. Before a build or a whole test suite of an agent this asks Desk whether it may start and waits for the
# answer. Without a running Desk it lets everything through.
q="${0%/*}/queue"
[ -f "$q/on" ] || exit 0
payload=$(cat)
case $payload in
  *cargo*|*test*|*build*|*jest*|*xcodebuild*|*gradle*|*playwright*|*cypress*|*mocha*|*ninja*|*rspec*|*phpunit*|*tox*|*ava*) ;;
  *) exit 0 ;;
esac
desk_runs() {
  [ -n "$(find "$q/on" -mmin -1 2>/dev/null)" ] || return 1
  pid=$(cat "$q/on" 2>/dev/null)
  [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null
}
desk_runs || exit 0
umask 077
id="$(date +%s).$$"
trap 'rm -f "$q/$id.req" "$q/$id.tmp" "$q/$id.go"' EXIT
trap 'exit 0' HUP INT TERM
printf '%s\n%s\n' "$PPID" "$payload" > "$q/$id.tmp" 2>/dev/null && mv -f "$q/$id.tmp" "$q/$id.req" || exit 0
i=0
while [ "$i" -lt 10 ]; do
  [ -f "$q/$id.go" ] && break
  sleep 0.2
  i=$((i + 1))
done
i=0
while [ ! -f "$q/$id.go" ]; do
  if [ "$i" -ge "${DESK_QUEUE_WAIT:-3500}" ]; then
    printf '%s\n' '{"hookSpecificOutput":{"hookEventName":"PreToolUse","additionalContext":"Desk held this command for almost an hour, because the computer was busy, and now lets it start. It was not hanging."}}'
    exit 0
  fi
  # Desk quit or crashed: nobody would answer.
  [ $((i % 5)) -eq 0 ] && { desk_runs || exit 0; }
  sleep 1
  i=$((i + 1))
done
cat "$q/$id.go" 2>/dev/null
exit 0
"#;

/// The hook for `claude --settings`.
pub fn hook(script: &Path) -> serde_json::Value {
    json!([{
        "matcher": "Bash",
        "hooks": [{
            "type": "command",
            "command": crate::tmux::shell_quote(&script.display().to_string()),
            "timeout": HOOK_TIMEOUT,
            "statusMessage": tr!("Desk: ciężkie zadania czekają tu na swoją kolej", "Desk: heavy tasks wait here for their turn"),
        }]
    }])
}

pub struct Question {
    pub id: String,
    /// The agent that wants to run the command.
    pub agent: u32,
    pub kind: Option<Kind>,
    /// The shell command as given to Bash, for hooks such as a shared test-result cache.
    pub command: String,
    /// The working directory reported by Claude's PreToolUse hook, if present.
    pub cwd: Option<PathBuf>,
}

pub struct Gate {
    dir: PathBuf,
}

impl Gate {
    pub fn new(runtime: &Path) -> Self {
        Self { dir: runtime.join("queue") }
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    /// Hooks wait from now on. Called again every few seconds.
    pub fn open(&self) {
        let _ = std::fs::create_dir_all(&self.dir);
        let tmp = self.dir.join("on.tmp");
        if std::fs::write(&tmp, std::process::id().to_string()).is_ok() {
            let _ = std::fs::rename(tmp, self.dir.join("on"));
        }
    }

    /// Nobody waits any more.
    pub fn close(&self) {
        let _ = std::fs::remove_file(self.dir.join("on"));
        for id in self.ids() {
            self.answer(&id, "");
        }
    }

    pub fn ids(&self) -> Vec<String> {
        let Ok(files) = std::fs::read_dir(&self.dir) else { return Vec::new() };
        let mut ids: Vec<String> = files
            .flatten()
            .filter_map(|f| Some(f.file_name().to_str()?.strip_suffix(".req")?.to_string()))
            // Skip questions already answered: the hook removes `.req` only after reading `.go`.
            .filter(|id| !self.dir.join(format!("{id}.go")).exists())
            .collect();
        // They begin with the time.
        ids.sort();
        ids
    }

    pub fn read(&self, id: &str) -> Option<Question> {
        let text = std::fs::read_to_string(self.dir.join(format!("{id}.req"))).ok()?;
        let (agent, payload) = text.split_once('\n')?;
        let payload: serde_json::Value = serde_json::from_str(payload).unwrap_or_default();
        let command = payload["tool_input"]["command"].as_str().unwrap_or_default().to_string();
        let cwd = payload["cwd"].as_str().filter(|s| !s.is_empty()).map(PathBuf::from);
        let kind = (!command.is_empty()).then(|| super::classify::command(&command)).flatten();
        Some(Question { id: id.into(), agent: agent.trim().parse().ok()?, kind, command, cwd })
    }

    /// Lets the command start; the hook prints `text`.
    pub fn answer(&self, id: &str, text: &str) {
        let tmp = self.dir.join(format!("{id}.answer"));
        if std::fs::write(&tmp, text).is_ok() {
            let _ = std::fs::rename(tmp, self.dir.join(format!("{id}.go")));
        }
    }

    /// What killed hooks left behind.
    pub fn sweep(&self) {
        let Ok(files) = std::fs::read_dir(&self.dir) else { return };
        for file in files.flatten().filter(|f| f.file_name() != "on") {
            let old = file.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|age| age.as_secs() > LONGEST + 60);
            // An answer that nobody took: its question is gone.
            let orphan = file.path().extension().is_some_and(|e| e == "go") && !file.path().with_extension("req").exists();
            if old || orphan {
                let _ = std::fs::remove_file(file.path());
            }
        }
    }
}

/// A plain PreToolUse note for the agent (e.g. from an external test-result cache).
pub fn note(context: &str) -> String {
    if context.is_empty() {
        return String::new();
    }
    json!({
        "hookSpecificOutput": {
            "hookEventName": "PreToolUse",
            "additionalContext": context,
        }
    })
    .to_string()
}

/// What the agent and the person read once the command starts. The agent reads English, the person the language of Desk.
pub fn told(kind: Kind, waited: Duration, reason: Option<Reason>) -> String {
    let (Some(reason), true) = (reason, waited >= NOTABLE) else { return String::new() };
    let secs = waited.as_secs();
    let time = if secs < 60 { format!("{secs} s") } else { format!("{} min", (secs + 30) / 60) };
    let because = match reason {
        Reason::Full { used, limit } => format!("{used} of {limit} {} were already running on this computer", if kind == Kind::Test { "test suites" } else { "builds" }),
        Reason::Power => "the owner needed the full power of the computer".into(),
        Reason::Hot => "the processor was too hot".into(),
        Reason::Memory => "little memory was left on this computer".into(),
    };
    let short = match reason {
        Reason::Full { used, limit } => tr!(format!("zajęte {used} z {limit}"), format!("{used} of {limit} taken")),
        Reason::Power => tr!("moc dla Ciebie", "power for you").into(),
        Reason::Hot => tr!("za gorąco", "too hot").into(),
        Reason::Memory => tr!("mało pamięci", "little memory").into(),
    };
    let what = match kind {
        Kind::Test => tr!("testy czekały", "the tests waited"),
        Kind::Build => tr!("kompilacja czekała", "the build waited"),
    };
    json!({
        "systemMessage": format!("Desk: {what} {time} ({short})."),
        "hookSpecificOutput": {
            "hookEventName": "PreToolUse",
            "additionalContext": format!("Desk held this command in its queue for {time} before starting it, because {because}. It was not hanging, and the wait did not count towards the time limit of the command."),
        }
    })
    .to_string()
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::io::Write;
    use std::process::{Child, Command, Stdio};

    struct Bench {
        _dir: tempfile::TempDir,
        script: PathBuf,
        gate: Gate,
    }

    fn bench() -> Bench {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        // A folder like "Application Support".
        let runtime = dir.path().join("with space");
        std::fs::create_dir_all(&runtime).unwrap();
        let script = runtime.join("desk-queue.sh");
        std::fs::write(&script, SCRIPT).unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        Bench { gate: Gate::new(&runtime), script, _dir: dir }
    }

    fn run(bench: &Bench, command: &str, wait: &str) -> Child {
        let mut child = Command::new(&bench.script).env("DESK_QUEUE_WAIT", wait).stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
        let payload = json!({ "tool_name": "Bash", "tool_input": { "command": command } }).to_string();
        // A hook that has nothing to ask may be gone already.
        let _ = child.stdin.take().unwrap().write_all(payload.as_bytes());
        child
    }

    fn output(child: Child) -> String {
        let out = child.wait_with_output().unwrap();
        assert!(out.status.success());
        String::from_utf8(out.stdout).unwrap()
    }

    fn question(gate: &Gate) -> Question {
        for _ in 0..100 {
            if let Some(id) = gate.ids().first() {
                return gate.read(id).unwrap();
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        panic!("the hook asked nothing");
    }

    #[test]
    fn a_heavy_command_waits_for_the_answer_and_hears_that_it_waited() {
        let b = bench();
        b.gate.open();
        let child = run(&b, "echo 'ą \"x\"' && pnpm test", "60");
        let q = question(&b.gate);
        assert_eq!((q.agent, q.kind), (std::process::id(), Some(Kind::Test)));
        b.gate.answer(&q.id, &told(Kind::Test, Duration::from_secs(130), Some(Reason::Full { used: 2, limit: 2 })));
        let said: serde_json::Value = serde_json::from_str(&output(child)).unwrap();
        assert_eq!(said["hookSpecificOutput"]["hookEventName"], "PreToolUse");
        let context = said["hookSpecificOutput"]["additionalContext"].as_str().unwrap();
        assert!(context.contains("2 min") && context.contains("2 of 2 test suites") && context.contains("not hanging"), "{context}");
        // It never decides about permissions.
        assert!(said["hookSpecificOutput"].get("permissionDecision").is_none());
        // Nothing of it is left.
        assert_eq!(std::fs::read_dir(b.gate.dir()).unwrap().count(), 1);
    }

    #[test]
    fn nobody_waits_without_desk() {
        let b = bench();
        // Never opened, an old mark, a Desk that died, one that quits while a command waits.
        assert_eq!(output(run(&b, "cargo build", "60")), "");
        b.gate.open();
        let on = b.gate.dir().join("on");
        let file = std::fs::File::options().write(true).open(&on).unwrap();
        file.set_modified(std::time::SystemTime::now() - Duration::from_secs(300)).unwrap();
        assert_eq!(output(run(&b, "cargo build", "60")), "");
        std::fs::write(&on, "99999999").unwrap();
        assert_eq!(output(run(&b, "cargo build", "60")), "");
        b.gate.open();
        let child = run(&b, "cargo build", "60");
        question(&b.gate);
        b.gate.close();
        assert_eq!(output(child), "");
    }

    #[test]
    fn other_commands_do_not_ask_and_the_wait_has_an_end() {
        let b = bench();
        b.gate.open();
        assert_eq!(output(run(&b, "ls -la", "60")), "");
        let long = output(run(&b, "cargo build", "1"));
        assert!(serde_json::from_str::<serde_json::Value>(&long).is_ok(), "{long}");
        assert!(b.gate.ids().is_empty());
        // Short waits are not worth a word.
        assert_eq!(told(Kind::Build, Duration::from_secs(1), Some(Reason::Power)), "");
        assert_eq!(told(Kind::Build, Duration::from_secs(99), None), "");
    }

    #[test]
    fn answered_question_is_not_returned_again_before_hook_cleans_up() {
        let b = bench();
        b.gate.open();
        let req = b.gate.dir().join("100.1.req");
        std::fs::write(&req, "123\n{\"cwd\":\"/work/app\",\"tool_input\":{\"command\":\"pnpm test\"}}\n").unwrap();
        assert_eq!(b.gate.ids(), ["100.1"]);
        let q = b.gate.read("100.1").unwrap();
        assert_eq!((q.agent, q.kind, q.command.as_str(), q.cwd.as_deref()), (123, Some(Kind::Test), "pnpm test", Some(Path::new("/work/app"))));
        // Once `.go` is written, `.req` may still be on disk until the hook finishes cleanup.
        b.gate.answer("100.1", "first");
        assert!(b.gate.ids().is_empty());
        // Closing does not overwrite an already answered `.go`.
        b.gate.close();
        assert_eq!(std::fs::read_to_string(b.gate.dir().join("100.1.go")).unwrap(), "first");
    }
}
