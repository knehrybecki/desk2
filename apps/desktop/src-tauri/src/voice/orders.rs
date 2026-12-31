//! Orders that the person says in the live conversation with the small model on this computer. It is too small to tell
//! "write abcd" from a remark or a question, so Desk reads the plain ones from the very words of the person, before it.

use crate::remote_audio::talk::plain_words;

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Order {
    Write(String),
    /// Empty: what the message field holds.
    Send(String),
    /// To the session of this name; none: the conversation in front of the person.
    Tell { session: Option<String>, text: String },
    Stop,
}

const FILLERS: &[&str] = &["no", "to", "a", "dobra", "dobrze", "ok", "okej", "prosze", "desk", "desku", "teraz", "w", "po", "prostu", "tu", "tutaj", "polu"];
/// After "napisz" these ask for something to be thought up, which is not writing down what was said.
const THOUGHT_UP: &[&str] = &["mi", "mu", "jej", "im", "kod", "funkcje", "skrypt", "wiersz", "list", "maila", "opis", "podsumowanie", "cos"];
const CODE: &[&str] = &["kodzie", "kodu", "funkcji", "pliku", "repo"];

fn plain(word: &str) -> String {
    let fold = |c: char| match c {
        'ą' => 'a', 'ć' => 'c', 'ę' => 'e', 'ł' => 'l', 'ń' => 'n', 'ó' => 'o', 'ś' => 's', 'ź' | 'ż' => 'z', c => c,
    };
    plain_words(word).concat().chars().map(fold).collect()
}

/// What stands around dictated words, but is not one of them.
fn trimmed(text: &str) -> String {
    let text = text.trim().trim_start_matches([',', ':', ';', '-', '–']).trim();
    let text = text.trim_matches(['„', '”', '"', '“']).trim();
    // The recogniser ends every sentence with a dot, also "write abcd".
    let short = text.split_whitespace().count() <= 3;
    text.strip_suffix('.').filter(|_| short).unwrap_or(text).trim_matches(['„', '”', '"', '“']).trim().to_string()
}

pub(crate) fn read(said: &str) -> Option<Order> {
    let raw: Vec<&str> = said.split_whitespace().collect();
    let words: Vec<String> = raw.iter().map(|word| plain(word)).collect();
    let verb = words.iter().position(|word| !word.is_empty() && !FILLERS.contains(&word.as_str()))?;
    let after = verb + 1;
    let only = |allowed: &[&str]| words[after..].iter().all(|word| word.is_empty() || allowed.contains(&word.as_str()));
    match words[verb].as_str() {
        "wyslij" | "poslij" if only(&["to", "teraz", "juz", "wiadomosc"]) => Some(Order::Send(String::new())),
        "zatrzymaj" | "przerwij" | "stop" if only(&["to", "go", "ja", "agenta", "prace", "teraz"]) => Some(Order::Stop),
        word @ ("wpisz" | "dopisz" | "napisz") => {
            let mut from = after;
            // "Write here the text abcd": only while something is left to write.
            while from + 1 < words.len() && ["tu", "tutaj", "teraz", "tekst", "slowo", "w", "polu", "pole", "wiadomosci"].contains(&words[from].as_str()) {
                from += 1;
            }
            let first = words.get(from)?;
            if word == "napisz" && (THOUGHT_UP.contains(&first.as_str()) || words[from..].iter().any(|w| CODE.contains(&w.as_str()))) {
                return None;
            }
            let mut to = words.len();
            let mut end = to;
            while end > from && ["to", "teraz"].contains(&words[end - 1].as_str()) {
                end -= 1;
            }
            let send = end > from + 1 && words[end - 1] == "wyslij";
            if send {
                to = end - 1;
                if words[to - 1] == "i" {
                    to -= 1;
                }
            }
            let text = trimmed(&raw[from..to].join(" "));
            let text = if send { text.trim_end_matches([',', '.']).trim().to_string() } else { text };
            match text.is_empty() {
                true => None,
                false if send => Some(Order::Send(text)),
                false => Some(Order::Write(text)),
            }
        }
        "powiedz" | "przekaz" | "kaz" => {
            let that = words[after..].iter().position(|word| ["zeby", "aby", "by"].contains(&word.as_str()))? + after;
            let whom = &words[after..that];
            let session = match whom.first()?.as_str() {
                "mu" | "jej" | "agentowi" | "claudowi" if whom.len() == 1 => None,
                "sesji" if whom.len() > 1 => Some(trimmed(&raw[after + 1..that].join(" ")).trim_end_matches(',').to_string()),
                _ => return None,
            };
            let text = raw[that + 1..].join(" ");
            // "Tell it to run the tests" keeps its form: "Proszę, żeby puścił testy."
            (!text.trim().is_empty()).then(|| Order::Tell { session, text: format!("Proszę, żeby {}", text.trim()) })
        }
        _ => None,
    }
}

