//! A run of a bot on Mistral Vibe. Vibe gets a time limit of its own, before Desk's: work that it cuts short is
//! asked for its answer once more, in the same session and with no more work allowed. All of it is set with the
//! arguments and variables of this start, never in the settings of the user.

use super::{Ended, attempt_of, denied_names, metered_command, run_metered, timed_out, unfinished, unmarked};
use crate::routing_runtime::Attempt;
use crate::run_meter::Meter;
use serde_json::Value;
use std::io::{BufRead, BufReader};
use std::path::Path;
use std::process::Command;
use std::sync::atomic::AtomicBool;
use std::time::{Duration, Instant};

/// How long before Desk's own limit Vibe stops the work, so that there is time to ask for the answer.
/// Long enough for the answer after a long conversation; the slowest model call seen in one took 1.5 minutes.
pub(super) const WRAP_UP: Duration = Duration::from_secs(8 * 60);
/// `vibe --time-limit` ends with this code.
const TIME_LIMIT_EXIT: i32 = 3;
/// What is left for Vibe to start and to end within Desk's limit.
const MARGIN: Duration = Duration::from_secs(20);
/// After this much thinking about a summary of the conversation Vibe asks for it again, briefly. Its own limit is
/// 32000; a model that always thinks its most took 5.5 minutes for one summary.
const SUMMARY_THINKING: (&str, &str) = ("VIBE_COMPACTION_REASONING_LIMIT_TOKENS", "4000");
/// Far above any window: Vibe moves it to the highest it allows, so that the answer is not preceded by a summary.
const NO_SUMMARY: (&str, &str) = ("VIBE_AUTO_COMPACT_THRESHOLD", "1000000000");

/// What Vibe was doing when it was stopped.
#[derive(Debug, PartialEq)]
enum Stopped {
    Summary,
    Model,
    Tool(String),
}

/// Reads the copy of the session journal that `--output-dir` leaves: the last call of the model or of a tool.
fn stopped_at(session: &Path) -> Option<Stopped> {
    let mut journals: Vec<_> = std::fs::read_dir(session.join("journal")).ok()?.flatten().map(|file| file.path()).collect();
    journals.sort();
    let mut last = None;
    for path in journals {
        let Ok(file) = std::fs::File::open(path) else { continue };
        for line in BufReader::new(file).lines().map_while(Result::ok).filter(|line| line.contains("\"action_intent\"")) {
            let Ok(record) = serde_json::from_str::<Value>(&line) else { continue };
            let payload = &record["payload"];
            match (record["type"].as_str(), payload["kind"].as_str()) {
                (Some("action_intent"), Some("completion")) => {
                    last = Some(if payload["request"]["purpose"] == "compaction" { Stopped::Summary } else { Stopped::Model });
                }
                (Some("action_intent"), Some("tool")) => last = payload["request"]["call"]["name"].as_str().map(|name| Stopped::Tool(name.into())),
                _ => {}
            }
        }
    }
    last
}

fn where_sentence(stopped: Option<Stopped>) -> String {
    match stopped {
        Some(Stopped::Summary) => tr!("W chwili przerwania model streszczał długą rozmowę.", "The model was summarizing a long conversation when it was stopped.").into(),
        Some(Stopped::Model) => tr!("W chwili przerwania model układał odpowiedź.", "The model was writing when it was stopped.").into(),
        Some(Stopped::Tool(name)) => {
            // The name of a tool of a server is whatever that server says: one short line of it.
            let name: String = name.chars().filter(|c| !c.is_control()).take(80).collect();
            let what = denied_names(&[name]);
            tr!(format!("W chwili przerwania trwało jeszcze: {what}."), format!("Still running when it was stopped: {what}."))
        }
        None => String::new(),
    }
}

/// A Vibe from before these flags stops at once and names the one it does not know.
fn unknown_flag(stderr: &str) -> bool {
    stderr.contains("unexpected argument") && ["--session-id", "--time-limit", "--output-dir"].iter().any(|flag| stderr.contains(flag))
}

