use super::*;
use serde::Serialize;
use tauri::State;

fn unlocked(lock: &crate::lock::Lock) -> Result<(), String> {
    if lock.is_locked() {
        Err("Desk jest zablokowany.".into())
    } else {
        Ok(())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    profiles: Vec<Profile>,
    credentials: Vec<Credential>,
    costs: Vec<Cost>,
    web: WebSettings,
    tickets: Vec<Ticket>,
}
#[tauri::command(async)]
pub fn api_bots_snapshot(lock: State<'_, crate::lock::Lock>) -> Result<Snapshot, String> {
    unlocked(&lock)?;
    let support = crate::env::support_dir();
    let s = load(&support)?;
    let creds = credentials(&support, &s)?;
    Ok(Snapshot {
        profiles: s.profiles,
        credentials: creds,
        costs: s.costs,
        web: s.web,
        tickets: s.tickets,
    })
}
#[tauri::command]
pub fn api_bots_save(
    lock: State<'_, crate::lock::Lock>,
    mut profile: Profile,
    consent: bool,
) -> Result<Profile, String> {
    unlocked(&lock)?;
    if !consent {
        return Err("Potwierdź, że polecenie, pamięć bota i przekazania workflow będą wysyłane do wybranego dostawcy API.".into());
    }
    if profile.id.is_empty() {
        profile.id = id("botapi");
    }
    profile.validate()?;
    let support = crate::env::support_dir();
    edit(&support, |s| {
        if !credentials(&support, s)?
            .iter()
            .any(|c| c.id == profile.credential_id && c.provider == profile.provider)
        {
            return Err("Wybierz klucz właściwego dostawcy.".into());
        }
        if let Some(source) = &profile.fallback_from {
            if !crate::accounts::list(&support, &crate::env::home())
                .iter()
                .any(|a| a.id == *source && a.agent == "claude")
            {
                return Err("Wybierz istniejące konto subskrypcyjne Claude.".into());
            }
        }
        if let Some(row) = s.profiles.iter_mut().find(|p| p.id == profile.id) {
            *row = profile.clone();
        } else {
            s.profiles.push(profile.clone());
        }
        Ok(profile)
    })
}
#[tauri::command(async)]
pub fn api_bots_add_key(
    lock: State<'_, crate::lock::Lock>,
    provider: Provider,
    name: String,
    secret: String,
) -> Result<Credential, String> {
    use super::vault::Vault;
    unlocked(&lock)?;
    if name.trim().is_empty()
        || name.len() > 120
        || secret.trim().is_empty()
        || secret.len() > 16384
        || secret.bytes().any(|b| b.is_ascii_control())
    {
        return Err("Podaj nazwę konta i prawidłowy klucz API.".into());
    }
    let credential = Credential {
        id: id("api"),
        provider,
        name: name.trim().into(),
    };
    let vault = vault::SystemVault::Api;
    vault.put(&credential.id, secret.trim())?;
    if let Err(e) = edit(&crate::env::support_dir(), |s| {
        s.credentials.push(credential.clone());
        Ok(())
    }) {
        let _ = vault.delete(&credential.id);
        return Err(e);
    }
    Ok(credential)
}
#[tauri::command]
pub fn api_bots_web_settings(
    lock: State<'_, crate::lock::Lock>,
    settings: WebSettings,
    consent: bool,
) -> Result<(), String> {
    unlocked(&lock)?;
    if settings.enabled && !consent {
        return Err(
            "Potwierdź regulamin dostawcy i ręczne zatwierdzanie każdej wiadomości.".into(),
        );
    }
    if settings.daily_limit == 0 || settings.daily_limit > 500 {
        return Err("Limit dzienny musi wynosić od 1 do 500.".into());
    }
    edit(&crate::env::support_dir(), |s| {
        s.web = settings;
        if !s.web.enabled {
            for t in &mut s.tickets {
                if t.status == "pending" || t.status == "opened" {
                    t.status = "cancelled".into();
                }
            }
        }
        Ok(())
    })
}
#[tauri::command]
pub fn api_bots_web_complete(
    lock: State<'_, crate::lock::Lock>,
    id: String,
    response: String,
    cancel: bool,
) -> Result<(), String> {
    unlocked(&lock)?;
    if response.len() > 64 * 1024 || (!cancel && response.trim().is_empty()) {
        return Err("Wklej odpowiedź (do 64 KiB) albo anuluj.".into());
    }
    edit(&crate::env::support_dir(), |s| {
        if !cancel && !s.web.enabled {
            return Err("Czaty w przeglądarce są wyłączone.".into());
        }
        let t = s
            .tickets
            .iter_mut()
            .find(|t| t.id == id)
            .ok_or("Nieznane zgłoszenie.")?;
        if t.status != "pending" && t.status != "opened" {
            return Err("Zgłoszenie jest już zamknięte.".into());
        }
        t.status = if cancel { "cancelled" } else { "completed" }.into();
        t.response = response;
        Ok(())
    })
}
#[tauri::command]
pub fn api_bots_web_open(lock: State<'_, crate::lock::Lock>, id: String) -> Result<String, String> {
    unlocked(&lock)?;
    // No browser injection, cookies, hidden windows or automatic authentication.
    // The main UI opens this fixed URL visibly using the existing user-selected browser.
    edit(&crate::env::support_dir(), |s| {
        if !s.web.enabled {
            return Err("Czaty w przeglądarce są wyłączone.".into());
        }
        let t = s
            .tickets
            .iter_mut()
            .find(|t| t.id == id && (t.status == "pending" || t.status == "opened"))
            .ok_or("Nieznane oczekujące zgłoszenie.")?;
        let url = state::web_url(&t.provider)?;
        t.status = "opened".into();
        Ok(url.into())
    })
}
#[tauri::command]
pub async fn api_bots_fallback(
    lock: State<'_, crate::lock::Lock>,
    profile_id: String,
    source_account: String,
    project: String,
    resume: String,
    prompt: String,
    confirm: bool,
) -> Result<String, String> {
    unlocked(&lock)?;
    if !confirm {
        return Err("Potwierdź płatne wznowienie tej rozmowy przez API.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        fallback::resume(&profile_id, &source_account, &project, &resume, &prompt)
    })
    .await
    .map_err(|_| "Nie udało się uruchomić zapasu API.")?
}
