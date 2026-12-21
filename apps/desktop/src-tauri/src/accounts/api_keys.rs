//! API accounts keep metadata in Desk and credentials only in the OS vault.
//! The launcher retrieves a key after entering its own process: tmux, shell
//! arguments, config writers and the parent application's environment never get it.
use super::{Account, Stored, accounts_from_store, clean_name, load_strict, managed_dir, save, with_store_lock};
use std::path::Path;
use std::process::Command;

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Provider { Openai, Anthropic, Grok }

impl Provider {
    pub fn parse(value: &str) -> Result<Self, String> {
        match value { "openai" => Ok(Self::Openai), "anthropic" => Ok(Self::Anthropic), "grok" => Ok(Self::Grok), _ => Err("Nieznany dostawca API.".into()) }
    }
    pub fn agent(self) -> &'static str { match self { Self::Openai => "codex", Self::Anthropic => "claude", Self::Grok => "opencode" } }
    fn env_key(self) -> &'static str { match self { Self::Openai => "OPENAI_API_KEY", Self::Anthropic => "ANTHROPIC_API_KEY", Self::Grok => "XAI_API_KEY" } }
}

/// Test implementations never touch the user's Keychain.
pub trait Keychain {
    fn put(&self, id: &str, secret: &[u8]) -> Result<(), String>;
    fn get(&self, id: &str) -> Result<Vec<u8>, String>;
    fn delete(&self, id: &str) -> Result<(), String>;
}
pub struct SystemKeychain;
const VAULT_ERROR: &str = "Nie można uzyskać dostępu do pęku kluczy macOS.";
impl Keychain for SystemKeychain {
    fn put(&self, id: &str, secret: &[u8]) -> Result<(), String> {
        #[cfg(all(target_os="macos", not(test)))] { macos::put(id, secret) }
        #[cfg(any(not(target_os="macos"), test))] { let _=(id,secret); Err(VAULT_ERROR.into()) }
    }
    fn get(&self, id: &str) -> Result<Vec<u8>, String> {
        #[cfg(all(target_os="macos", not(test)))] { macos::get(id) }
        #[cfg(any(not(target_os="macos"), test))] { let _=id; Err(VAULT_ERROR.into()) }
    }
    fn delete(&self, id: &str) -> Result<(), String> {
        #[cfg(all(target_os="macos", not(test)))] { macos::delete(id) }
        #[cfg(any(not(target_os="macos"), test))] { let _=id; Err(VAULT_ERROR.into()) }
    }
}

fn model(provider: Provider, value: Option<&str>) -> Result<Option<String>, String> {
    if provider != Provider::Grok { return Ok(None); }
    let value = value.unwrap_or_default().trim();
    if value.starts_with("xai/") && value.len() > 4 && value.len() < 150
        && value[4..].bytes().all(|c| c.is_ascii_alphanumeric() || b"._:-".contains(&c)) {
        Ok(Some(value.into()))
    } else { Err("Wpisz model w formacie xai/nazwa-modelu.".into()) }
}

pub fn add(support: &Path, home: &Path, provider: &str, name: &str, secret: &str, selected_model: Option<&str>) -> Result<Account, String> {
    add_with(&SystemKeychain, support, home, provider, name, secret, selected_model)
}
pub fn add_with(vault: &impl Keychain, support: &Path, home: &Path, provider: &str, name: &str, secret: &str, selected_model: Option<&str>) -> Result<Account, String> {
    let provider = Provider::parse(provider)?;
    let name = clean_name(name)?;
    let api_model = model(provider, selected_model)?;
    let secret = secret.trim();
    if secret.is_empty() || secret.len() > 16_384 || secret.bytes().any(|b| b.is_ascii_control()) {
        return Err("Wpisz prawidłowy klucz API.".into());
    }
    with_store_lock(support, "accounts.json", || {
        let mut store = load_strict(support)?;
        if store.accounts.iter().any(|a| a.name.eq_ignore_ascii_case(&name)) { return Err("Takie konto już istnieje.".into()); }
        let id = format!("api-{:016x}", rand::random::<u64>());
        vault.put(&id, secret.as_bytes()).map_err(|_| VAULT_ERROR)?;
        store.accounts.push(Stored { id: id.clone(), agent: provider.agent().into(), name, dir: None, api_provider: Some(provider), api_model });
        if let Err(e) = save(support, &store) {
            let _ = vault.delete(&id);
            return Err(e);
        }
        accounts_from_store(&store, support, home).into_iter().find(|a| a.id == id).ok_or("Nie można dodać konta API.".into())
    })
}