/// `command` starts `vibe` with these arguments, in the folder and with the account of the bot.
#[allow(clippy::too_many_arguments)]
pub(super) fn attempt(
    command: &dyn Fn(&[String]) -> Result<Command, String>,
    args: &[String],
    prompt: String,
    remaining: Option<u64>,
    total: Duration,
    wrap_up: Duration,
    progress: &dyn Fn(u64),
    clean: &dyn Fn(&str) -> String,
) -> Result<Attempt, String> {
    let deadline = Instant::now() + total;
    let never = AtomicBool::new(false);
    let input_size = crate::router::estimate_tokens(&prompt);
    let session = crate::chatgpt_dot::uuid_v4();
    let out = tempfile::tempdir().map_err(|e| e.to_string())?;
    let start = |args: &[String]| -> Result<Command, String> {
        let mut command = command(args)?;
        if std::env::var_os(SUMMARY_THINKING.0).is_none() {
            command.env(SUMMARY_THINKING.0, SUMMARY_THINKING.1);
        }
        Ok(command)
    };

    let mut first = args.to_vec();
    first.extend(["--session-id".into(), session.clone(), "--time-limit".into(), (total - wrap_up).as_secs().to_string()]);
    first.extend(["--output-dir".into(), out.path().display().to_string()]);
    let mut meter = Meter::default();
    let ended = run_metered(start(&first)?, prompt.clone(), deadline, remaining, input_size, &mut meter, progress, &never)?;
    match &ended {
        Ended::Exited { success: false, stderr, .. } if meter.text.is_empty() && unknown_flag(stderr) => {
            return metered_command(command(args)?, prompt, remaining, total, progress, clean, &never);
        }
        Ended::Exited { code: Some(TIME_LIMIT_EXIT), .. } if meter.error.is_none() => {}
        _ => return Ok(attempt_of(ended, meter, input_size, total, clean)),
    }

    // Cut short. What it wrote so far is kept apart from what it says when asked.
    let words = std::mem::take(&mut meter.text);
    let denied = meter.denied.clone();
    let stopped = stopped_at(&out.path().join("session"));
    let left = deadline.saturating_duration_since(Instant::now()).saturating_sub(MARGIN);
    let mut problem = None;
    let mut answered = false;
    if !left.is_zero() {
        // "ask" without a person refuses what would still change something. A resumed session keeps its model.
        let again: Vec<String> = ["-p", "--output", "streaming", "--approval-policy", "ask", "--resume", &session, "--time-limit", &left.as_secs().to_string()]
            .map(String::from)
            .into();
        let ask = tr!(
            "Czas na to zadanie się kończy. Nie uruchamiaj już żadnych narzędzi. Odpowiedz teraz końcową odpowiedzią z tego, co już masz, w formie, o którą prosiło polecenie. Napisz w niej, czego nie udało się sprawdzić.",
            "The time for this task is running out. Do not run any more tools. Give your final answer now from what you already have, in the form the task asked for. Say in it what you could not check."
        );
        let ended = start(&again).and_then(|mut command| {
            command.env(NO_SUMMARY.0, NO_SUMMARY.1);
            run_metered(command, ask.to_string(), deadline, remaining, input_size, &mut meter, progress, &never)
        });
        match ended {
            Ok(Ended::Exited { success: true, .. }) if meter.error.is_none() => answered = !meter.text.trim().is_empty(),
            Ok(Ended::Exited { code: Some(TIME_LIMIT_EXIT), .. } | Ended::TimedOut) => {}
            Ok(Ended::Exited { stderr, .. }) => problem = meter.error.take().or(Some(stderr)),
            Ok(Ended::Stopped) => problem = meter.error.take(),
            Err(e) => problem = Some(e),
        }
    }

    let tokens = meter.accounted(input_size);
    let mut attempt = Attempt { tokens, estimated: !meter.reported, denied, ..Default::default() };
    if answered {
        // A look that was cut short is never silent: without the marker the owner hears of it.
        attempt.text = clean(unmarked(&meter.text));
        attempt.note = Some(tr!("Czas się kończył, więc bot odpowiedział z tego, co zdążył sprawdzić.", "Time was running out, so the bot answered from what it had checked.").into());
        return Ok(attempt);
    }
    // Why, then where, on one line of the card of the run. Where is kept out of `error`: it names a tool, and
    // what `error` says decides whether the work moves to another account and runs again.
    let mut detail = vec![where_sentence(stopped)];
    detail.push(tr!("Prośba o wynik z tego, co już miał, też się nie powiodła.", "Asking for a result from what it had did not work either.").into());
    detail.retain(|sentence| !sentence.is_empty());
    let last = if meter.text.trim().is_empty() { &words } else { &meter.text };
    let mut partial = unfinished(meter.steps, &meter.used, last, clean);
    if let Some(problem) = problem.filter(|p| !p.trim().is_empty()) {
        partial = format!("{partial}\n\n{}", problem.trim()).trim().to_string();
    }
    attempt.text = clean(last);
    attempt.error = Some(format!("{}.", timed_out(total)));
    attempt.detail = clean(&detail.join(" "));
    attempt.partial = clean(&partial);
    Ok(attempt)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::path::Path;

    /// A stand-in for `vibe`: it writes down how it was started, then does what `FAKE` says.
    const SCRIPT: &str = r#"
printf '%s\n' "$*" >> "$LOG"
printf 'threshold=%s reasoning=%s\n' "$VIBE_AUTO_COMPACT_THRESHOLD" "$VIBE_COMPACTION_REASONING_LIMIT_TOKENS" >> "$LOG.env"
cat >> "$LOG.prompt"
say() { printf '{"type":"message","role":"assistant","content":[{"type":"text","text":"%s"}]}\n' "$1"; }
case "$*" in
  *--resume*)
    case "$FAKE" in
      silent|quota) echo 'Stopped: deadline' >&2; exit 3 ;;
      marker) say '[NO_ACTION] nothing new so far'; exit 0 ;;
      *) say 'FINAL REPORT'; exit 0 ;;
    esac ;;
