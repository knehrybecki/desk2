//! Runs a program that must not keep Desk waiting for ever: a stuck git or tmux
//! would stop every workflow for the whole night.
use std::io::{ErrorKind, Read};
use std::process::{Command, Output, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};

pub(crate) fn output(command: &mut Command, limit: Duration) -> Result<Output, String> {
    run(command, limit).map_err(|e| {
        if e.kind() != ErrorKind::TimedOut {
            return e.to_string();
        }
        let s = limit.as_secs();
        tr!(format!("program nie odpowiada od {s} s"), format!("the program has not answered for {s} s"))
    })
}

/// The same for a caller that tells a missing program from one that hangs (`TimedOut`).
pub(crate) fn run(command: &mut Command, limit: Duration) -> std::io::Result<Output> {
    let until = Instant::now() + limit;
    let mut child = command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn()?;
    let (out, err) = (collect(child.stdout.take()), collect(child.stderr.take()));
    let ended = || -> Option<Output> {
        let left = || until.saturating_duration_since(Instant::now());
        let (stdout, stderr) = (out.recv_timeout(left()).ok()?, err.recv_timeout(left()).ok()?);
        loop {
            // It closed its output, so this is a matter of a moment.
            match child.try_wait() {
                Ok(Some(status)) => return Some(Output { status, stdout, stderr }),
                Ok(None) if !left().is_zero() => std::thread::sleep(Duration::from_millis(1)),
                _ => return None,
            }
        }
    }();
    ended.ok_or_else(|| {
        let _ = child.kill();
        let _ = child.wait();
        ErrorKind::TimedOut.into()
    })
}

/// Reads to the end on a thread of its own, so a full pipe stops nobody.
fn collect(from: Option<impl Read + Send + 'static>) -> mpsc::Receiver<Vec<u8>> {
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut all = Vec::new();
        if let Some(mut from) = from {
            let _ = from.read_to_end(&mut all);
        }
        let _ = tx.send(all);
    });
    rx
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::time::Instant;

    fn sh(script: &str) -> Command {
        let mut c = crate::background::command("/bin/sh");
        c.args(["-c", script]);
        c
    }

    #[test]
    fn a_program_that_hangs_is_ended() {
        let start = Instant::now();
        let e = output(&mut sh("exec sleep 5"), Duration::from_millis(200)).unwrap_err();
        assert!(start.elapsed() < Duration::from_secs(3), "{:?}", start.elapsed());
        assert!(e.contains("nie odpowiada"), "{e}");
        // Also one that has already closed its output.
        let start = Instant::now();
        assert!(output(&mut sh("exec sleep 5 >&- 2>&-"), Duration::from_millis(200)).is_err());
        assert!(start.elapsed() < Duration::from_secs(3));
    }

    #[test]
    fn everything_it_wrote_comes_back() {
        let out = output(&mut sh("head -c 3000000 /dev/zero; echo błąd >&2; exit 3"), Duration::from_secs(20)).unwrap();
        assert_eq!((out.stdout.len(), out.status.code()), (3_000_000, Some(3)));
        assert_eq!(String::from_utf8_lossy(&out.stderr).trim(), "błąd");
    }
}
