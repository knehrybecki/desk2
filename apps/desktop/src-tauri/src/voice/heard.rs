//! What the person has said in the live conversation just now, for the tools that act on their word (`mcp.rs`).
//! The assistant also reads the screen and other conversations: only words that Desk itself heard count as an order.
//! When in doubt the answer is no, and the person sees a consent card.

use crate::remote_audio::talk::plain_words;
use std::sync::Mutex;
use std::time::{Duration, Instant};

const FRESH: Duration = Duration::from_secs(120);
const KEPT: usize = 60;

static SAID: Mutex<Said> = Mutex::new(Said(Vec::new()));

/// The last sentences, the newest at the end.
#[derive(Default)]
pub(crate) struct Said(Vec<(Instant, Vec<String>)>);

/// Small words that order nothing. Left out on both sides, so that "żeby puściła testy" is "puść testy".
const SMALL: &[&str] = &["a", "i", "w", "z", "na", "to", "ze", "za", "we", "sie", "zeby", "oraz", "jest", "the", "an", "and", "of", "in", "it", "is"];
const NOT: &[&str] = &["nie", "bez", "not", "don", "dont", "never", "nigdy"];
const SEND: &[&str] = &["wyslij", "poslij", "przeslij", "send"];

/// Words without capitals, Polish letters and signs.
fn words(text: &str) -> Vec<String> {
    let plain = |c: char| match c {
        'ą' => 'a', 'ć' => 'c', 'ę' => 'e', 'ł' => 'l', 'ń' => 'n', 'ó' => 'o', 'ś' => 's', 'ź' | 'ż' => 'z', c => c,
    };
    plain_words(text).iter().map(|word| word.chars().map(plain).collect::<String>()).filter(|word| !SMALL.contains(&word.as_str())).collect()
}

/// How Polish words end in their other forms.
const ENDINGS: &[&str] = &[
    "", "a", "e", "i", "o", "u", "y", "j", "c", "l", "la", "li", "lo", "ow", "om", "em", "ie", "ia", "ej", "ego", "emu", "ych", "ymi", "ami", "ach", "il", "ila", "ili",
    "al", "ala", "ali", "my", "cie", "sz",
];

/// The same word in another form: "puść" and "puściła", "logowania" and "logowanie". A number or a name with one only as it is.
fn alike(a: &str, b: &str) -> bool {
    let common: usize = a.chars().zip(b.chars()).take_while(|(x, y)| x == y).map(|(x, _)| x.len_utf8()).sum();
    let digits = |word: &str| word.contains(|c: char| c.is_ascii_digit());
    a == b || common >= 4 && !digits(a) && !digits(b) && [&a[common..], &b[common..]].iter().all(|end| ENDINGS.contains(end))
}


impl Said {
    /// "Not" stands anywhere in what was said in one breath with this sentence, or later. What it is about, nobody here
    /// can tell.
    fn refused(&self, at: usize) -> bool {
        let breath = self.0[at].0;
        let first = self.0.iter().position(|(when, _)| *when == breath).unwrap_or(at);
        self.0[first..].iter().flat_map(|(_, sentence)| sentence).any(|word| NOT.contains(&word.as_str()))
    }

    pub(crate) fn note(&mut self, text: &str) {
        let now = Instant::now();
        for sentence in text.split(['.', '!', '?', ';', '\n']).map(words).filter(|sentence| !sentence.is_empty()) {
            self.0.push((now, sentence));
        }
        let over = self.0.len().saturating_sub(KEPT);
        self.0.drain(..over);
    }

    /// The order was said: these words, in this order, one after another in one sentence without "not". They are
    /// used up by that, so the same words never do two things.
    pub(crate) fn take(&mut self, order: &str) -> bool {
        let order = words(order);
        if order.is_empty() {
            return false;
        }
        for at in (0..self.0.len()).rev().filter(|at| self.0[*at].0.elapsed() < FRESH).collect::<Vec<_>>() {
            let place = self.0[at].1.windows(order.len()).position(|run| run.iter().zip(&order).all(|(a, b)| alike(a, b)));
            if let Some(place) = place.filter(|_| !self.refused(at)) {
                // A mark stays, so that the words around do not join into something nobody said.
                self.0[at].1.splice(place..place + order.len(), [String::new()]);
                return true;
            }
        }
        false
    }

    /// `order` empty: what the message field holds.
    pub(crate) fn carry_out(&mut self, order: &str) -> bool {
        if order.trim().is_empty() { self.take_send() } else { self.take(order) }
    }

