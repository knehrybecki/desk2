//! Notifications for the iPhone: straight from this computer to Apple (APNs, HTTP/2, `.p8` key).
//!
//! This is the way with a key of one's own. Without it they go through `push_server.rs`. Apple gets only a generic text; what an agent
//! asks or writes goes over the paired, encrypted iroh connection when the app opens.

use base64::Engine as _;
use ring::{
    rand::SystemRandom,
    signature::{ECDSA_P256_SHA256_FIXED_SIGNING, EcdsaKeyPair},
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

const CONFIG_FILE: &str = "apns.json";
const KEY_FILE: &str = "apns-key.p8";
const DEFAULT_BUNDLE_ID: &str = "app.desk2.mobile";
const DEFAULT_TEAM_ID: &str = "A2DCXJLSYL";
/// Apple refuses a signature older than an hour and one renewed more often than every 20 minutes.
const JWT_REUSE_SECS: u64 = 50 * 60;
/// A real key file has about 260 bytes.
const MAX_KEY_BYTES: u64 = 16 * 1024;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ApnsConfig {
    pub team_id: String,
    pub key_id: String,
    pub bundle_id: String,
}

impl Default for ApnsConfig {
    fn default() -> Self {
        Self {
            team_id: DEFAULT_TEAM_ID.into(),
            key_id: String::new(),
            bundle_id: DEFAULT_BUNDLE_ID.into(),
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApnsStatus {
    /// A key is saved together with everything needed to sign with it.
    pub configured: bool,
    pub team_id: String,
    pub key_id: String,
    pub bundle_id: String,
    /// There is a shared server, so iPhones are reached without a key too.
    pub server: bool,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ApnsConfigureInput {
    pub team_id: Option<String>,
    /// Without it the id comes from the name of the file: `AuthKey_<id>.p8`.
    pub key_id: Option<String>,
    pub bundle_id: Option<String>,
    /// Path to Apple's `.p8` file. Desk keeps its own copy, readable only by this user.
    pub p8_path: Option<String>,
}

fn config_path(support: &Path) -> PathBuf {
    support.join(CONFIG_FILE)
}

fn key_path(support: &Path) -> PathBuf {
    support.join(KEY_FILE)
}

pub fn load_config(support: &Path) -> ApnsConfig {
    fs::read_to_string(config_path(support))
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

/// Atomic and private (0600 on Unix) from the first byte.
fn write_private(path: &Path, body: &[u8]) -> Result<(), String> {
    let dir = path.parent().ok_or("Brak katalogu ustawień.")?;
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
    tmp.write_all(body).map_err(|e| e.to_string())?;
    tmp.persist(path).map_err(|e| e.to_string())?;
    Ok(())
}

pub fn status_in(support: &Path) -> ApnsStatus {
    let cfg = load_config(support);
    let complete = [&cfg.team_id, &cfg.key_id, &cfg.bundle_id].iter().all(|v| !v.trim().is_empty());
    ApnsStatus {
        configured: complete && key_path(support).is_file(),
        team_id: cfg.team_id,
        key_id: cfg.key_id,
        bundle_id: cfg.bundle_id,
        server: !crate::push_server::address().is_empty(),
    }
}

/// An id from Apple (key or team): ten letters and digits.
fn apple_id(raw: &str) -> Option<String> {
    let id = raw.trim();
    (id.len() == 10 && id.bytes().all(|b| b.is_ascii_alphanumeric())).then(|| id.to_ascii_uppercase())
}

/// `AuthKey_ABC1234567.p8`, also as `AuthKey_ABC1234567 (1).p8` when downloaded twice.
fn key_id_from_name(path: &Path) -> Option<String> {
    let rest = path.file_name()?.to_str()?.strip_prefix("AuthKey_")?;
    apple_id(rest.get(..10)?)
}

pub fn configure_in(support: &Path, input: ApnsConfigureInput) -> Result<ApnsStatus, String> {
    let given = |v: Option<String>| v.map(|v| v.trim().to_string()).filter(|v| !v.is_empty());
    let mut cfg = load_config(support);
    if let Some(team) = given(input.team_id) {
        cfg.team_id = apple_id(&team).ok_or("Team ID ma 10 liter i cyfr.")?;
    }
    if let Some(bundle) = given(input.bundle_id) {
        cfg.bundle_id = bundle;
    }
    let key_id = given(input.key_id);
    if let Some(id) = &key_id {
        cfg.key_id = apple_id(id).ok_or("Key ID ma 10 liter i cyfr.")?;
    }
    if let Some(source) = given(input.p8_path) {
        let source = Path::new(&source);
        if key_id.is_none() {
            cfg.key_id = key_id_from_name(source).ok_or("KEY_ID")?;
        }
        if fs::metadata(source).map_err(|e| format!("Nie można odczytać pliku .p8: {e}"))?.len() > MAX_KEY_BYTES {
            return Err("To nie jest plik klucza .p8.".into());
        }
        let pem = fs::read_to_string(source).map_err(|e| format!("Nie można odczytać pliku .p8: {e}"))?;
        // Nothing is saved unless it really signs.
        sign_apns_jwt(&pem, &cfg.team_id, &cfg.key_id, 0)?;
        write_private(&key_path(support), pem.as_bytes())?;
    }
    write_private(&config_path(support), &serde_json::to_vec_pretty(&cfg).map_err(|e| e.to_string())?)?;
    Ok(status_in(support))
}

/// Takes the own key out of Desk; Apple still has it. With a shared server that one sends from now on.
pub fn remove_in(support: &Path) -> Result<ApnsStatus, String> {
    // The key goes first: whatever fails later, the secret is gone.
    for path in [key_path(support), config_path(support)] {
        match fs::remove_file(&path) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(format!("Nie można usunąć klucza Apple: {e}")),
            _ => {}
        }
    }
    *JWT.lock().unwrap_or_else(|e| e.into_inner()) = None;
    Ok(status_in(support))
}

pub fn is_device_token(t: &str) -> bool {
    (32..=256).contains(&t.len()) && t.bytes().all(|b| b.is_ascii_hexdigit())
}

pub fn parse_p8_pem(pem: &str) -> Result<Vec<u8>, String> {
    let b64: String = pem
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with("-----"))
        .collect();
    if b64.is_empty() {
        return Err("Plik klucza APNs (.p8) jest pusty.".into());
    }
    base64::engine::general_purpose::STANDARD
        .decode(b64)
        .map_err(|e| format!("Nieprawidłowy format PEM w pliku .p8: {e}"))
}

pub fn sign_apns_jwt(
    p8_pem: &str,
    team_id: &str,
    key_id: &str,
    issued_at_sec: u64,
) -> Result<String, String> {
    let der = parse_p8_pem(p8_pem)?;
    let rng = SystemRandom::new();
    let pair = EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &der, &rng)
        .map_err(|_| "Nieprawidłowy klucz prywatny ES256 (.p8) dla APNs.".to_string())?;

    let header = json!({ "alg": "ES256", "kid": key_id.trim() }).to_string();
    let claims = json!({ "iss": team_id.trim(), "iat": issued_at_sec }).to_string();
    let enc = base64::engine::general_purpose::URL_SAFE_NO_PAD;
    let signing_input = format!(
        "{}.{}",
        enc.encode(header.as_bytes()),
        enc.encode(claims.as_bytes())
    );
    let sig = pair
        .sign(&rng, signing_input.as_bytes())
        .map_err(|_| "Nie udało się podpisać tokenu JWT dla APNs.".to_string())?;
    Ok(format!("{signing_input}.{}", enc.encode(sig.as_ref())))
}

pub fn endpoint_url(sandbox: bool, token: &str) -> String {
    let host = if sandbox {
        "api.sandbox.push.apple.com"
    } else {
        "api.push.apple.com"
    };
    format!("https://{host}/3/device/{}", token.trim())
}

fn build_h2_client() -> Result<reqwest::Client, String> {
    let roots = rustls::RootCertStore {
        roots: webpki_roots::TLS_SERVER_ROOTS.to_vec(),
    };
    let mut tls = rustls::ClientConfig::builder_with_provider(Arc::new(
        rustls::crypto::ring::default_provider(),
    ))
    .with_safe_default_protocol_versions()
    .map_err(|_| "Nie można skonfigurować TLS dla APNs.".to_string())?
    .with_root_certificates(roots)
    .with_no_client_auth();
    tls.alpn_protocols = vec![b"h2".to_vec()];

    reqwest::Client::builder()
        .https_only(true)
        .tls_backend_preconfigured(tls)
        .http2_prior_knowledge()
        .timeout(Duration::from_secs(6))
        .build()
        .map_err(|e| format!("Nie można utworzyć klienta HTTP/2 APNs: {e}"))
}

/// The signature in use: what it was made from, when, and the text itself.
type Signature = (String, u64, String);
static JWT: Mutex<Option<Signature>> = Mutex::new(None);

/// One signature serves every notification for `JWT_REUSE_SECS`.
fn cached_jwt(slot: &Mutex<Option<Signature>>, pem: &str, cfg: &ApnsConfig, now: u64) -> Result<String, String> {
    let from = format!("{}|{}|{pem}", cfg.team_id, cfg.key_id);
    let mut slot = slot.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((of, at, jwt)) = slot.as_ref()
        && *of == from
        && (*at..*at + JWT_REUSE_SECS).contains(&now)
    {
        return Ok(jwt.clone());
    }
    let jwt = sign_apns_jwt(pem, &cfg.team_id, &cfg.key_id, now)?;
    *slot = Some((from, now, jwt.clone()));
    Ok(jwt)
}

/// One generic notification for one iPhone.
#[derive(Clone, Debug, PartialEq)]
pub struct Alert {
    pub token: String,
    /// Where this token worked last: a build from Xcode uses Apple's test server.
    pub sandbox: bool,
    pub text: String,
    /// The shared server makes the text itself, from these two.
    pub kind: &'static str,
    pub english: bool,
    /// The right to send through that server.
    pub key: Option<String>,
    /// Opaque inbox reference, usable only with a paired computer's tag through the relay.
    pub reply: Option<String>,
    /// A newer notification with the same id replaces the one on the screen.
    pub group: &'static str,
    pub expires_at: u64,
}

#[derive(Clone, Debug, PartialEq)]
pub enum AlertError {
    /// No key has been added in Desk.
    NoKey,
    /// Apple no longer knows this token: the app is gone or got a new one.
    Gone,
    /// Another try would end the same way until the phone does something.
    Refused(&'static str),
    /// Worth another try later; the code is for the screen.
    Failed(String),
}

#[derive(Debug, PartialEq)]
enum Verdict {
    Accepted,
    OtherServer,
    OtherServerForKey,
    Gone,
    Refused(String),
}

fn verdict(status: u16, body: &str) -> Verdict {
    if status == 200 {
        return Verdict::Accepted;
    }
    let reason = serde_json::from_str::<serde_json::Value>(body)
        .ok()
        .and_then(|v| v["reason"].as_str().map(str::to_string))
        .filter(|r| !r.is_empty() && r.len() <= 64 && r.bytes().all(|b| b.is_ascii_alphanumeric()));
    match (status, reason.as_deref()) {
        (410, _) => Verdict::Gone,
        (_, Some("BadDeviceToken")) => Verdict::OtherServer,
        (_, Some("BadEnvironmentKeyIdInToken")) => Verdict::OtherServerForKey,
        (_, Some(r)) => Verdict::Refused(format!("APPLE_{r}")),
        _ => Verdict::Refused(format!("APPLE_{status}")),
    }
}

/// Tries the server where the token worked last, then the other one. Says which one took it.
fn try_servers(sandbox: bool, mut post: impl FnMut(bool) -> Result<Verdict, String>) -> Result<bool, AlertError> {
    let mut wrong_key = false;
    for server in [sandbox, !sandbox] {
        match post(server).map_err(AlertError::Failed)? {
            Verdict::Accepted => return Ok(server),
            Verdict::Gone => return Err(AlertError::Gone),
            Verdict::Refused(code) => return Err(AlertError::Failed(code)),
            Verdict::OtherServer => {}
            Verdict::OtherServerForKey => wrong_key = true,
        }
    }
    // A key for one server only says nothing about the token.
    Err(if wrong_key { AlertError::Failed("APPLE_BadEnvironmentKeyIdInToken".into()) } else { AlertError::Gone })
}

fn payload(text: &str) -> serde_json::Value {
    json!({
        "aps": {
            "alert": { "title": "Desk", "body": text },
            "sound": "default",
            "interruption-level": "time-sensitive"
        },
        // expo-notifications hands the app only this part.
        "body": { "kind": "desk_push" }
    })
}

/// Blocks for the answer from Apple. Returns the server that took it (`true`: the test one).
pub fn send_alert(support: &Path, alert: &Alert) -> Result<bool, AlertError> {
    let cfg = load_config(support);
    if !status_in(support).configured {
        return Err(AlertError::NoKey);
    }
    let pem = fs::read_to_string(key_path(support)).map_err(|_| AlertError::NoKey)?;
    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs();
    let jwt = cached_jwt(&JWT, &pem, &cfg, now).map_err(|_| AlertError::Failed("APPLE_KEY_FILE".into()))?;
    let client = build_h2_client().map_err(|_| AlertError::Failed("APPLE_TLS".into()))?;
    let body = payload(&alert.text).to_string();
    try_servers(alert.sandbox, |sandbox| {
        let request = client
            .post(endpoint_url(sandbox, &alert.token))
            .header("authorization", format!("bearer {jwt}"))
            .header("apns-push-type", "alert")
            .header("apns-topic", cfg.bundle_id.trim())
            .header("apns-priority", "10")
            .header("apns-collapse-id", alert.group)
            .header("apns-expiration", alert.expires_at.to_string())
            .header("content-type", "application/json")
            .body(body.clone());
        let answer = async {
            let response = request.send().await.map_err(|_| "APPLE_NETWORK".to_string())?;
            let status = response.status().as_u16();
            Ok(verdict(status, &response.text().await.unwrap_or_default()))
        };
        // The caller may already be on a runtime thread, where blocking is not allowed.
        std::thread::scope(|s| s.spawn(|| tauri::async_runtime::block_on(answer)).join())
            .unwrap_or_else(|_| Err("APPLE_NETWORK".into()))
    })
}

#[tauri::command]
pub fn apns_status(lock: tauri::State<'_, crate::lock::Lock>) -> Result<ApnsStatus, String> {
    crate::unlocked(&lock)?;
    Ok(status_in(&crate::env::support_dir()))
}

#[tauri::command]
pub fn apns_configure(
    lock: tauri::State<'_, crate::lock::Lock>,
    input: ApnsConfigureInput,
) -> Result<ApnsStatus, String> {
    crate::unlocked(&lock)?;
    configure_in(&crate::env::support_dir(), input)
}

#[tauri::command]
pub fn apns_remove(lock: tauri::State<'_, crate::lock::Lock>) -> Result<ApnsStatus, String> {
    crate::unlocked(&lock)?;
    remove_in(&crate::env::support_dir())
}

#[cfg(test)]
mod tests {
    use super::*;
    use ring::signature::{ECDSA_P256_SHA256_FIXED, KeyPair, UnparsedPublicKey};

    fn key_file() -> String {
        let pkcs8 = EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &SystemRandom::new()).unwrap();
        let b64 = base64::engine::general_purpose::STANDARD.encode(pkcs8.as_ref());
        format!("-----BEGIN PRIVATE KEY-----\n{b64}\n-----END PRIVATE KEY-----\n")
    }

    #[test]
    fn signs_and_verifies_real_es256_apns_jwt_from_p8_pem() {
        let rng = SystemRandom::new();
        let pkcs8 = EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &rng).unwrap();
        let b64 = base64::engine::general_purpose::STANDARD.encode(pkcs8.as_ref());
        let pem = format!("-----BEGIN PRIVATE KEY-----\n{b64}\n-----END PRIVATE KEY-----\n");

        let jwt = sign_apns_jwt(&pem, "A2DCXJLSYL", "ABC1234567", 1_797_869_000).unwrap();
        let parts: Vec<&str> = jwt.split('.').collect();
        assert_eq!(parts.len(), 3);

        let dec = base64::engine::general_purpose::URL_SAFE_NO_PAD;
        let header: serde_json::Value = serde_json::from_slice(&dec.decode(parts[0]).unwrap()).unwrap();
        let claims: serde_json::Value = serde_json::from_slice(&dec.decode(parts[1]).unwrap()).unwrap();
        assert_eq!(header, json!({ "alg": "ES256", "kid": "ABC1234567" }));
        assert_eq!(claims, json!({ "iss": "A2DCXJLSYL", "iat": 1_797_869_000 }));

        let sig = dec.decode(parts[2]).unwrap();
        assert_eq!(sig.len(), 64);

        let pair = EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, pkcs8.as_ref(), &rng).unwrap();
        let pub_key = UnparsedPublicKey::new(&ECDSA_P256_SHA256_FIXED, pair.public_key().as_ref());
        pub_key
            .verify(format!("{}.{}", parts[0], parts[1]).as_bytes(), &sig)
            .unwrap();
    }

    #[test]
    fn a_picked_key_file_is_all_the_setup() {
        let (downloads, support) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        assert!(!status_in(support.path()).configured);
        let file = downloads.path().join("AuthKey_ABC1234567.p8");
        let pem = key_file();
        fs::write(&file, &pem).unwrap();
        let pick = |path: &Path| ApnsConfigureInput { p8_path: Some(path.display().to_string()), ..Default::default() };
        let ready = configure_in(support.path(), pick(&file)).unwrap();
        assert!(ready.configured);
        assert_eq!((ready.key_id.as_str(), ready.bundle_id.as_str()), ("ABC1234567", DEFAULT_BUNDLE_ID));
        assert!(!serde_json::to_string(&ready).unwrap().contains(pem.lines().nth(1).unwrap()));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(key_path(support.path())).unwrap().permissions().mode() & 0o777, 0o600);
        }

        // A renamed file needs the id by hand; a wrong file changes nothing.
        let renamed = downloads.path().join("klucz.p8");
        fs::write(&renamed, key_file()).unwrap();
        assert_eq!(configure_in(support.path(), pick(&renamed)).unwrap_err(), "KEY_ID");
        let wrong = downloads.path().join("AuthKey_ZZZ1234567.p8");
        fs::write(&wrong, "hello").unwrap();
        assert!(configure_in(support.path(), pick(&wrong)).is_err());
        assert_eq!(status_in(support.path()).key_id, "ABC1234567");
        assert_eq!(fs::read_to_string(key_path(support.path())).unwrap(), pem);
        assert_eq!(key_id_from_name(Path::new("/x/AuthKey_abc1234567 (1).p8")).as_deref(), Some("ABC1234567"));
    }

    #[test]
    fn a_removed_key_leaves_nothing_behind() {
        let support = tempfile::tempdir().unwrap();
        let other = support.path().join("remote-push.json");
        fs::write(&other, "{}").unwrap();
        fs::write(key_path(support.path()), key_file()).unwrap();
        fs::write(config_path(support.path()), r#"{"keyId":"ABC1234567"}"#).unwrap();
        assert!(status_in(support.path()).configured);
        let left = remove_in(support.path()).unwrap();
        assert!(!left.configured && left.key_id.is_empty());
        assert!(!key_path(support.path()).exists() && !config_path(support.path()).exists() && other.exists());
        // Without a key there is nothing to remove, and that is fine.
        assert!(remove_in(support.path()).is_ok());
    }

    #[test]
    fn a_signature_is_kept_as_long_as_apple_wants() {
        let slot = Mutex::new(None);
        let (pem, cfg) = (key_file(), ApnsConfig { key_id: "ABC1234567".into(), ..Default::default() });
        let first = cached_jwt(&slot, &pem, &cfg, 1000).unwrap();
        assert_eq!(cached_jwt(&slot, &pem, &cfg, 1000 + 49 * 60).unwrap(), first);
        assert_ne!(cached_jwt(&slot, &pem, &cfg, 1000 + 51 * 60).unwrap(), first);
        // Another key does not wait for the old signature to end.
        let other = ApnsConfig { key_id: "ZZZ1234567".into(), ..Default::default() };
        let second = cached_jwt(&slot, &pem, &cfg, 9000).unwrap();
        assert_ne!(cached_jwt(&slot, &pem, &other, 9001).unwrap(), second);
    }

    #[test]
    fn finds_the_server_of_the_token() {
        let bad = r#"{"reason":"BadDeviceToken"}"#;
        assert_eq!(try_servers(false, |test| Ok(if test { verdict(200, "") } else { verdict(400, bad) })), Ok(true));
        assert_eq!(try_servers(true, |_| Ok(verdict(200, ""))), Ok(true));
        assert_eq!(try_servers(false, |_| Ok(verdict(400, bad))), Err(AlertError::Gone));
        assert_eq!(try_servers(false, |_| Ok(verdict(410, r#"{"reason":"Unregistered"}"#))), Err(AlertError::Gone));
        // A key for the test server only: the phone must stay registered.
        let key = r#"{"reason":"BadEnvironmentKeyIdInToken"}"#;
        assert_eq!(
            try_servers(false, |test| Ok(verdict(if test { 400 } else { 403 }, if test { bad } else { key }))),
            Err(AlertError::Failed("APPLE_BadEnvironmentKeyIdInToken".into()))
        );
        assert_eq!(verdict(403, r#"{"reason":"InvalidProviderToken"}"#), Verdict::Refused("APPLE_InvalidProviderToken".into()));
        assert_eq!(verdict(503, "<html>"), Verdict::Refused("APPLE_503".into()));
        assert_eq!(endpoint_url(false, "ab"), "https://api.push.apple.com/3/device/ab");
        assert_eq!(endpoint_url(true, "ab"), "https://api.sandbox.push.apple.com/3/device/ab");
    }

    /// Asks the real Apple with a made-up key: `cargo test --lib apple_answers -- --ignored`.
    #[test]
    #[ignore = "needs the network"]
    fn apple_answers_over_the_real_connection() {
        let support = tempfile::tempdir().unwrap();
        fs::write(key_path(support.path()), key_file()).unwrap();
        fs::write(config_path(support.path()), r#"{"teamId":"TESTTEAM01","keyId":"TESTKEY001"}"#).unwrap();
        let alert = Alert { token: "a".repeat(64), sandbox: false, text: "x".into(), kind: "test", english: false, key: None, reply: None, group: "desk-test", expires_at: 0 };
        // Also from a runtime thread, as the command does.
        let sent = tauri::async_runtime::block_on(async { send_alert(support.path(), &alert) });
        assert_eq!(sent, Err(AlertError::Failed("APPLE_InvalidProviderToken".into())));
    }

    #[test]
    fn sends_nothing_without_a_key() {
        let support = tempfile::tempdir().unwrap();
        let alert = Alert { token: "a".repeat(64), sandbox: false, text: "x".into(), kind: "test", english: false, key: None, reply: None, group: "desk-test", expires_at: 0 };
        assert_eq!(send_alert(support.path(), &alert), Err(AlertError::NoKey));
    }
}
