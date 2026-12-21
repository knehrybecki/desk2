//! Serializable metadata only. In-flight reservations survive restart; prompts never enter cost history.
use super::wire::{Provider, valid_model};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Credential {
    pub id: String,
    pub provider: Provider,
    pub name: String,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    pub id: String,
    pub name: String,
    pub provider: Provider,
    pub credential_id: String,
    pub model: String,
    pub budget_usd: f64,
    pub input_rate: f64,
    pub output_rate: f64,
    pub max_output: u32,
    pub enabled: bool,
    #[serde(default)]
    pub fallback_from: Option<String>,
}
impl Profile {
    pub fn validate(&self) -> Result<(), String> {
        if self.name.trim().is_empty()
            || self.name.len() > 120
            || !valid_model(&self.model)
            || !safe_id(&self.id)
            || !safe_id(&self.credential_id)
            || !self.budget_usd.is_finite()
            || self.budget_usd <= 0.0
            || self.budget_usd > 100_000.0
            || [self.input_rate, self.output_rate]
                .iter()
                .any(|v| !v.is_finite() || *v <= 0.0 || *v > 10_000.0)
            || !(1..=32768).contains(&self.max_output)
            || self
                .fallback_from
                .as_deref()
                .is_some_and(|id| !safe_id(id) || self.provider != Provider::Anthropic)
        {
            return Err("Sprawdź nazwę, model, konto, stawki i budżet API.".into());
        }
        Ok(())
    }
    pub fn cost(&self, input: u64, output: u64) -> u64 {
        // USD/million tokens equals micro-USD/token. Round upward, never to zero.
        ((input as f64 * self.input_rate + output as f64 * self.output_rate).ceil())
            .min(u64::MAX as f64) as u64
    }
    pub fn budget_micro(&self) -> u64 {
        (self.budget_usd * 1_000_000.0).floor() as u64
    }
}
pub fn safe_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 150
        && id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"_-".contains(&c))
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Cost {
    pub id: String,
    pub credential_id: String,
    pub profile_id: String,
    pub month: String,
    pub started_ms: i64,
    pub status: String,
    pub charged_micro: u64,
    pub reserved_micro: u64,
    pub input: u64,
    pub output: u64,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebSettings {
    pub enabled: bool,
    pub daily_limit: u32,
}
impl Default for WebSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            daily_limit: 10,
        }
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Ticket {
    pub id: String,
    pub requester: String,
    pub provider: String,
    pub prompt: String,
    pub status: String,
    pub response: String,
    pub created_ms: i64,
}
pub fn web_url(provider: &str) -> Result<&'static str, String> {
    match provider {
        "chatgpt" => Ok("https://chatgpt.com/"),
        "gemini" => Ok("https://gemini.google.com/app"),
        "grok" => Ok("https://grok.com/"),
        _ => Err("Nieznany czat w przeglądarce.".into()),
    }
}
#[derive(Default, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Store {
    pub profiles: Vec<Profile>,
    pub credentials: Vec<Credential>,
    pub costs: Vec<Cost>,
    pub web: WebSettings,
    pub tickets: Vec<Ticket>,
    pub daily: BTreeMap<String, u32>,
}
impl Store {
    pub fn used(&self, credential: &str, month: &str) -> u64 {
        self.costs
            .iter()
            .filter(|x| x.credential_id == credential && x.month == month)
            .fold(0u64, |sum, x| {
                sum.saturating_add(if x.status == "pending" || x.status == "uncertain" {
                    x.reserved_micro.max(x.charged_micro)
                } else {
                    x.charged_micro
                })
            })
    }
    pub fn reserve(
        &mut self,
        profile: &Profile,
        id: &str,
        month: &str,
        now: i64,
        micro: u64,
    ) -> Result<(), String> {
        profile.validate()?;
        if !profile.enabled {
            return Err("Ten profil API jest wyłączony.".into());
        }
        if micro == 0
            || self
                .used(&profile.credential_id, month)
                .saturating_add(micro)
                > profile.budget_micro()
        {
            return Err(
                "Budżet API osiągnął 100%. Zmień budżet ręcznie albo poczekaj na następny miesiąc."
                    .into(),
            );
        }
        self.costs.push(Cost {
            id: id.into(),
            credential_id: profile.credential_id.clone(),
            profile_id: profile.id.clone(),
            month: month.into(),
            started_ms: now,
            status: "pending".into(),
            charged_micro: 0,
            reserved_micro: micro,
            input: 0,
            output: 0,
        });
        Ok(())
    }
    pub fn settle(&mut self, id: &str, cost: Option<(u64, u64, u64)>) -> Result<(), String> {
        let row = self
            .costs
            .iter_mut()
            .find(|x| x.id == id && x.status == "pending")
            .ok_or("Nieznana rezerwacja API.")?;
        if let Some((micro, input, output)) = cost {
            row.status = "settled".into();
            row.charged_micro = micro;
            row.input = input;
            row.output = output;
        } else {
            row.status = "uncertain".into();
        }
        Ok(())
    }
    pub(super) fn release_unsent(&mut self, id: &str) -> Result<(), String> {
        let row = self
            .costs
            .iter()
            .position(|x| x.id == id && x.status == "pending")
            .ok_or("Nieznana rezerwacja API.")?;
        self.costs.remove(row);
        Ok(())
    }

