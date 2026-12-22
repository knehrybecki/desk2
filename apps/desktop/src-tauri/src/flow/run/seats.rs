//! Whose turn it is to work: every session has a queue of accounts (`relay`). Near
//! the limit of one the case goes to the next, together with a description of what is
//! done and what is left. With nobody left the case sleeps until a limit comes back.
use super::*;
use crate::flow::def::LAST_PERCENT;
use chrono::{Local, TimeZone};

/// After a limit error that does not say when the limit comes back.
const TRY_AGAIN_MS: i64 = 30 * 60_000;
/// An account whose sessions do not open is left alone for this long.
const BROKEN_MS: i64 = 60 * 60_000;
/// How long a session may write the description for the next one.
const HANDOFF_MS: i64 = 5 * 60_000;
/// A session going on by itself is not stopped again sooner: a second Escape means something else.
const WOKE_MS: i64 = 30_000;

/// How much of an account's limit is used, in the window that is the fullest.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Limit {
    pub used: f64,
    pub resets_ms: i64,
}

/// What a run knows about an account it works on.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AccountRun {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub limit: Option<Limit>,
    /// It refused to work because of its limit, until then.
    pub out_until_ms: i64,
    /// Its sessions do not open or do not get ready.
    pub broken_until_ms: i64,
    /// Why it is broken, for the owner.
    pub why: String,
}

/// The session of an account that does not have the work right now.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Parked {
    pub slug: String,
    pub turn: TurnState,
}

/// A session no role has any more. Its agent may still go on by itself.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub(super) struct Left {
    turn: TurnState,
    woke_ms: i64,
}

/// The way from "the limit is close" to a description for the next session.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub(super) enum Handing {
    /// Its turn is being stopped, since then.
    Stopping(i64),
    /// It writes the description itself, since then.
    Writing(i64),
    /// Desk puts one together.
    Collecting,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Room {
    Free,
    /// Over the threshold, but it still works.
    Near,
    Out(i64),
}

/// "codex/firma2" as the owner reads it.
fn label(key: &str) -> String {
    key.replace('/', " ").trim().to_string()
}

fn when(ms: i64, now: i64) -> String {
    let at = |ms| Local.timestamp_millis_opt(ms).single();
    let Some(t) = at(ms) else { return String::new() };
    let hour = t.format("%-H:%M");
    if at(now).is_some_and(|n| n.date_naive() == t.date_naive()) {
        return tr!(format!(" o {hour}"), format!(" at {hour}"));
    }
    tr!(format!(" {} o {hour}", t.format("%-d.%m")), format!(" on {} at {hour}", t.format("%-d %b")))
}

impl Run {
    fn room(&self, key: &str, now: i64) -> Room {
        let Some(a) = self.accounts.get(key) else { return Room::Free };
        // A reading says nothing about the time after the reset it speaks of.
        let limit = a.limit.filter(|l| l.resets_ms > now);
        let full = limit.filter(|l| l.used >= f64::from(LAST_PERCENT)).map_or(0, |l| l.resets_ms);
        let until = full.max(a.out_until_ms).max(a.broken_until_ms);
        if until > now {
            Room::Out(until)
        } else if limit.is_some_and(|l| l.used >= f64::from(self.def.limit_at)) {
            Room::Near
        } else {
            Room::Free
        }
    }

    /// Why the account does not take the work, as a sentence without its beginning.
    fn why_not(&self, key: &str, now: i64) -> String {
        let (a, name) = (self.accounts.get(key).cloned().unwrap_or_default(), label(key));
        if a.broken_until_ms > now {
            return if a.why.ends_with(['.', '!', '?']) { a.why } else { format!("{}.", a.why) };
        }
        match a.limit.filter(|l| l.resets_ms > now && a.out_until_ms <= now) {
            Some(l) => {
                let used = l.used.floor();
                tr!(format!("konto {name} ma zużyte {used}% limitu."), format!("the account {name} has used {used}% of its limit."))
            }
            None => tr!(format!("limit konta {name} się skończył."), format!("the account {name} has reached its limit.")),
        }
    }

