//! Explicit, text-only API bots. Metadata and monthly local cost history are separate from credentials.
//! API keys use the same OS vault service/account IDs as the Accounts integration.
mod commands;
mod control;
mod fallback;
pub mod state;
pub(crate) mod vault;
pub mod wire;
pub use commands::*;
pub(crate) use control::RequestControl;
use serde_json::Value;
use state::*;
use std::path::Path;
use wire::{Provider, Transport};

const STORE: &str = "api-bots.json";
fn id(prefix: &str) -> String {
    format!("{prefix}-{:016x}", rand::random::<u64>())
}
fn month() -> String {
    chrono::Utc::now().format("%Y-%m").to_string()
}
fn now() -> i64 {
    chrono::Utc::now().timestamp_millis()
}
fn load(support: &Path) -> Result<Store, String> {
    let path = support.join(STORE);
    if std::fs::symlink_metadata(&path).is_ok_and(|m| !m.is_file() || m.file_type().is_symlink()) {
        return Err("Nieprawidłowy plik ustawień API.".into());
    }
    match std::fs::read(path) {
        Ok(b) => serde_json::from_slice(&b)
            .map_err(|_| "Nie można odczytać ustawień API. Plik nie został zmieniony.".into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Store::default()),
        Err(_) => Err("Nie można odczytać ustawień API.".into()),
    }
}
fn edit<T>(support: &Path, f: impl FnOnce(&mut Store) -> Result<T, String>) -> Result<T, String> {
    crate::accounts::with_store_lock(support, STORE, || {
        let mut s = load(support)?;
        let result = f(&mut s)?;
        crate::accounts::write_atomic(
            &support.join(STORE),
            &serde_json::to_vec_pretty(&s).map_err(|e| e.to_string())?,
        )?;
        Ok(result)
    })
}
/// Read metadata from Accounts, not credentials or CLI configuration.
fn credentials(support: &Path, s: &Store) -> Result<Vec<Credential>, String> {
    let mut list = s.credentials.clone();
    let path = support.join("accounts.json");
    if std::fs::symlink_metadata(&path).is_ok_and(|m| !m.is_file() || m.file_type().is_symlink()) {
        return Err("Nieprawidłowy plik kont.".into());
    }
    let bytes = match std::fs::read(path) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(list),
        Err(_) => return Err("Nie można odczytać listy kont.".into()),
    };
    let value: Value =
        serde_json::from_slice(&bytes).map_err(|_| "Nie można odczytać listy kont.")?;
    for a in value["accounts"].as_array().into_iter().flatten() {
        if let (Some(id), Some(name), Ok(provider)) = (
            a["id"].as_str(),
            a["name"].as_str(),
            serde_json::from_value::<Provider>(a["api_provider"].clone()),
        ) {
            if safe_id(id) && !list.iter().any(|c| c.id == id) {
                list.push(Credential {
                    id: id.into(),
                    provider,
                    name: name.into(),
                });
            }
        }
    }
    Ok(list)
}
fn selected(support: &Path, id: &str) -> Result<Profile, String> {
    let s = load(support)?;
    let p = s
        .profiles
        .into_iter()
        .find(|p| p.id == id)
        .ok_or("Nie ma takiego profilu API.")?;
    p.validate()?;
    if !p.enabled {
        return Err("Profil API jest wyłączony.".into());
    }
    let all = credentials(support, &load(support)?)?;
    if !all
        .iter()
        .any(|c| c.id == p.credential_id && c.provider == p.provider)
    {
        return Err("Wybrany klucz nie pasuje do dostawcy API.".into());
    }
    Ok(p)
}
pub fn profiles_for_mcp() -> Result<Value, String> {
    let support = crate::env::support_dir();
    Ok(serde_json::json!(load(&support)?.profiles.into_iter().filter(|p|p.enabled).map(|p|serde_json::json!({"id":format!("api:{}",p.id),"name":p.name,"provider":p.provider,"model":p.model,"textOnly":true})).collect::<Vec<_>>()))
}
pub fn configured(agent: &str) -> bool {
    agent
        .strip_prefix("api:")
        .is_some_and(|id| selected(&crate::env::support_dir(), id).is_ok())
}
pub fn run_profile(agent: &str, prompt: &str) -> Result<String, String> {
    run_profile_with_control(agent, prompt, &RequestControl::default())
}
pub(crate) fn run_profile_with_control(
    agent: &str,
    prompt: &str,
    control: &RequestControl,
) -> Result<String, String> {
    let name = agent.strip_prefix("api:").ok_or("Nieznany profil API.")?;
    run_with(
        &crate::env::support_dir(),
        name,
        prompt,
        &vault::SystemVault::Api,
        &wire::Http,
        control,
    )
}
fn run_with(
    support: &Path,
    name: &str,
    prompt: &str,
    vault: &impl vault::Vault,
    http: &impl Transport,
    control: &RequestControl,
) -> Result<String, String> {
    control.prepare()?;
    let p = selected(support, name)?;
    wire::request(p.provider, &p.model, prompt, p.max_output)?;
    control.check()?;
    let mut key = vault.required(&p.credential_id)?;
    let reserve = p.cost((prompt.len() + 2048) as u64, p.max_output as u64);
    let request = id("call");
    let period = month();
    edit(support, |s| {
        control.check()?;
        let live = s
            .profiles
            .iter()
            .find(|v| v.id == p.id)
            .ok_or("Profil usunięty.")?;
        if live != &p {
            return Err("Profil API został zmieniony. Spróbuj ponownie.".into());
        }
        s.reserve(&p, &request, &period, now(), reserve)
    })?;
    let result = http.send(p.provider, &p.model, prompt, p.max_output, &key, control);
    // Keep provider errors away from the cost log, which never contains prompts, keys or output.
    key.clear();
    let charged = result
        .as_ref()
        .ok()
        .map(|r| (p.cost(r.input, r.output), r.input, r.output));
    edit(support, |s| {
        if control.dispatched() || charged.is_some() {
            // Once admitted for transport, cancellation cannot prove the
            // provider didn't receive or bill the request.
            s.settle(&request, charged)
        } else {
            s.release_unsent(&request)
        }
    })?;
    control.check()?;
    let reply = result?;
    let warning = load(support)?.alerts(&p, &period).last().copied();
    Ok(match warning {
        Some(threshold) => format!(
            "{}\n\n[API: budżet miesięczny przekroczył {threshold}%. Koszt szacowany według ustawionych stawek.]",
            reply.text
        ),
        None => reply.text,
    })
}