pub fn remove_with(vault: &impl Keychain, support: &Path, id: &str) -> Result<(), String> {
    with_store_lock(support, "accounts.json", || {
        let mut store = load_strict(support)?;
        let index = store.accounts.iter().position(|a| a.id == id && a.api_provider.is_some()).ok_or("Nieznane konto API.")?;
        vault.delete(id).map_err(|_| VAULT_ERROR)?;
        store.accounts.remove(index);
        store.defaults.retain(|_, v| v != id);
        save(support, &store)
    })
}

/// Non-secret paths are available before launch so MCP/config readers never
/// fall back to another account's home. Shared OpenCode config contains only
/// explicitly enabled tools, not provider credentials.
pub(super) fn config_env(support: &Path, id: &str, provider: Provider) -> Vec<(String, String)> {
    let dir = managed_dir(support, id);
    match provider {
        Provider::Anthropic => vec![("CLAUDE_CONFIG_DIR".into(), dir.display().to_string())],
        Provider::Openai => vec![("CODEX_HOME".into(), dir.display().to_string())],
        Provider::Grok => {
            let mut vars = vec![
                ("XDG_CONFIG_HOME".into(), dir.join("config").display().to_string()),
                ("XDG_DATA_HOME".into(), dir.join("data").display().to_string()),
                ("XDG_STATE_HOME".into(), dir.join("state").display().to_string()),
            ];
            let config = super::opencode_file(support);
            if config.is_file() { vars.push(("OPENCODE_CONFIG".into(), config.display().to_string())); }
            vars
        }
    }
}

/// The environment is built for one child. No set_var or persistent auth file.
pub fn session_env_with(vault: &impl Keychain, support: &Path, id: &str, agent: &str) -> Result<Vec<(String, String)>, String> {
    let store = load_strict(support)?;
    let account = store.accounts.iter().find(|a| a.id == id && a.agent == agent && a.api_provider.is_some()).ok_or("Nieznane konto API dla tej sesji.")?;
    let provider = account.api_provider.ok_or("Brak dostawcy API.")?;
    if provider.agent() != agent { return Err("Konto API nie pasuje do agenta.".into()); }
    let mut bytes = vault.get(id).map_err(|_| VAULT_ERROR)?;
    let secret = String::from_utf8(bytes.clone());
    bytes.fill(0);
    let secret = secret.map_err(|_| VAULT_ERROR)?;
    if secret.is_empty() { return Err(VAULT_ERROR.into()); }
    std::fs::create_dir_all(managed_dir(support, id)).map_err(|_| "Nie można przygotować folderu sesji API.")?;
    let mut vars = config_env(support, id, provider);
    vars.push((provider.env_key().into(), secret));
    Ok(vars)
}

pub fn process_env(support: &Path, id: &str, agent: &str) -> Result<Vec<(String, String)>, String> {
    session_env_with(&SystemKeychain, support, id, agent)
}

pub fn launcher_argv(support: &Path, id: &str, agent: &str, command: &str, hooks: &Path, mcp: Option<&Path>) -> Result<Vec<String>, String> {
    let exe = std::env::current_exe().map_err(|_| "Nie można uruchomić sesji API.")?;
    Ok(vec![exe.display().to_string(), "--desk-api-session".into(), support.display().to_string(), id.into(), agent.into(), command.into(), hooks.display().to_string(), mcp.map(|p| p.display().to_string()).unwrap_or_default()])
}