    /// The account that works now if it can, else the next one in the queue that can.
    /// `Err`: when the first of them has its limit back.
    fn next_seat(&self, id: &str, now: i64) -> Result<usize, i64> {
        let (Some(role), Some(r)) = (self.def.role(id), self.roles.get(id)) else { return Ok(0) };
        let seats = role.seats();
        let rooms: Vec<(usize, Room)> =
            (0..seats.len()).map(|n| (r.seat + n) % seats.len()).map(|n| (n, self.room(&seats[n].key(), now))).collect();
        let first = |want: Room| rooms.iter().find(|(_, room)| *room == want).map(|(n, _)| *n);
        first(Room::Free).or_else(|| first(Room::Near)).ok_or_else(|| {
            let back = rooms.iter().filter_map(|(_, room)| if let Room::Out(until) = room { Some(*until) } else { None });
            back.min().unwrap_or(now)
        })
    }

    /// Somebody with more room could take the case over right now.
    pub(super) fn relief(&self, id: &str, now: i64) -> bool {
        let r = self.roles.get(id).filter(|r| !r.renew && self.def.role(id).is_some());
        r.is_some_and(|r| self.next_seat(id, now).is_ok_and(|n| n != r.seat))
    }

    /// The account is so close to its limit that nobody waits for the end of the turn.
    pub(super) fn nearly_out(&self, id: &str, now: i64) -> bool {
        let out = self.roles.get(id).is_some_and(|r| matches!(self.room(&r.account, now), Room::Out(_)));
        out && self.relief(id, now)
    }

    /// The seat for the next case. `None`: everybody has run out, the case sleeps.
    pub(super) fn seat_for(&mut self, id: &str, now: i64) -> Option<usize> {
        let found = self.next_seat(id, now);
        let wake = found.err();
        let slept = self.roles.get_mut(id).and_then(|r| std::mem::replace(&mut r.wake_ms, wake));
        if let (Some(until), None) = (wake, slept) {
            let (who, why) = (self.role_name(id), self.why_not(&self.seat_key(id), now));
            let when = when(until, now);
            self.note(now, tr!(format!("„{who}”: {why} Praca ruszy sama{when}."), format!("\"{who}\": {why} The work goes on by itself{when}.")));
        }
        found.ok()
    }

    /// The account of the seat the role has in the definition as it is now.
    fn seat_key(&self, id: &str) -> String {
        self.to_open(id).map(|role| role.seats()[0].key()).unwrap_or_default()
    }

    /// Moves the role to `seat`; the session of the old one stays open for its next turn.
    pub(super) fn sit(&mut self, id: &str, seat: usize, now: i64) {
        let from = self.seat_key(id);
        let Some(r) = self.roles.get_mut(id) else { return };
        let moves = r.seat != seat;
        if moves {
            if let Some(slug) = r.slug.take() {
                r.parked.insert(r.seat, Parked { slug, turn: r.turn });
            }
            let back = r.parked.remove(&seat);
            r.turn = back.as_ref().map_or(TurnState::Gone, |p| p.turn);
            r.slug = back.map(|p| p.slug);
            (r.seat, r.watch) = (seat, Watch { alive_ms: now, ..Watch::default() });
        }
        let key = self.seat_key(id);
        if moves {
            let (who, why, next) = (self.role_name(id), self.why_not(&from, now), label(&key));
            self.note(now, tr!(format!("„{who}”: {why} Pracę przejmuje {next}."), format!("\"{who}\": {why} {next} takes the work over.")));
        }
        if let Some(r) = self.roles.get_mut(id) {
            r.account = key;
        }
    }

    // ── Handing over ────────────────────────────────────────────────────────

    /// The session finishes nothing more on this account: it is stopped and then asked for a description.
    pub(super) fn stop_for_relief(&mut self, id: &str, now: i64, fx: &mut Vec<Effect>) {
        let Some(r) = self.roles.get_mut(id) else { return };
        (r.phase, r.handing) = (Phase::Handing, Some(Handing::Stopping(now)));
        fx.extend(r.slug.clone().map(|slug| Effect::Interrupt { slug }));
    }

