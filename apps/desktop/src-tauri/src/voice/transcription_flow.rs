//! Privacy epoch and drain accounting for the capture/STT boundary.
use std::sync::{
    Condvar, Mutex,
    atomic::{AtomicBool, AtomicU64, Ordering},
};
use std::time::{Duration, Instant};

#[derive(Default)]
pub(super) struct CaptureGate {
    epoch: AtomicU64,
    sealed: AtomicBool,
}

pub(super) struct AudioFrame<T> {
    pub epoch: u64,
    pub data: T,
}

impl CaptureGate {
    pub fn epoch(&self) -> u64 {
        self.epoch.load(Ordering::Acquire)
    }
    pub fn accepts(&self, epoch: u64) -> bool {
        epoch % 2 == 0 && self.epoch() == epoch
    }
    pub fn pause(&self) {
        self.set_paused(true);
    }
    pub fn resume(&self) {
        self.set_paused(false);
    }
    fn set_paused(&self, paused: bool) {
        let mut epoch = self.epoch();
        while (epoch % 2 == 1) != paused {
            match self.epoch.compare_exchange_weak(
                epoch,
                epoch.wrapping_add(1),
                Ordering::AcqRel,
                Ordering::Acquire,
            ) {
                Ok(_) => return,
                Err(current) => epoch = current,
            }
        }
    }
    /// Stop admitting device samples without discarding the accepted tail.
    pub fn seal(&self) {
        self.sealed.store(true, Ordering::Release);
    }
    pub fn is_sealed(&self) -> bool {
        self.sealed.load(Ordering::Acquire)
    }
    pub fn captures(&self, epoch: u64) -> bool {
        !self.is_sealed() && self.accepts(epoch)
    }
    pub fn frame<T>(&self, epoch: u64, data: T) -> Option<AudioFrame<T>> {
        self.captures(epoch).then_some(AudioFrame { epoch, data })
    }
}

/// The producer owns one pending slot until it has submitted its final VAD
/// tails and closed both capture devices. Zero jobs alone is not a stop barrier.
pub(super) struct CaptureDrain {
    count: Mutex<usize>,
    changed: Condvar,
}

impl CaptureDrain {
    pub fn new() -> Self {
        Self {
            count: Mutex::new(1),
            changed: Condvar::new(),
        }
    }
    pub fn submit(&self) {
        *self.count.lock().unwrap_or_else(|e| e.into_inner()) += 1;
    }
    pub fn complete(&self) {
        let mut n = self.count.lock().unwrap_or_else(|e| e.into_inner());
        *n = n.saturating_sub(1);
        self.changed.notify_all();
    }
    pub fn wait(&self, timeout: Duration) -> bool {
        let deadline = Instant::now() + timeout;
        let mut n = self.count.lock().unwrap_or_else(|e| e.into_inner());
        while *n > 0 {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return false;
            }
            let (next, _) = self
                .changed
                .wait_timeout(n, remaining)
                .unwrap_or_else(|e| e.into_inner());
            n = next;
        }
        true
    }
}

/// A stored preference is not permission to start listening on a later day.
#[derive(Default)]
pub(super) struct StartConsent(Option<Instant>);
impl StartConsent {
    pub fn grant(&mut self) {
        self.0 = Some(Instant::now());
    }
    pub fn clear(&mut self) {
        self.0 = None;
    }
    pub fn consume(&mut self) -> bool {
        self.0
            .take()
            .is_some_and(|at| at.elapsed() < Duration::from_secs(60))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn privacy_consent_is_required_for_every_start() {
        let mut consent = StartConsent::default();
        assert!(!consent.consume());
        consent.grant();
        assert!(consent.consume());
        assert!(!consent.consume());
        consent.grant();
        consent.clear();
        assert!(!consent.consume());
        consent.0 = Some(Instant::now() - Duration::from_secs(61));
        assert!(!consent.consume());
    }

    #[test]
    fn stop_waits_for_capture_tail_then_last_recognition_job() {
        let drain = CaptureDrain::new();
        assert!(
            !drain.wait(Duration::ZERO),
            "capture has not submitted its tail yet"
        );
        drain.submit();
        drain.complete(); // capture is closed; its final job is still pending
        assert!(!drain.wait(Duration::ZERO));
        drain.complete();
        assert!(drain.wait(Duration::ZERO));
    }

    #[test]
    fn stop_closes_capture_immediately_but_drains_accepted_audio() {
        let gate = CaptureGate::default();
        let epoch = gate.epoch();
        let tail = gate.frame(epoch, vec![0.4f32; 4]).unwrap();
        gate.seal();
        assert!(gate.accepts(tail.epoch), "accepted tail must be recognized");
        assert!(gate.frame(epoch, vec![1.0f32; 4]).is_none());
        gate.pause();
        gate.resume();
        assert!(gate.frame(gate.epoch(), vec![1.0f32; 4]).is_none());
    }

    #[test]
    fn pause_discards_queued_audio_even_after_resuming() {
        let gate = CaptureGate::default();
        let before = gate.epoch();
        let queued = gate.frame(before, vec![0.25f32; 4]).unwrap();
        gate.pause();
        assert!(gate.frame(gate.epoch(), vec![1.0f32; 4]).is_none());
        gate.resume();
        assert!(!gate.accepts(queued.epoch));
        assert!(gate.frame(before, queued.data).is_none());
        assert!(gate.frame(gate.epoch(), vec![0.5f32; 4]).is_some());
    }
}