pub fn enqueue_web(requester: &str, provider: &str, prompt: &str) -> Result<Ticket, String> {
    let support = crate::env::support_dir();
    let day = chrono::Local::now().format("%Y-%m-%d").to_string();
    edit(&support, |s| {
        s.enqueue(requester, provider, prompt, &id("web"), &day, now())
    })
}
pub fn web_result(requester: &str, ticket: &str) -> Result<Ticket, String> {
    Ok(load(&crate::env::support_dir())?
        .result(requester, ticket)?
        .clone())
}

#[cfg(test)]
mod tests {
    use super::*;
    struct FakeVault;
    impl vault::Vault for FakeVault {
        fn put(&self, _: &str, _: &str) -> Result<(), vault::VaultError> {
            Ok(())
        }
        fn get(&self, _: &str) -> Result<Option<String>, vault::VaultError> {
            Ok(Some("fixture-not-a-real-key".into()))
        }
        fn delete(&self, _: &str) -> Result<(), vault::VaultError> {
            Ok(())
        }
    }
    struct FakeHttp(bool);
    impl Transport for FakeHttp {
        fn send(
            &self,
            p: Provider,
            _: &str,
            prompt: &str,
            _: u32,
            key: &str,
            control: &RequestControl,
        ) -> Result<wire::Reply, String> {
            let rt = tokio::runtime::Builder::new_current_thread()
                .build()
                .unwrap();
            rt.block_on(control.send_once(async {
                assert_eq!(p, Provider::Anthropic);
                assert_eq!(key, "fixture-not-a-real-key");
                assert_eq!(prompt, "hello");
                if self.0 {
                    Ok(wire::Reply {
                        text: "ok".into(),
                        input: 10,
                        output: 4,
                    })
                } else {
                    Err("API: HTTP 429".into())
                }
            }))
        }
    }

    fn fixture() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        let p = Profile {
            id: "profile".into(),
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
        };
        edit(dir.path(), |s| {
            s.credentials.push(Credential {
                id: p.credential_id.clone(),
                name: "Fixture".into(),
                provider: p.provider,
            });
            s.profiles.push(p);
            Ok(())
        })
        .unwrap();
        dir
    }

    #[test]
    fn selected_credentials_and_budget_are_wired_to_runner() {
        let dir = fixture();
        let run = |http| {
            run_with(
                dir.path(),
                "profile",
                "hello",
                &FakeVault,
                &FakeHttp(http),
                &RequestControl::default(),
            )
        };
        assert_eq!(run(true).unwrap(), "ok");
        assert!(run(false).is_err());
        let s = load(dir.path()).unwrap();
        assert_eq!(s.costs.len(), 2);
        assert_eq!(s.costs[1].status, "uncertain");
        let text = std::fs::read_to_string(dir.path().join(STORE)).unwrap();
        assert!(!text.contains("hello"));
        assert!(!text.contains("fixture-not-a-real-key"));
    }
    struct PauseAtTransport {
        after_dispatch: bool,
    }
    impl Transport for PauseAtTransport {
        fn send(
            &self,
            _: Provider,
            _: &str,
            _: &str,
            _: u32,
            _: &str,
            control: &RequestControl,
        ) -> Result<wire::Reply, String> {
            if !self.after_dispatch {
                control.cancel();
            }
            let rt = tokio::runtime::Builder::new_current_thread()
                .build()
                .unwrap();
            rt.block_on(control.send_once(async {
                assert!(self.after_dispatch, "paused request entered transport");
                control.cancel();
                std::future::pending().await
            }))
        }
    }

    #[test]
    fn cancellation_releases_only_reservations_that_never_reached_dispatch() {
        let dir = fixture();
        for after_dispatch in [false, true] {
            let control = RequestControl::default();
            let result = run_with(
                dir.path(),
                "profile",
                "hello",
                &FakeVault,
                &PauseAtTransport { after_dispatch },
                &control,
            );
            assert_eq!(result, Err(control::CANCELLED.into()));
            let costs = load(dir.path()).unwrap().costs;
            if after_dispatch {
                assert_eq!(costs.len(), 1);
                assert_eq!(costs[0].status, "uncertain");
            } else {
                assert!(costs.is_empty());
            }
        }
    }

    #[test]
    fn accounts_metadata_is_reused_without_reading_credentials() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("accounts.json"),
            r#"{"accounts":[{"id":"api-old","api_provider":"anthropic","name":"API"}]}"#,
        )
        .unwrap();
        assert_eq!(
            credentials(dir.path(), &Store::default()).unwrap()[0].id,
            "api-old"
        );
    }
}
