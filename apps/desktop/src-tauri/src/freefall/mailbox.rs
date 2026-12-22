//! What the bar and Desk's window tell each other. The bar only shows things and
//! passes on what the person did; the window does the work.
//!
//! Orders wait here and the window fetches them with a command that only it may
//! call, given by a command that only the bar may call. An event would not do:
//! any page of Desk can send one, and an order can mean "yes, click".
//! Rust does not read the texts (`BarOrder` and `BarView` in lib/bar.ts).

/// The field of the bar takes 5000 characters (routes/bar.tsx).
const LONGEST_ORDER: usize = 32 * 1024;
const LONGEST_VIEW: usize = 64 * 1024;
/// More than a person can press before the window answers.
const MOST_ORDERS: usize = 32;

#[derive(Default)]
pub struct Mailbox {
    orders: Vec<String>,
    view: String,
}

impl Mailbox {
    pub const fn new() -> Self {
        Self { orders: Vec::new(), view: String::new() }
    }

    /// False when the order is refused.
    pub fn give(&mut self, order: String) -> bool {
        let fits = order.len() <= LONGEST_ORDER && self.orders.len() < MOST_ORDERS;
        if fits {
            self.orders.push(order);
        }
        fits
    }

    /// The window has not taken everything yet.
    pub fn has_orders(&self) -> bool {
        !self.orders.is_empty()
    }

    /// The orders since the last time, the oldest first.
    pub fn take(&mut self) -> Vec<String> {
        std::mem::take(&mut self.orders)
    }

    /// False when there is nothing new to show.
    pub fn show(&mut self, view: String) -> bool {
        let new = view.len() <= LONGEST_VIEW && view != self.view;
        if new {
            self.view = view;
        }
        new
    }

    pub fn view(&self) -> &str {
        &self.view
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_order_reaches_the_window_once_and_in_turn() {
        let mut mail = Mailbox::new();
        assert!(mail.give("say".into()));
        assert!(mail.give("stop".into()));
        assert_eq!(mail.take(), ["say", "stop"]);
        assert!(mail.take().is_empty());
    }

    #[test]
    fn an_order_waits_until_the_window_takes_it() {
        let mut mail = Mailbox::new();
        assert!(!mail.has_orders());
        mail.give("opened".into());
        assert!(mail.has_orders());
        mail.take();
        assert!(!mail.has_orders());
    }

    #[test]
    fn a_page_gone_wrong_cannot_fill_the_memory() {
        let mut mail = Mailbox::new();
        assert!(mail.give("x".repeat(30_000)), "a long text that the person has pasted");
        mail.take();
        assert!(!mail.give("x".repeat(33_000)));
        assert!(mail.take().is_empty());
        for _ in 0..32 {
            assert!(mail.give("stop".into()));
        }
        assert!(!mail.give("one too many".into()));
        assert_eq!(mail.take().len(), 32);
        assert!(mail.give("stop".into()), "room again after the window took them");
        assert!(!mail.show("x".repeat(70_000)));
        assert_eq!(mail.view(), "");
    }

    #[test]
    fn the_bar_is_told_only_about_a_view_that_changed() {
        let mut mail = Mailbox::new();
        assert!(mail.show("listening".into()));
        assert!(!mail.show("listening".into()));
        assert!(mail.show("working".into()));
        assert_eq!(mail.view(), "working");
    }
}