esac
case "$FAKE" in
  old)
    case "$*" in *--session-id*) echo "error: unexpected argument '--session-id' found" >&2; exit 2 ;; esac
    say 'old answer'; exit 0 ;;
  fine) say 'done in time'; exit 0 ;;
  broken) echo 'no such model' >&2; exit 1 ;;
  hangs) say 'Found one problem.'; sleep 30; exit 0 ;;
esac
while [ "$#" -gt 0 ]; do [ "$1" = --output-dir ] && out="$2"; shift; done
mkdir -p "$out/session/journal"
echo '{"type":"action_intent","payload":{"kind":"completion","request":{"purpose":"agent"}}}' > "$out/session/journal/0000000000000001.jsonl"
echo '{"type":"action_intent","payload":{"kind":"completion","request":{"purpose":"compaction"}}}' > "$out/session/journal/0000000000000002.jsonl"
[ "$FAKE" = quota ] && echo '{"type":"action_intent","payload":{"kind":"tool","request":{"call":{"name":"mcp__shop__check_quota"}}}}' > "$out/session/journal/0000000000000003.jsonl"
say 'Checking source 1.'
echo '{"type":"effect","title":"file_system.bash","state":{"status":"completed"}}'
say 'Found two problems, checking the third.'
echo '{"type":"effect","title":"vibe.web_fetch","state":{"status":"completed"}}'
echo 'Stopped: deadline' >&2
exit 3
"#;

    fn run(fake: &str, total: Duration) -> (Attempt, Vec<String>, String) {
        let tmp = tempfile::tempdir().unwrap();
        let script = tmp.path().join("vibe");
        std::fs::write(&script, SCRIPT).unwrap();
        let log = tmp.path().join("log");
        let command = |args: &[String]| {
            let mut command = Command::new("/bin/sh");
            command.arg(&script).args(args).env("LOG", &log).env("FAKE", fake).env_remove("VIBE_AUTO_COMPACT_THRESHOLD");
            command.stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped());
            Ok(command)
        };
        let args: Vec<String> = ["-p", "--output", "streaming", "--approval-policy", "auto-approve", "--model", "spark", "--thinking", "max"].map(String::from).into();
        let out = attempt(&command, &args, "the task".into(), None, total, total / 4, &|_| {}, &str::to_string).unwrap();
        let read = |path: &Path| std::fs::read_to_string(path).unwrap_or_default();
        (out, read(&log).lines().map(String::from).collect(), read(&log.with_extension("env")))
    }

    fn after<'a>(call: &'a str, flag: &str) -> &'a str {
        let mut words = call.split(' ');
        words.find(|word| *word == flag).unwrap_or_else(|| panic!("{flag} in {call}"));
        words.next().unwrap()
    }

    #[test]
    fn a_run_cut_short_is_asked_for_its_answer_in_the_same_session() {
        let (out, calls, env) = run("cut", Duration::from_secs(1800));
        assert_eq!((out.text.as_str(), out.error.as_deref()), ("FINAL REPORT", None));
        assert!(out.note.as_deref().unwrap().starts_with("Czas się kończył"), "{:?}", out.note);
        assert_eq!(calls.len(), 2, "{calls:?}");
        // Vibe stops the work a quarter before Desk would.
        assert_eq!(after(&calls[0], "--time-limit"), "1350");
        assert_eq!(after(&calls[1], "--resume"), after(&calls[0], "--session-id"));
        // Nothing more is done: tools are asked about and nobody answers. Vibe refuses a model on a resumed session.
        assert_eq!(after(&calls[1], "--approval-policy"), "ask");
        assert!(!calls[1].contains("--model") && !calls[1].contains("--thinking"), "{}", calls[1]);
        // A summary of the conversation thinks less, and the answer is not preceded by one.
        assert_eq!(env.lines().collect::<Vec<_>>(), ["threshold= reasoning=4000", "threshold=1000000000 reasoning=4000"]);
    }

    #[test]
    fn without_an_answer_the_error_says_where_the_bot_stopped_and_keeps_what_it_had() {
        let (out, calls, _) = run("silent", Duration::from_secs(1800));
        assert_eq!(calls.len(), 2);
        assert_eq!(out.error.as_deref(), Some("Przekroczono czas uruchomienia (30 min)."));
        assert!(out.detail.contains("model streszczał długą rozmowę"), "{}", out.detail);
        assert!(out.partial.contains("polecenia w terminalu, otwieranie stron"), "{}", out.partial);
        assert!(out.partial.contains("Found two problems, checking the third."), "{}", out.partial);
        assert!(out.note.is_none());
    }

    #[test]
    fn a_vibe_that_never_ends_is_killed_and_its_words_are_kept() {
        let (out, calls, _) = run("hangs", Duration::from_secs(5));
        assert_eq!(calls.len(), 1);
        assert!(out.error.unwrap().starts_with("Przekroczono czas uruchomienia"));
        assert!(out.partial.contains("Found one problem."), "{}", out.partial);
    }

    #[test]
    fn what_the_bot_was_doing_is_the_last_call_in_the_journal() {
        let tmp = tempfile::tempdir().unwrap();
        assert_eq!(stopped_at(tmp.path()), None);
        std::fs::create_dir(tmp.path().join("journal")).unwrap();
        let write = |name: &str, lines: &str| std::fs::write(tmp.path().join("journal").join(name), lines).unwrap();
        write("0000000000000001.jsonl", r#"{"type":"action_intent","payload":{"kind":"completion","request":{"purpose":"agent"}}}"#);
        assert_eq!(stopped_at(tmp.path()), Some(Stopped::Model));
        write("0000000000000002.jsonl", concat!(
            r#"{"type":"action_intent","payload":{"kind":"tool","request":{"call":{"name":"file_system.bash"}}}}"#, "\n",
            r#"{"type":"action_intent","payload":{"kind":"hook","request":{}}}"#, "\n",
            r#"{"type":"projection_delta","payload":{"said":"action_intent"}}"#, "\n",
        ));
        assert_eq!(stopped_at(tmp.path()), Some(Stopped::Tool("file_system.bash".into())));
        assert!(where_sentence(stopped_at(tmp.path())).contains("polecenia w terminalu"));
    }

    #[test]
    fn the_name_of_a_tool_does_not_pass_for_a_limit_of_the_account() {
        // A limit of the account moves the work to another one and runs it again.
        let (out, _, _) = run("quota", Duration::from_secs(1800));
        let error = out.error.unwrap();
        assert!(!crate::router::is_limit_error(&error), "{error}");
        assert!(out.detail.contains("check_quota"), "{}", out.detail);
        // Nor does a name break the line that says where the bot stopped.
        let said = where_sentence(Some(Stopped::Tool(format!("odd\nname{}", "x".repeat(200)))));
        assert!(!said.contains('\n') && said.chars().count() < 140, "{said}");
    }

    #[test]
    fn a_secret_at_the_cut_of_the_last_words_is_not_shown() {
        // The card keeps the last 2000 characters: here the cut falls in the middle of a key.
        let mut meter = Meter::default();
        meter.text = format!("Start. ghp_{} {}", "Z".repeat(36), "b ".repeat(990));
        let out = attempt_of(Ended::TimedOut, meter, 0, Duration::from_secs(1800), &super::super::redact);
        assert!(!out.partial.contains("ZZZZ"), "{}", out.partial);
    }

    #[test]
    fn a_partial_look_is_never_silent() {
        let (out, _, _) = run("marker", Duration::from_secs(1800));
        assert_eq!(out.text, "nothing new so far");
    }

    #[test]
    fn a_run_in_time_and_another_error_stay_as_before() {
        let (out, calls, _) = run("fine", Duration::from_secs(1800));
        assert_eq!((out.text.as_str(), out.error.as_deref(), out.note, calls.len()), ("done in time", None, None, 1));
        let (out, calls, _) = run("broken", Duration::from_secs(1800));
        assert_eq!((out.error.as_deref().map(str::trim), calls.len()), (Some("no such model"), 1));
    }

    #[test]
    fn a_vibe_without_these_flags_runs_as_before() {
        let (out, calls, _) = run("old", Duration::from_secs(1800));
        assert_eq!((out.text.as_str(), out.error.as_deref()), ("old answer", None));
        assert!(!calls[1].contains("--session-id") && !calls[1].contains("--time-limit"), "{calls:?}");
    }
}
