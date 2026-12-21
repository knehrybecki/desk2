//! One-shot native proof for the main window's human controls.
//! The renderer's `isTrusted` check is additional, never the source of proof.
use serde::Deserialize;
use std::{
    sync::Mutex,
    time::{Duration, Instant},
};

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum LocalIntent {
    Answer(String),
    Resume,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum GestureKind {
    Pointer,
    Keyboard,
}

/// Desk marks all legacy Live events explicitly, even on systems that do not
/// preserve the posting process ID when converting a CGEvent to an NSEvent.
pub const LIVE_EVENT_TAG: i64 = 0x4445_534b_4c49_5645;

pub fn physical_input(source_pid: i64, from_hid: bool, tag: i64) -> bool {
    source_pid == 0 && from_hid && tag != LIVE_EVENT_TAG
}

const MAX_AGE: Duration = Duration::from_secs(1);
const MAX_HOLD: Duration = Duration::from_secs(3);

type Evidence = (LocalIntent, GestureKind, Instant);

#[derive(Default)]
struct Proof {
    pressed: Option<Evidence>,
    ready: Option<Evidence>,
}

#[derive(Default)]
pub struct LocalGesture(Mutex<Proof>);

impl LocalGesture {
    pub fn record(&self, intent: LocalIntent, kind: GestureKind, at: Instant) {
        *self.0.lock().unwrap() = Proof {
            pressed: None,
            ready: Some((intent, kind, at)),
        };
    }

    pub fn begin(&self, intent: LocalIntent, kind: GestureKind, at: Instant) {
        *self.0.lock().unwrap() = Proof {
            pressed: Some((intent, kind, at)),
            ready: None,
        };
    }

    pub fn complete(&self, intent: LocalIntent, kind: GestureKind, at: Instant) {
        let mut proof = self.0.lock().unwrap();
        proof.ready = proof
            .pressed
            .take()
            .filter(|(i, k, since)| {
                *i == intent && *k == kind && at.saturating_duration_since(*since) <= MAX_HOLD
            })
            .map(|_| (intent, kind, at));
    }

    pub fn clear(&self) {
        *self.0.lock().unwrap() = Proof::default();
    }

    pub fn take(&self, intent: &LocalIntent, kind: GestureKind, now: Instant) -> bool {
        let mut proof = self.0.lock().unwrap();
        proof.pressed = None;
        proof.ready.take().is_some_and(|(i, k, at)| {
            &i == intent && k == kind && now.saturating_duration_since(at) <= MAX_AGE
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_current_native_intent_can_be_consumed_once() {
        let proof = LocalGesture::default();
        let now = Instant::now();
        let answer = LocalIntent::Answer("first".into());
        let next = LocalIntent::Answer("next".into());
        let pointer = GestureKind::Pointer;
        assert!(!proof.take(&answer, pointer, now));
        proof.record(answer.clone(), pointer, now);
        assert!(!proof.take(&next, pointer, now));
        assert!(!proof.take(&answer, pointer, now));
        proof.record(answer.clone(), pointer, now);
        assert!(!proof.take(&answer, GestureKind::Keyboard, now));
        proof.record(answer.clone(), pointer, now);
        assert!(!proof.take(&answer, pointer, now + MAX_AGE + Duration::from_millis(1)));
        proof.record(answer.clone(), pointer, now);
        assert!(!proof.take(&LocalIntent::Resume, pointer, now));
        proof.record(answer.clone(), pointer, now);
        assert!(proof.take(&answer, pointer, now));
        assert!(!proof.take(&answer, pointer, now));
        proof.record(LocalIntent::Resume, pointer, now);
        proof.clear();
        assert!(!proof.take(&LocalIntent::Resume, pointer, now));
    }

    #[test]
    fn only_system_hid_is_eligible_even_if_a_live_event_loses_its_sender_pid() {
        assert!(physical_input(0, true, 0));
        assert!(!physical_input(0, true, LIVE_EVENT_TAG));
        assert!(!physical_input(21, true, 0));
        assert!(!physical_input(0, false, 0));
    }

    #[test]
    fn a_pointer_release_alone_or_after_the_prompt_changed_does_not_authorize() {
        let proof = LocalGesture::default();
        let now = Instant::now();
        let first = LocalIntent::Answer("first".into());
        let next = LocalIntent::Answer("next".into());
        let pointer = GestureKind::Pointer;
        proof.complete(first.clone(), pointer, now);
        assert!(!proof.take(&first, pointer, now));
        proof.begin(first.clone(), pointer, now);
        proof.complete(next.clone(), pointer, now);
        assert!(!proof.take(&next, pointer, now));
        proof.begin(first.clone(), pointer, now);
        proof.complete(first.clone(), pointer, now);
        assert!(proof.take(&first, pointer, now));
    }
}