fn scoped_command(support: &Path, id: &str, command: &str) -> Result<String, String> {
    let store = load_strict(support)?;
    let account = store.accounts.iter().find(|a| a.id == id).ok_or("Nieznane konto API.")?;
    match account.api_provider.ok_or("Nieznane konto API.")? {
        Provider::Openai => {
            // Native Codex provider config reads the key from this process
            // env, rather than persisting a login in auth.json.
            Ok(format!("{command} -c 'model_provider=\"desk_api\"' -c 'model_providers.desk_api={{name=\"API\",base_url=\"https://api.openai.com/v1\",env_key=\"OPENAI_API_KEY\",wire_api=\"responses\"}}' -c 'cli_auth_credentials_store=\"ephemeral\"'"))
        }
        Provider::Grok => Ok(format!("{command} --model {}", crate::tmux::shell_quote(account.api_model.as_deref().ok_or("Wybierz model Grok.")?))),
        Provider::Anthropic => Ok(command.into()),
    }
}

/// Remove unrelated inherited API credentials before a selected child starts.
pub fn apply_process_env(child: &mut Command, vars: &[(String, String)]) {
    if vars.iter().any(|(key, _)| matches!(key.as_str(), "OPENAI_API_KEY" | "ANTHROPIC_API_KEY" | "XAI_API_KEY")) {
        for name in ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "XAI_API_KEY"] {
            child.env_remove(name);
        }
    }
    child.envs(vars.iter().map(|(key, value)| (key, value)));
}

/// Headless helper, not the Desk application. Only this process fetches the
/// selected secret and gives it to the agent process through its environment.
pub fn run_session(args: &[String]) -> Result<i32, String> {
    if args.len() != 6 { return Err("Nieprawidłowe uruchomienie sesji API.".into()); }
    let support = Path::new(&args[0]);
    let (id, agent) = (&args[1], &args[2]);
    let command = scoped_command(support, id, &args[3])?;
    if !matches!(agent.as_str(), "claude" | "codex" | "opencode") || crate::agents::which(agent).is_none() {
        return Err("Najpierw zainstaluj wybranego agenta.".into());
    }
    let script = crate::agents::launch_api_script(agent, &command, Path::new(&args[4]), (!args[5].is_empty()).then(|| Path::new(&args[5])));
    let vars = process_env(support, id, agent)?;
    let mut child = Command::new("/bin/sh");
    child.args(["-c", &script]);
    apply_process_env(&mut child, &vars);
    child.status().map(|s| s.code().unwrap_or(1)).map_err(|_| "Nie można uruchomić sesji API.".into())
}