    pub(super) fn ask_handoff(&mut self, id: &str, now: i64, fx: &mut Vec<Effect>) {
        let Some(role) = self.to_open(id) else { return };
        let text = prompt::handoff(self, &role);
        if let Some(r) = self.roles.get_mut(id) {
            r.handing = Some(Handing::Writing(now));
        }
        self.paste(id, text, now, fx);
    }

    /// One look at a session that is on its way out.
    pub(super) fn hand_over(&mut self, id: &str, now: i64, fx: &mut Vec<Effect>) {
        let (paused, closing) = (self.state == RunState::Paused, self.closing.is_some());
        let Some(r) = self.roles.get_mut(id) else { return };
        let Some(handing) = r.handing else { return };
        let since = match handing {
            Handing::Stopping(since) | Handing::Writing(since) => since,
            Handing::Collecting => return,
        };
        let idle = r.turn == TurnState::Idle;
        let late = now - since >= HANDOFF_MS && !paused;
        if (idle || late) && (r.report.is_some() || r.handoff.is_some()) {
            if !idle {
                // The next session works on the same files.
                fx.extend(r.slug.clone().map(|slug| Effect::Interrupt { slug }));
            }
            return match (r.report.take(), r.handoff.take()) {
                (Some(report), _) => self.finish(id, report, now, fx),
                (None, text) => self.relieve(id, text.unwrap_or_default(), now),
            };
        }
        if closing {
            if idle {
                self.take_back(id);
            }
        } else if paused {
            r.handing = Some(if matches!(handing, Handing::Writing(_)) { Handing::Writing(now) } else { Handing::Stopping(now) });
        } else if late {
            fx.extend(r.slug.clone().map(|slug| Effect::Interrupt { slug }));
            self.collect(id, now, fx);
        } else if !idle {
            (r.watch.busy, r.watch.idle_since) = (true, None);
        } else if matches!(handing, Handing::Stopping(_)) {
            self.ask_handoff(id, now, fx);
        } else {
            let since = *r.watch.idle_since.get_or_insert(now);
            if now - since >= if r.watch.busy { ENDED_MS } else { STARTED_MS } {
                self.collect(id, now, fx);
            }
        }
    }

    /// Desk itself describes the work so far.
    pub(super) fn collect(&mut self, id: &str, now: i64, fx: &mut Vec<Effect>) {
        let Some(r) = self.roles.get_mut(id) else { return };
        let dir = self.copies.get(&r.copy).and_then(|c| c.path.clone());
        let Some((slug, dir)) = r.slug.clone().zip(dir) else { return self.relieve(id, String::new(), now) };
        (r.phase, r.handing) = (Phase::Handing, Some(Handing::Collecting));
        fx.push(Effect::Brief { role: id.into(), slug, dir });
    }

    pub(super) fn briefed(&mut self, id: &str, text: String, now: i64) {
        if self.roles.get(id).is_some_and(|r| r.handing == Some(Handing::Collecting)) {
            self.relieve(id, text, now);
        }
    }

    pub(super) fn handed_off(&mut self, id: &str, text: &str) -> Result<(), String> {
        let text = clip(text, MAX_TEXT);
        let writes = |r: &&mut RoleRun| matches!(r.handing, Some(Handing::Stopping(_) | Handing::Writing(_)));
        let r = self.roles.get_mut(id).filter(writes).ok_or_else(|| {
            tr!("Nikt teraz nie przejmuje tej sprawy. Dokończ ją i oddaj wynik.", "Nobody is taking this case over now. Finish it and hand in the result.").to_string()
        })?;
        if text.is_empty() {
            return Err(tr!("Opis dla następcy jest pusty.", "The description for the next session is empty.").into());
        }
        (r.handoff, r.turn) = (Some(text), TurnState::Working);
        Ok(())
    }

    /// The case waits for the next account, with what is known about it.
    pub(super) fn relieve(&mut self, id: &str, text: String, now: i64) {
        let Some(job) = self.roles.get_mut(id).and_then(|r| r.leave(now)) else { return };
        if let Some(j) = self.job_mut(job) {
            (j.state, j.reopened, j.brief) = (JobState::Queued, 0, Some(clip(&text, MAX_TEXT)));
        }
    }