    pub fn alerts(&self, profile: &Profile, month: &str) -> Vec<u32> {
        [50, 80, 100]
            .into_iter()
            .filter(|p| {
                self.used(&profile.credential_id, month) as f64 * 100.0
                    >= profile.budget_micro() as f64 * (*p as f64)
            })
            .collect()
    }
    pub fn enqueue(
        &mut self,
        requester: &str,
        provider: &str,
        prompt: &str,
        id: &str,
        day: &str,
        now: i64,
    ) -> Result<Ticket, String> {
        web_url(provider)?;
        if !self.web.enabled {
            return Err(
                "Czaty w przeglądarce są wyłączone. Wymagana zgoda właściciela w Kontach.".into(),
            );
        }
        if prompt.trim().is_empty() || prompt.len() > 16 * 1024 {
            return Err("Polecenie musi mieć od 1 do 16384 bajtów.".into());
        }
        if self
            .tickets
            .iter()
            .filter(|t| t.status == "pending" || t.status == "opened")
            .count()
            >= 20
        {
            return Err("Kolejka czatów jest pełna.".into());
        }
        if self.daily.get(day).copied().unwrap_or(0) >= self.web.daily_limit {
            return Err("Dzienny limit czatów w przeglądarce został wykorzystany.".into());
        }
        *self.daily.entry(day.into()).or_default() += 1;
        while self.daily.len() > 32 {
            if let Some(first) = self.daily.keys().next().cloned() {
                self.daily.remove(&first);
            }
        }
        if self.tickets.len() >= 200 {
            self.tickets
                .retain(|t| t.status == "pending" || t.status == "opened");
        }
        let ticket = Ticket {
            id: id.into(),
            requester: requester.into(),
            provider: provider.into(),
            prompt: prompt.into(),
            status: "pending".into(),
            response: String::new(),
            created_ms: now,
        };
        self.tickets.push(ticket.clone());
        Ok(ticket)
    }
    pub fn result(&self, requester: &str, id: &str) -> Result<&Ticket, String> {
        self.tickets
            .iter()
            .find(|t| t.id == id && t.requester == requester)
            .ok_or("Nie ma takiego zgłoszenia dla tej sesji.".into())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn profile() -> Profile {
        Profile {
            id: "p".into(),
            name: "Fixture".into(),
            provider: Provider::Anthropic,
            credential_id: "api-fixture".into(),
            model: "fixture".into(),
            budget_usd: 500.0,
            input_rate: 3.0,
            output_rate: 15.0,
            max_output: 4096,
            enabled: true,
            fallback_from: None,
        }
    }
    #[test]
    fn reservations_cover_same_credential_across_profiles_and_survive_reload() {
        let mut s = Store::default();
        let p = profile();
        s.reserve(&p, "run", "2026-12", 0, 250_000_000).unwrap();
        let mut s: Store = serde_json::from_str(&serde_json::to_string(&s).unwrap()).unwrap();
        assert_eq!(s.alerts(&p, "2026-12"), vec![50]);
        let mut other = p.clone();
        other.id = "other".into();
        assert!(s.reserve(&other, "r2", "2026-12", 0, 251_000_000).is_err());
        s.settle("run", Some((400_000_000, 20, 20))).unwrap();
        assert_eq!(s.alerts(&p, "2026-12"), vec![50, 80]);
        assert_eq!(s.used("api-fixture", "2027-01"), 0);
    }
    #[test]
    fn network_uncertainty_does_not_make_budget_free() {
        let mut s = Store::default();
        let p = profile();
        s.reserve(&p, "r", "2026-12", 0, 500_000_000).unwrap();
        s.settle("r", None).unwrap();
        assert_eq!(s.alerts(&p, "2026-12"), vec![50, 80, 100]);
        assert!(s.reserve(&p, "r2", "2026-12", 0, 1).is_err());
    }
    #[test]
    fn browser_queue_is_opt_in_bounded_private_and_counts_admissions() {
        let mut s = Store::default();
        assert!(s.enqueue("a", "chatgpt", "hello", "1", "d", 0).is_err());
        s.web = WebSettings {
            enabled: true,
            daily_limit: 1,
        };
        let ticket = s.enqueue("a", "chatgpt", "hello", "1", "d", 0).unwrap();
        assert_eq!(ticket.status, "pending");
        assert!(s.result("b", "1").is_err());
        assert!(s.enqueue("a", "gemini", "again", "2", "d", 0).is_err());
        assert!(s.enqueue("a", "unknown", "again", "2", "next", 0).is_err());
    }
}
