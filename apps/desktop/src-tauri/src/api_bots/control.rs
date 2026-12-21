//! One-shot dispatch and cooperative cancellation for a paid provider request.
use std::future::Future;
use tokio::sync::watch;

pub(crate) const CANCELLED: &str = "Wstrzymano żądanie API. Nie zostanie ponowione automatycznie.";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Phase {
    New,
    Preparing,
    Dispatched,
}

#[derive(Clone, Copy, Debug)]
struct Progress {
    phase: Phase,
    cancelled: bool,
}

#[derive(Clone, Debug)]
pub(crate) struct RequestControl(watch::Sender<Progress>);

impl Default for RequestControl {
    fn default() -> Self {
        Self(
            watch::channel(Progress {
                phase: Phase::New,
                cancelled: false,
            })
            .0,
        )
    }
}

impl RequestControl {
    pub(crate) fn cancel(&self) {
        self.0.send_if_modified(|s| {
            let changed = !s.cancelled;
            s.cancelled = true;
            changed
        });
    }

    pub(crate) fn is_cancelled(&self) -> bool {
        self.0.borrow().cancelled
    }

    pub(crate) fn check(&self) -> Result<(), String> {
        if self.is_cancelled() {
            Err(CANCELLED.into())
        } else {
            Ok(())
        }
    }

    pub(crate) fn prepare(&self) -> Result<(), String> {
        self.advance(Phase::New, Phase::Preparing)
    }

    pub(super) fn dispatched(&self) -> bool {
        self.0.borrow().phase == Phase::Dispatched
    }

    fn advance(&self, from: Phase, to: Phase) -> Result<(), String> {
        if self.0.send_if_modified(|s| {
            if s.cancelled || s.phase != from {
                return false;
            }
            s.phase = to;
            true
        }) {
            return Ok(());
        }
        self.check()?;
        Err("Ta próba API została już użyta. Nie wysłano jej ponownie.".into())
    }

    async fn wait_cancelled(&self) {
        let mut rx = self.0.subscribe();
        // wait_for checks the current state as well as future updates. There
        // is no lost wakeup if pause happened before the HTTP task started.
        drop(rx.wait_for(|s| s.cancelled).await);
    }

    pub(crate) async fn send_once<T>(
        &self,
        send: impl Future<Output = Result<T, String>>,
    ) -> Result<T, String> {
        tokio::select! {
            biased;
            _ = self.wait_cancelled() => Err(CANCELLED.into()),
            result = async {
                // Claim once under the same state lock as cancel, immediately
                // before polling the transport. Drop it on pause, not just its UI output.
                self.advance(Phase::Preparing, Phase::Dispatched)?;
                send.await
            } => result,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    #[tokio::test]
    async fn pause_before_dispatch_never_polls_the_transport() {
        let control = RequestControl::default();
        control.prepare().unwrap();
        control.cancel();
        let polled = Cell::new(false);
        let result = control
            .send_once(async {
                polled.set(true);
                Ok(())
            })
            .await;
        assert_eq!(result, Err(CANCELLED.into()));
        assert!(!polled.get());
        assert!(!control.dispatched());
    }

    #[tokio::test]
    async fn pause_drops_in_flight_transport_without_delivery_or_replay() {
        struct DropGuard<'a>(&'a Cell<bool>);
        impl Drop for DropGuard<'_> {
            fn drop(&mut self) {
                self.0.set(true);
            }
        }
        let control = RequestControl::default();
        control.prepare().unwrap();
        let (entered, started) = tokio::sync::oneshot::channel();
        let dropped = Cell::new(false);
        let fake_send = async {
            let _guard = DropGuard(&dropped);
            entered.send(()).unwrap();
            std::future::pending::<Result<(), String>>().await
        };
        let pause = async {
            started.await.unwrap();
            control.cancel();
        };
        let (result, ()) = tokio::time::timeout(std::time::Duration::from_secs(2), async {
            tokio::join!(control.send_once(fake_send), pause)
        })
        .await
        .expect("pause must abort the still-pending transport");
        assert_eq!(result, Err(CANCELLED.into()));
        assert!(dropped.get());
        assert!(control.dispatched());
        assert!(control.prepare().is_err());
    }

    #[tokio::test]
    async fn failed_attempt_is_not_replayed_even_without_pause() {
        let control = RequestControl::default();
        control.prepare().unwrap();
        let failed = control
            .send_once(async { Err::<(), _>("HTTP 429".into()) })
            .await;
        assert_eq!(failed, Err("HTTP 429".into()));
        let mut sends = 1;
        let result = control
            .send_once(async {
                sends += 1;
                Ok(())
            })
            .await;
        assert!(result.is_err());
        assert_eq!(sends, 1);
    }
}