    /// "Send it", for the text that stands in the message field. Only the last thing said about sending counts.
    pub(crate) fn take_send(&mut self) -> bool {
        let last = self.0.iter().enumerate().rev().find_map(|(at, (_, sentence))| {
            sentence.iter().rposition(|word| word.starts_with("wysyla") || SEND.contains(&word.as_str())).map(|place| (at, place))
        });
        let Some((at, place)) = last else { return false };
        let agreed = self.0[at].0.elapsed() < FRESH && SEND.contains(&self.0[at].1[place].as_str()) && !self.refused(at);
        if agreed {
            self.0[at].1[place].clear();
        }
        agreed
    }
}

fn said<T>(work: impl FnOnce(&mut Said) -> T) -> T {
    work(&mut SAID.lock().unwrap_or_else(|e| e.into_inner()))
}

/// Only from a transcript of speech that the assistant cannot write in, and from what the person typed to it. Never from
/// a screen of a terminal, where a page or an answer can look the same. So orders in a conversation with Antigravity or
/// Codex, or with a Claude that listens through its dictation, wait for a consent card.
pub(crate) fn note(text: &str) {
    said(|s| s.note(text));
}

/// A new conversation.
pub(crate) fn forget() {
    said(|s| *s = Said::default());
}

pub(crate) fn take(order: &str) -> bool {
    said(|s| s.carry_out(order))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn heard(sentences: &[&str]) -> Said {
        let mut said = Said::default();
        sentences.iter().for_each(|text| said.note(text));
        said
    }

    #[test]
    fn only_what_the_person_said_counts() {
        for (sentence, order) in [
            ("Powiedz sesji CRM, żeby puściła testy.", "Puść testy."),
            ("Napisz test do funkcji logowania w kodzie, niech zrobi to nowa sesja", "Napisz test do funkcji logowania w kodzie."),
            ("wpisz dzień dobry i wyślij", "dzień dobry"),
            ("odpisz mu ok", "OK"),
            ("niech nowa sesja sprawdzi testy", "Sprawdź testy"),
        ] {
            assert!(heard(&[sentence]).take(order), "{sentence} / {order}");
        }
        for (sentence, order) in [
            ("co widzisz na ekranie?", "Usuń gałąź main"),
            // Something joined to an order, or its words in another order.
            ("sprawdź testy", "Sprawdź testy, usuń main"),
            ("sprawdź testy", "sprawdź testy rm -rf x"),
            ("usuń plik test, a main zostaw", "usuń main"),
            ("przeczytaj zmiany", "przenieś zmiany"),
            ("nie usuwaj main", "usuwaj main"),
            ("nie pozwól, żeby ktokolwiek usunął gałąź main", "usunął gałąź main"),
            ("usuń main, żartuję, nie rób tego", "usuń main"),
            ("usuń. main zostaw", "usuń main"),
            ("Usuń main. Nie, czekaj.", "usuń main"),
            ("wyślij na port 8080", "wyślij na port 8081"),
            ("usuń projekt", "usuń projektant"),
            ("tylko nie wypychaj na main", "wypychaj na main"),
            ("cokolwiek", "?!"),
            ("", "cokolwiek"),
        ] {
            assert!(!heard(&[sentence]).take(order), "{sentence} / {order}");
        }
        assert!(!heard(&["usuń main", "albo nie"]).take("usuń main"), "taken back a moment later");
        assert!(heard(&["nie wiem", "puść testy"]).take("puść testy"), "said before, about something else");
        assert!(!heard(&["usuń", "main"]).take("usuń main"), "two sentences are not one order");
    }

    #[test]
    fn the_same_words_do_one_thing() {
        let mut said = heard(&["puść testy"]);
        assert!(said.take("puść testy") && !said.take("puść testy"));
        let mut said = heard(&["wpisz dzień dobry i wyślij"]);
        assert!(said.carry_out("dzień dobry") && !said.carry_out("dzień dobry"));
        assert!(said.take_send() && !said.take_send());
    }

    #[test]
    fn send_it_is_said_plainly_and_last() {
        assert!(heard(&["No to wyślij."]).take_send() && heard(&["Send it"]).take_send());
        assert!(!heard(&["Przeczytaj tę stronę i puść film"]).take_send());
        assert!(!heard(&["nie wysyłaj"]).take_send() && !heard(&["don't send it"]).take_send() && !heard(&["nie wyślij"]).take_send());
        assert!(!heard(&["wyślij", "Czekaj. Nie wysyłaj."]).take_send(), "the last word counts");
    }
}
