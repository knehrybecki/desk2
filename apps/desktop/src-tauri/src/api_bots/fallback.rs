//! Owner-triggered paid resume. The original CLI session is never killed or reconfigured.
use super::vault::Vault;
use super::*;
use std::process::Command;

fn args(p: &Profile, resume: &str, max_usd: f64) -> Result<Vec<String>, String> {
    if p.provider != Provider::Anthropic || !crate::conversations::is_session_id(resume) {
        return Err("Wymagany jest dokładny identyfikator rozmowy Claude.".into());
    }
    let mut args = vec![
        "-p".into(),
        "--output-format".into(),
        "json".into(),
        format!("--resume={resume}"),
        format!("--model={}", p.model),
        format!("--max-budget-usd={max_usd:.6}"),
    ];
    args.extend(
        crate::chat::claude_trust_flags(true)
            .iter()
            .copied()
            .map(String::from),
    );
    args.extend(
        crate::chat::CLAUDE_NO_TOOLS
            .iter()
            .copied()
            .map(String::from),
    );
    Ok(args)
}
fn result(value: &Value) -> Result<(String, u64, u64, u64), String> {
    if value["is_error"] == true {
        return Err(
            "Claude API odmówiło odpowiedzi. Rezerwacja kosztu pozostaje do sprawdzenia.".into(),
        );
    }
    let text = value["result"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .ok_or("Claude API nie zwróciło tekstu.")?;
    let cost = value["total_cost_usd"]
        .as_f64()
        .filter(|c| c.is_finite() && *c >= 0.0)
        .ok_or("Brak rozliczenia kosztu Claude API.")?;
    Ok((
        text.into(),
        (cost * 1_000_000.0).ceil() as u64,
        value["usage"]["input_tokens"].as_u64().unwrap_or(0),
        value["usage"]["output_tokens"].as_u64().unwrap_or(0),
    ))
}
pub fn resume(
    profile_id: &str,
    source_account: &str,
    project: &str,
    session: &str,
    prompt: &str,
) -> Result<String, String> {
    let support = crate::env::support_dir();
    let p = selected(&support, profile_id)?;
    if p.provider != Provider::Anthropic || p.fallback_from.as_deref() != Some(source_account) {
        return Err("Zapas API nie jest włączony dla tego konta subskrypcyjnego.".into());
    }
    if prompt.trim().is_empty()
        || prompt.len() > 128 * 1024
        || !crate::conversations::is_session_id(session)
    {
        return Err("Podaj polecenie i dokładny identyfikator rozmowy.".into());
    }
    let project = std::path::PathBuf::from(crate::orchestrator::normalize_project(project)?);
    if !project.is_dir() {
        return Err("Folder projektu nie istnieje.".into());
    }
    let account = crate::accounts::list(&support, &crate::env::home())
        .into_iter()
        .find(|a| a.id == source_account && a.agent == "claude")
        .ok_or("Brak konta źródłowego.")?;
    let target = support.join("api-bot-resume").join(&p.id);
    std::fs::create_dir_all(&target).map_err(|_| "Nie można przygotować folderu zapasu API.")?;
    let copied = crate::conversations::prepare_transfer(
        Path::new(&account.dir),
        &target,
        &project,
        Some(session),
    )
    .map_err(
        |_| "Nie znaleziono dokładnie tej rozmowy w tym projekcie. Oryginalna sesja działa dalej.",
    )?;
    if copied.as_deref() != Some(session) {
        return Err("Nie można wznowić tej rozmowy. Oryginalna sesja działa dalej.".into());
    }
    let period = month();
    let used = load(&support)?.used(&p.credential_id, &period);
    let reserved = p.budget_micro().saturating_sub(used).min(5_000_000);
    if reserved == 0 {
        return Err("Budżet API osiągnął 100%.".into());
    }
    let argv = args(&p, session, reserved as f64 / 1_000_000.0)?;
    let executable = crate::agents::which(crate::env::claude_bin())
        .ok_or("Zainstaluj CLI Claude przed wznowieniem.")?;
    let key = super::vault::SystemVault.get(&p.credential_id)?;
    let mut cmd = Command::new(executable);
    cmd.args(argv).current_dir(&project);
    // Do not inherit alternate provider endpoints, OAuth or project MCP configuration.
    // Only the explicit key is available to this isolated process.
    cmd.env_clear();
    if let Some(path) = std::env::var_os("PATH") {
        cmd.env("PATH", path);
    }
    #[cfg(windows)]
    for name in ["SystemRoot", "WINDIR"] {
        if let Some(value) = std::env::var_os(name) {
            cmd.env(name, value);
        }
    }
    cmd.env("HOME", &target)
        .env("USERPROFILE", &target)
        .env("LANG", "en_US.UTF-8")
        .env("CLAUDE_CONFIG_DIR", &target)
        .env("ANTHROPIC_API_KEY", &key);
    let request = id("fallback");
    edit(&support, |s| {
        if !s.profiles.iter().any(|live| live == &p) {
            return Err("Profil API został zmieniony. Spróbuj ponownie.".into());
        }
        s.reserve(&p, &request, &period, now(), reserved)
    })?;
    let output = crate::automations::run_command_with_timeout(
        "Claude API",
        cmd,
        Some(prompt.into()),
        std::time::Duration::from_secs(180),
        2 * 1024 * 1024,
    );
    let parsed=match output {
        Ok(crate::automations::CommandOutput::Ok{stdout,stdout_truncated:false})=>serde_json::from_str::<Value>(&stdout).map_err(|_|"Nieprawidłowa odpowiedź Claude API.".into()).and_then(|v|result(&v)),
        _=>Err("Claude API: błąd lub limit czasu. Sesja źródłowa działa dalej; koszt wymaga sprawdzenia.".into()),
    };
    edit(&support, |s| {
        s.settle(
            &request,
            parsed.as_ref().ok().map(|(_, cost, i, o)| (*cost, *i, *o)),
        )
    })?;
    parsed.map(|(text, _, _, _)| text.replace(&key, "[klucz ukryty]"))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn paid_resume_is_exact_budgeted_and_never_uses_continue_or_relaxed_permissions() {
        let p = Profile {
            id: "p".into(),
            name: "p".into(),
            provider: Provider::Anthropic,
            credential_id: "api".into(),
            model: "fixture".into(),
            budget_usd: 500.0,
            input_rate: 3.0,
            output_rate: 15.0,
            max_output: 4096,
            enabled: true,
            fallback_from: Some("source".into()),
        };
        let args = args(&p, "11111111-2222-4333-8444-555555555555", 5.0).unwrap();
        assert!(args.contains(&"--max-budget-usd=5.000000".into()));
        assert!(args.iter().any(|a| a.starts_with("--resume=")));
        assert!(
            !args
                .iter()
                .any(|a| a.contains("continue") || a.contains("bypass"))
        );
        assert!(
            args.windows(2)
                .any(|p| p[0] == "--tools" && p[1].is_empty())
        );
    }
    #[test]
    fn reported_cost_is_saved_and_missing_cost_is_not_free() {
        let value = serde_json::json!({"result":"hello","total_cost_usd":0.1,"usage":{"input_tokens":10,"output_tokens":5}});
        assert_eq!(result(&value).unwrap().1, 100_000);
        assert!(result(&serde_json::json!({"result":"hello"})).is_err());
    }
}