    // ── Accounts that cannot work ───────────────────────────────────────────

    /// The turn broke off on the limit of the account.
    pub(super) fn ran_out(&mut self, id: &str, now: i64, fx: &mut Vec<Effect>) {
        let Some(r) = self.roles.get_mut(id) else { return };
        let a = self.accounts.entry(r.account.clone()).or_default();
        let near = f64::from(self.def.limit_at.min(LAST_PERCENT));
        a.out_until_ms = a.limit.filter(|l| l.resets_ms > now && l.used >= near).map_or(now + TRY_AGAIN_MS, |l| l.resets_ms);
        // Claude waits for the reset by itself and would go on next to its successor.
        fx.extend(r.slug.clone().map(|slug| Effect::Interrupt { slug }));
        if let Some(report) = r.report.take() {
            return self.finish(id, report, now, fx);
        }
        let text = r.handoff.take();
        if self.closing.is_some() {
            self.take_back(id);
        } else if text.is_some() || self.def.role(id).is_none_or(|d| d.relay.is_empty()) {
            // Without anybody to take over, the same session goes on once the limit is back.
            self.relieve(id, text.unwrap_or_default(), now);
        } else {
            self.collect(id, now, fx);
        }
    }

    /// Its sessions do not open: the next account gets the case. False: there is nobody else.
    pub(super) fn skip_account(&mut self, id: &str, why: &str, now: i64) -> bool {
        let Some(role) = self.def.role(id) else { return false };
        let (keys, own): (Vec<String>, String) = (role.seats().iter().map(Seat::key).collect(), self.seat_key(id));
        let a = self.accounts.entry(own).or_default();
        (a.broken_until_ms, a.why) = (now + BROKEN_MS, why.into());
        if keys.iter().all(|k| self.accounts.get(k).is_some_and(|a| a.broken_until_ms > now)) {
            // The owner is asked, and after the answer everybody gets another chance.
            for k in &keys {
                if let Some(a) = self.accounts.get_mut(k) {
                    a.broken_until_ms = 0;
                }
            }
            return false;
        }
        if let Some(r) = self.roles.get_mut(id) {
            r.forget_session();
        }
        self.take_back(id);
        true
    }

    /// Nobody gets a case in these sessions any more, but they are still looked at.
    pub(super) fn let_go(&mut self, id: &str) {
        let slugs: Vec<String> = self.roles.get(id).into_iter().flat_map(RoleRun::sessions).cloned().collect();
        self.left.extend(slugs.into_iter().map(|slug| (slug, Left { turn: TurnState::Idle, woke_ms: 0 })));
    }

    pub(super) fn stop_left(&mut self, turns: &BTreeMap<String, Turn>, now: i64, fx: &mut Vec<Effect>) {
        for (slug, l) in &mut self.left {
            l.turn = turns.get(slug).map_or(l.turn, |t| t.state);
            if l.turn == TurnState::Woke && now - l.woke_ms >= WOKE_MS {
                l.woke_ms = now;
                fx.push(Effect::Interrupt { slug: slug.clone() });
            }
        }
        self.left.retain(|_, l| l.turn != TurnState::Gone);
    }

    /// A session that has no case, but works because its limit came back.
    pub(super) fn stop_woken(&mut self, id: &str, now: i64, fx: &mut Vec<Effect>) {
        let Some(r) = self.roles.get_mut(id).filter(|r| now - r.woke_ms >= WOKE_MS) else { return };
        let own = r.slug.iter().filter(|_| r.phase == Phase::Idle && r.turn == TurnState::Woke);
        let woken: Vec<String> = own.chain(r.parked.values().filter(|p| p.turn == TurnState::Woke).map(|p| &p.slug)).cloned().collect();
        if !woken.is_empty() {
            r.woke_ms = now;
            fx.extend(woken.into_iter().map(|slug| Effect::Interrupt { slug }));
        }
    }
}
