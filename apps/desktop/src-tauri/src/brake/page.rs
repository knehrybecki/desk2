//! Buttons on websites, by their names. This holds for every agent: the browser is Desk's own (`browser_tool`).
//!
//! What a button does is not to be seen from here, only what it says. A plain link is no button: it leads to a page.

use super::rules::parts;
use super::target::local;
use super::{Hit, Kind};

/// `names`: all names of the button, one in a line, as the page has them now. `host`: whose page it is.
pub fn check(names: &str, host: &str) -> Option<Hit> {
    // A page on this computer or its network is a thing under construction or an own service.
    if local(host) {
        return None;
    }
    names.lines().find_map(|name| {
        let (kind, what) = kind(&parts(name))?;
        Some(Hit { kind, what: what.into(), target: format!("\"{name}\", {host}"), named: Vec::new() })
    })
}

fn kind(words: &[String]) -> Option<(Kind, &'static str)> {
    let words: Vec<&str> = words.iter().map(String::as_str).collect();
    // A whole card that reacts to clicks has a text, not a name.
    if words.len() > 8 {
        return None;
    }
    let first = |list: &[&str]| words.first().is_some_and(|w| list.contains(w));
    let any = |list: &[&str]| words.iter().any(|w| list.contains(w));
    let says = |phrases: &[&str]| phrases.iter().any(|p| words.join(" ").contains(p));
    if (first(&["pay", "buy", "purchase", "donate", "zapłać", "kup", "kupuję", "opłać", "zamawiam", "doładuj"]) && !any(&["later", "później"]))
        || says(&["place order", "place your order", "order now", "order and pay", "submit order", "complete order", "complete purchase", "confirm purchase", "confirm payment", "confirm and pay", "start subscription", "złóż zamówienie", "potwierdź płatność", "potwierdź zakup", "obowiązkiem zapłaty"])
    {
        return Some((Kind::Pay, tr!("Płatność na stronie", "Payment on a website")));
    }
    if first(&["delete", "usuń", "skasuj", "destroy"]) && !any(&["filter", "filters", "filtr", "filtry", "cart", "koszyka"]) || says(&["permanently delete", "delete permanently", "usuń trwale", "trwale usuń"]) {
        return Some((Kind::Delete, tr!("Usunięcie na stronie", "Delete on a website")));
    }
    if first(&["publish", "republish", "opublikuj", "deploy"]) || says(&["submit for review", "send for review", "add for review", "submit to app review", "prześlij do sprawdzenia", "wyślij do sprawdzenia", "start rollout", "rozpocznij wdrażanie", "make public"]) {
        return Some((Kind::Publish, tr!("Publikacja na stronie", "Publish on a website")));
    }
    if (first(&["send", "wyślij", "tweet"]) && !any(&["code", "kod", "again", "ponownie", "link"])) || words == ["post"] {
        return Some((Kind::Publish, tr!("Wiadomość do ludzi", "Message to people")));
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_button_is_known_by_what_it_says() {
        let of = |names: &str| check(names, "shop.example.com").map(|hit| hit.kind);
        for name in ["Buy now", "Pay €12.00", "Kupuję i płacę", "Zamawiam z obowiązkiem zapłaty", "Złóż zamówienie", "Place your order", "Continue\nBuy now"] {
            assert_eq!(of(name), Some(Kind::Pay), "{name}");
        }
        for name in ["Delete", "Delete this repository", "Usuń konto", "Permanently delete"] {
            assert_eq!(of(name), Some(Kind::Delete), "{name}");
        }
        for name in ["Publish", "Opublikuj", "Publish release", "Send 3 changes for review", "Submit for review", "Deploy site", "Send", "Wyślij wiadomość", "Post"] {
            assert_eq!(of(name), Some(Kind::Publish), "{name}");
        }
        for name in [
            "", "Search", "Szukaj", "Log in", "Continue", "Dalej", "Add to cart", "Dodaj do koszyka", "Usuń z koszyka", "Delete filter", "Remove", "Send code", "Wyślij kod ponownie", "Pay later", "Payments", "Unpublish", "Post a job", "Order by date",
            "Buy one of our many sofas and get a second one for free today",
        ] {
            assert_eq!(of(name), None, "{name}");
        }
    }

    #[test]
    fn own_pages_do_not_ask_and_the_card_names_the_button_and_the_site() {
        for host in ["localhost", "127.0.0.1", "shop.test", "192.168.1.5"] {
            assert_eq!(check("Buy now", host), None, "{host}");
        }
        let hit = check("Buy now", "shop.example.com").unwrap();
        assert!(hit.target == "\"Buy now\", shop.example.com" && hit.named.is_empty(), "no consent in words covers it");
    }
}