#[cfg(all(target_os="macos", not(test)))]
mod macos {
    use super::VAULT_ERROR;
    use std::ffi::c_void;
    type Item = *mut c_void;
    const SERVICE: &[u8] = b"local.desk2.api";
    #[link(name="Security", kind="framework")]
    unsafe extern "C" {
        fn SecKeychainAddGenericPassword(keychain: *const c_void, service_len:u32, service:*const u8, account_len:u32, account:*const u8, password_len:u32, password:*const u8, item:*mut Item) -> i32;
        fn SecKeychainFindGenericPassword(keychain:*const c_void, service_len:u32, service:*const u8, account_len:u32, account:*const u8, password_len:*mut u32, password:*mut *mut c_void, item:*mut Item) -> i32;
        fn SecKeychainItemFreeContent(attr:*mut c_void, data:*mut c_void) -> i32;
        fn SecKeychainItemDelete(item:Item) -> i32;
    }
    #[link(name="CoreFoundation", kind="framework")]
    unsafe extern "C" { fn CFRelease(value: *const c_void); }
    pub fn put(id:&str, secret:&[u8]) -> Result<(),String> {
        // SAFETY: slices live for the complete synchronous framework call.
        let code = unsafe { SecKeychainAddGenericPassword(std::ptr::null(), SERVICE.len() as u32, SERVICE.as_ptr(), id.len() as u32, id.as_ptr(), secret.len() as u32, secret.as_ptr(), std::ptr::null_mut()) };
        if code == 0 { Ok(()) } else { Err(VAULT_ERROR.into()) }
    }
    fn find(id:&str) -> Result<(Item, Vec<u8>),String> {
        let (mut length, mut bytes, mut item) = (0, std::ptr::null_mut(), std::ptr::null_mut());
        // SAFETY: output pointers are writable and Security owns returned memory.
        let code = unsafe { SecKeychainFindGenericPassword(std::ptr::null(), SERVICE.len() as u32, SERVICE.as_ptr(), id.len() as u32, id.as_ptr(), &mut length, &mut bytes, &mut item) };
        if code != 0 { return Err(VAULT_ERROR.into()); }
        let secret = if bytes.is_null() || length == 0 { Vec::new() } else {
            // SAFETY: the successful call returned length readable bytes.
            unsafe { std::slice::from_raw_parts(bytes as *const u8, length as usize).to_vec() }
        };
        // SAFETY: Security allocated this buffer, paired with FreeContent.
        unsafe { SecKeychainItemFreeContent(std::ptr::null_mut(), bytes); }
        Ok((item,secret))
    }
    pub fn get(id:&str) -> Result<Vec<u8>,String> {
        let (item,secret) = find(id)?;
        if !item.is_null() { unsafe { CFRelease(item); } }
        Ok(secret)
    }
    pub fn delete(id:&str) -> Result<(),String> {
        let (item, mut bytes) = find(id)?;
        bytes.fill(0);
        if item.is_null() { return Err(VAULT_ERROR.into()); }
        // SAFETY: valid retained item returned by the framework, released once.
        let code = unsafe { let code=SecKeychainItemDelete(item); CFRelease(item); code };
        if code == 0 { Ok(()) } else { Err(VAULT_ERROR.into()) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::collections::BTreeMap;
    #[derive(Default)]
    struct FakeVault(RefCell<BTreeMap<String,Vec<u8>>>);
    impl Keychain for FakeVault {
        fn put(&self,id:&str,key:&[u8])->Result<(),String>{self.0.borrow_mut().insert(id.into(),key.to_vec());Ok(())}
        fn get(&self,id:&str)->Result<Vec<u8>,String>{self.0.borrow().get(id).cloned().ok_or("missing".into())}
        fn delete(&self,id:&str)->Result<(),String>{self.0.borrow_mut().remove(id);Ok(())}
    }
    #[test]
    fn credentials_are_only_in_vault_and_selected_process_env() {
        let dir=tempfile::tempdir().unwrap();
        let home=tempfile::tempdir().unwrap();
        let vault=FakeVault::default();
        for (provider,agent,key,model) in [("openai","codex","OPENAI_API_KEY",None),("anthropic","claude","ANTHROPIC_API_KEY",None),("grok","opencode","XAI_API_KEY",Some("xai/test-model"))] {
            let account=add_with(&vault,dir.path(),home.path(),provider,provider,"test-only-secret",model).unwrap();
            assert!(!std::fs::read_to_string(dir.path().join("accounts.json")).unwrap().contains("test-only-secret"));
            assert!(!serde_json::to_string(&account).unwrap().contains("test-only-secret"));
            let (_,metadata_env)=super::super::resolve_env(dir.path(),home.path(),agent,Some(&account.id)).unwrap();
            assert!(!format!("{metadata_env:?}").contains("test-only-secret"));
            let config_key = match agent { "claude" => "CLAUDE_CONFIG_DIR", "codex" => "CODEX_HOME", _ => "XDG_CONFIG_HOME" };
            assert!(metadata_env.iter().any(|(key, value)| key == config_key && value.contains(&account.id)),
                "MCP must resolve the selected API account before it starts");
            let env=session_env_with(&vault,dir.path(),&account.id,agent).unwrap();
            assert!(env.iter().any(|(k,v)|k==key && v=="test-only-secret"));
            assert_eq!(env.iter().filter(|(k,_)|k.ends_with("API_KEY")).count(),1);
            let argv=launcher_argv(dir.path(),&account.id,agent,agent,Path::new("/fixture/hooks"),None).unwrap();
            assert!(!argv.join(" ").contains("test-only-secret"));
            assert!(session_env_with(&vault,dir.path(),&account.id,"shell").is_err());
            remove_with(&vault,dir.path(),&account.id).unwrap();
            assert!(vault.get(&account.id).is_err());
            assert!(!super::super::list(dir.path(),home.path()).iter().any(|a|a.id==account.id));
        }
    }
    #[cfg(unix)] // The API session launcher uses /bin/sh and is unavailable on Windows.
    #[test]
    fn only_the_child_gets_the_selected_key_and_no_fallback_shell() {
        let vars = vec![("OPENAI_API_KEY".into(), "fixture-api-only".into())];
        let mut child = Command::new("/bin/sh");
        child.args(["-c", "test -n \"$OPENAI_API_KEY\" && test -z \"$ANTHROPIC_API_KEY\" && test -z \"$XAI_API_KEY\""]);
        apply_process_env(&mut child, &vars);
        assert!(child.status().unwrap().success());
        let env: BTreeMap<_,_> = child.get_envs().map(|(k,v)|(k.to_string_lossy().to_string(),v.map(|v|v.to_string_lossy().to_string()))).collect();
        assert_eq!(env.get("OPENAI_API_KEY"),Some(&Some("fixture-api-only".into())));
        assert_eq!(env.get("ANTHROPIC_API_KEY"),Some(&None));
        assert_eq!(env.get("XAI_API_KEY"),Some(&None));
        assert!(!child.get_args().any(|a| a.to_string_lossy().contains("fixture-api-only")));
        let script=crate::agents::launch_api_script("codex","codex",Path::new("/fixture/hooks"),None);
        assert!(!script.contains("; exec "));
        assert!(!script.contains("fixture-api-only"));
    }
    #[test]
    fn api_provider_configuration_never_persists_authentication() {
        let dir=tempfile::tempdir().unwrap();let vault=FakeVault::default();
        let a=add_with(&vault,dir.path(),dir.path(),"openai","Fixture","fixture-api-only",None).unwrap();
        let command=scoped_command(dir.path(),&a.id,"codex").unwrap();
        assert!(command.contains("env_key=\"OPENAI_API_KEY\""));
        assert!(command.contains("cli_auth_credentials_store=\"ephemeral\""));
        assert!(!command.contains("fixture-api-only"));
        let a=add_with(&vault,dir.path(),dir.path(),"grok","Other","fixture-api-only",Some("xai/fixture-model")).unwrap();
        assert_eq!(scoped_command(dir.path(),&a.id,"opencode").unwrap(),"opencode --model 'xai/fixture-model'");
    }
    #[test]
    fn vault_failure_does_not_create_account_and_never_echoes_the_secret() {
        struct Broken;
        impl Keychain for Broken {
            fn put(&self,_:&str,_:&[u8])->Result<(),String>{Err("test-only-secret".into())}
            fn get(&self,_:&str)->Result<Vec<u8>,String>{Err("test-only-secret".into())}
            fn delete(&self,_:&str)->Result<(),String>{Err("test-only-secret".into())}
        }
        let dir=tempfile::tempdir().unwrap();
        let result=add_with(&Broken,dir.path(),dir.path(),"openai","Test","test-only-secret",None);
        assert!(result.unwrap_err().contains("pęku kluczy"));
        assert!(!dir.path().join("accounts.json").exists());
    }
    #[test]
    fn grok_model_is_required_and_api_default_is_resolved_without_fetching_a_key() {
        let dir=tempfile::tempdir().unwrap();let vault=FakeVault::default();
        assert!(add_with(&vault,dir.path(),dir.path(),"grok","Test","test-only",None).is_err());
        assert!(add_with(&vault,dir.path(),dir.path(),"grok","Test","test-only",Some("xai/a; echo unsafe")).is_err());
        let a=add_with(&vault,dir.path(),dir.path(),"grok","Test","test-only",Some("xai/fixture")).unwrap();
        super::super::set_default(dir.path(),&a.id).unwrap();
        let (id,env)=super::super::resolve_env(dir.path(),dir.path(),"opencode",None).unwrap();
        assert_eq!(id,Some(a.id.clone()));
        assert_eq!(env[0],("DESK_API_ACCOUNT".into(),a.id.clone()));
        assert!(env.iter().any(|(key,value)|key=="XDG_CONFIG_HOME" && value.contains(&a.id)));
        assert!(!env.iter().any(|(key,_)|key.ends_with("API_KEY")));
    }
}
