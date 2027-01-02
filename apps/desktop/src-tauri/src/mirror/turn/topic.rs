//! Terminal agents without their own titles. Fold only actual user messages,
//! never screen refreshes. The same transcript always gives the same title.
#[derive(Default)]
pub(super) struct Topic {
    pub(super) title: String,
    previous: String,
}

fn subject(mut text: &str) -> &str {
    text = text.trim();
    loop {
        if let Some(task) = text.strip_prefix("Zadanie od sesji głównej:").or_else(|| text.strip_prefix("Task from the main session:")) {
            text = task.trim_start();
        } else if let Some((number, rest)) = text.strip_prefix("[Obraz #").or_else(|| text.strip_prefix("[Image #")).and_then(|s| s.split_once(']'))
            && number.parse::<u32>().is_ok()
        {
            text = rest.trim_start();
        } else {
            break;
        }
    }
    if text.starts_with("[Desk:")
        || text.starts_with('/')
        || text.starts_with('<')
        || text.starts_with("↻ Tryb wytrwały")
        || text.starts_with("↻ Persistent mode")
    {
        return "";
    }
    text.lines().next().unwrap_or("").trim_matches(|c: char| c.is_whitespace() || c == '*')
}

fn words(text: &str) -> Vec<String> {
    text.chars().take(500).collect::<String>().to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|s| s.chars().count() >= 3 && !matches!(*s,
            "tak" | "leć" | "okey" | "okay" | "yes" | "dalej" | "super" | "dobrze" | "teraz" | "jeszcze" | "proszę" | "zrób" | "napraw" | "sprawdź" |
            "jak" | "nie" | "się" | "dla" | "jest" | "ten" | "the" | "and" | "for" | "fix" | "add" |
            "popraw" | "dodaj" | "możesz" | "please" | "continue" | "this" | "that" | "with" | "check"))
        .map(|s| s.chars().take(5).collect()).collect()
}

impl Topic {
    pub(super) fn update(&mut self, message: &str, answer: &str) {
        let next = subject(message);
        let terms = words(next);
        if terms.is_empty() {
            return;
        }
        if !self.title.is_empty() {
            if terms.len() < 2 || next.chars().nth(14).is_none() {
                return;
            }
            let related = [self.title.as_str(), self.previous.as_str(), answer].into_iter()
                .any(|s| words(s).iter().any(|term| terms.contains(term)));
            if related {
                self.previous = next.chars().take(500).collect();
                return;
            }
        }
        self.previous = next.chars().take(500).collect();
        self.title = self.previous.split_whitespace().take(8).collect::<Vec<_>>().join(" ");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replay_does_not_name_a_terminal_after_an_acknowledgement_or_delegation_header() {
        let mut topic = Topic::default();
        topic.update("Zadanie od sesji głównej:\n[Obraz #1] Napraw koszyk w sklepie\n\nZasada Deska: test", "");
        assert_eq!(topic.title, "Napraw koszyk w sklepie");
        topic.update("Popraw naliczanie rabatu", "Rabaty są liczone dwukrotnie");
        assert_eq!(topic.title, "Napraw koszyk w sklepie");
        topic.update("Zaplanuj urlop nad morzem", "Koszyk działa");
        topic.update("ok", "");
        topic.update("leć dalej", "");
        topic.update("↻ Tryb wytrwały · runda 1/50", "Kontynuuję zadanie");
        topic.update("↻ Persistent mode · round 2/20", "Working");
        assert_eq!(topic.title, "Zaplanuj urlop nad morzem");
    }
}