/// The session that the person named: every word of the name stands in its title or slug, in any form. Two that fit: none,
/// because the order could go to the wrong one.
pub(crate) fn named<'a>(name: &str, sessions: impl Iterator<Item = (&'a str, &'a str)>) -> Option<&'a str> {
    let stem = |word: &str| word.chars().take(4).collect::<String>();
    let wanted: Vec<String> = name.split_whitespace().map(plain).filter(|word| !word.is_empty()).map(|word| stem(&word)).collect();
    let mut fits = sessions.filter(|(slug, title)| {
        let all: Vec<String> = format!("{title} {}", slug.replace('-', " ")).split_whitespace().map(|word| stem(&plain(word))).collect();
        !wanted.is_empty() && wanted.iter().all(|word| all.contains(word))
    });
    let first = fits.next()?.0;
    fits.next().is_none().then_some(first)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plain_orders_are_read_from_the_words_themselves() {
        let write = |text: &str| Some(Order::Write(text.into()));
        let send = |text: &str| Some(Order::Send(text.into()));
        for (said, order) in [
            ("Wpisz abcd.", write("abcd")),
            ("Napisz ABCD.", write("ABCD")),
            ("No w Desku teraz napisz ABCD.", write("ABCD")),
            ("Po prostu napisz test.", write("test")),
            ("wpisz tutaj tekst dzień dobry", write("dzień dobry")),
            ("Wpisz: „Cześć!”", write("Cześć!")),
            ("Wpisz dzień dobry i wyślij.", send("dzień dobry")),
            ("Wpisz dzień dobry, wyślij to", send("dzień dobry")),
            ("Wyślij.", send("")),
            ("No to wyślij to teraz", send("")),
            ("Zatrzymaj to.", Some(Order::Stop)),
            ("Stop.", Some(Order::Stop)),
            ("Powiedz mu, żeby puścił testy.", Some(Order::Tell { session: None, text: "Proszę, żeby puścił testy.".into() })),
            ("Powiedz sesji CRM, żeby puściła testy.", Some(Order::Tell { session: Some("CRM".into()), text: "Proszę, żeby puściła testy.".into() })),
        ] {
            assert_eq!(read(said), order, "{said}");
        }
    }

    #[test]
    fn everything_else_stays_with_the_model() {
        for said in [
            "", "Co widzisz na ekranie?", "Ten przycisk jest za mały.", "Nie wpisuj nic.", "nie wysyłaj", "Napisz mi wiersz o zimie.",
            "Napisz test do funkcji logowania w kodzie.", "Wyślij maila do Ani.", "Zatrzymaj muzykę.", "Powiedz, która godzina.", "Wpisz", "wpisz i wyślij",
        ] {
            assert!(!matches!(read(said), Some(Order::Stop | Order::Tell { .. } | Order::Write(_)) | Some(Order::Send(_))), "{said}: {:?}", read(said));
        }
    }

    #[test]
    fn a_session_is_found_only_when_one_fits() {
        let all = [("p-crm-1", "Poprawki CRM"), ("p-desk-2", "Desk na telefonie"), ("p-desk-3", "Desk na Windowsie")];
        let find = |name: &str| named(name, all.iter().copied());
        assert_eq!((find("CRM"), find("telefonu"), find("Desk"), find("sklep"), find("")), (Some("p-crm-1"), Some("p-desk-2"), None, None, None));
    }
}
