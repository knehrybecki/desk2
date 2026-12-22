//! Work for another thread, with an answer. When nobody waits for it any more,
//! it is never begun: a bar that opens after Desk has said that it could not, or
//! a drawing over a screen that has changed, is worse than nothing.
use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    time::Duration,
};

/// What `post` gets: it has to run on the other thread.
pub(super) type Work = Box<dyn FnOnce() + Send>;

/// None when the other thread has not begun within `limit`. What it has begun is
/// waited for to the end.
pub(super) fn hand_over<T: Send + 'static>(
    post: impl FnOnce(Work) -> Result<(), String>,
    work: impl FnOnce() -> T + Send + 'static,
    limit: Duration,
) -> Result<Option<T>, String> {
    let (tx, rx) = mpsc::channel();
    // Only one of the two gets it: the other thread, to begin, or this one, to give up.
    let turn = Arc::new(AtomicBool::new(true));
    let theirs = turn.clone();
    post(Box::new(move || {
        if theirs.swap(false, Ordering::SeqCst) {
            let _ = tx.send(work());
        }
    }))?;
    Ok(match rx.recv_timeout(limit) {
        Ok(answer) => Some(answer),
        Err(_) if turn.swap(false, Ordering::SeqCst) => None,
        Err(_) => rx.recv().ok(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::thread::{sleep, spawn};

    const LIMIT: Duration = Duration::from_millis(60);

    /// A thread that comes to its work only after `busy`.
    fn after(busy: Duration) -> impl FnOnce(Work) -> Result<(), String> {
        move |work| {
            spawn(move || {
                sleep(busy);
                work();
            });
            Ok(())
        }
    }

    #[test]
    fn gives_the_answer_of_the_other_thread() {
        assert_eq!(hand_over(after(Duration::ZERO), || 7, LIMIT), Ok(Some(7)));
        assert_eq!(hand_over(|_| Err("closed".into()), || 7, LIMIT), Err("closed".into()));
    }

    #[test]
    fn what_was_given_up_is_never_done() {
        let done = Arc::new(AtomicBool::new(false));
        let mark = done.clone();
        let answer = hand_over(after(LIMIT * 3), move || mark.store(true, Ordering::SeqCst), LIMIT);
        assert_eq!(answer, Ok(None));
        sleep(LIMIT * 5);
        assert!(!done.load(Ordering::SeqCst));
    }

    #[test]
    fn what_has_begun_is_waited_for() {
        let slow = || {
            sleep(LIMIT * 3);
            7
        };
        assert_eq!(hand_over(after(Duration::ZERO), slow, LIMIT), Ok(Some(7)));
    }
}
