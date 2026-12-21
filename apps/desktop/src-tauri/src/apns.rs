//! Direct Mac -> Apple APNs HTTP/2 client (JWT ES256 via `.p8` Auth Key).
//!
//! Zero cloud relay server: Desk sends a minimal wake payload (alert or PushKit VoIP)
//! directly from the user's Mac to `api.push.apple.com`, while all conversation content
//! and approvals travel strictly over the end-to-end encrypted `iroh` P2P tunnel.

use base64::Engine as _;
use ring::{
    rand::SystemRandom,
    signature::{ECDSA_P256_SHA256_FIXED_SIGNING, EcdsaKeyPair},
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

const CONFIG_FILE: &str = "apns.json";
const KEY_FILE: &str = "apns-key.p8";
const DEFAULT_BUNDLE_ID: &str = "app.desk2.mobile";
const DEFAULT_TEAM_ID: &str = "A2DCXJLSYL";

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApnsConfig {
    #[serde(default = "default_team_id")]
    pub team_id: String,
    #[serde(default)]
    pub key_id: String,
    #[serde(default = "default_bundle_id")]
    pub bundle_id: String,
    #[serde(default)]
    pub sandbox: bool,
    #[serde(default)]
    pub device_token: String,
    #[serde(default)]
    pub voip_token: String,
}

fn default_team_id() -> String {
    DEFAULT_TEAM_ID.into()
}

fn default_bundle_id() -> String {
    DEFAULT_BUNDLE_ID.into()
}

impl Default for ApnsConfig {
    fn default() -> Self {
        Self {
            team_id: default_team_id(),
            key_id: String::new(),
            bundle_id: default_bundle_id(),
            sandbox: false,
            device_token: String::new(),
            voip_token: String::new(),
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApnsStatus {
    pub configured: bool,
    pub has_key: bool,
    pub has_device_token: bool,
    pub has_voip_token: bool,
    pub team_id: String,
    pub key_id: String,
    pub bundle_id: String,
    pub sandbox: bool,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApnsConfigureInput {
    pub team_id: Option<String>,
    pub key_id: Option<String>,
    pub bundle_id: Option<String>,
    pub sandbox: Option<bool>,
    pub device_token: Option<String>,
    pub voip_token: Option<String>,
    /// Local path to Apple's `AuthKey_XXXXXXXXXX.p8` file. Copied with 0600 permissions.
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

fn save_config(support: &Path, cfg: &ApnsConfig) -> Result<(), String> {
    fs::create_dir_all(support).map_err(|e| e.to_string())?;
    let body = serde_json::to_string_pretty(cfg).map_err(|e| e.to_string())?;
    fs::write(config_path(support), body).map_err(|e| e.to_string())
}

pub fn status_in(support: &Path) -> ApnsStatus {
    let cfg = load_config(support);
    let has_key = key_path(support).is_file();
    let has_device_token = is_hex_token(&cfg.device_token);
    let has_voip_token = is_hex_token(&cfg.voip_token);
    let configured = has_key
        && !cfg.team_id.trim().is_empty()
        && !cfg.key_id.trim().is_empty()
        && !cfg.bundle_id.trim().is_empty()
        && (has_device_token || has_voip_token);
    ApnsStatus {
        configured,
        has_key,
        has_device_token,
        has_voip_token,
        team_id: cfg.team_id,
        key_id: cfg.key_id,
        bundle_id: cfg.bundle_id,
        sandbox: cfg.sandbox,
    }
}

fn is_hex_token(raw: &str) -> bool {
    let t = raw.trim();
    t.len() >= 32 && t.len() <= 256 && t.bytes().all(|b| b.is_ascii_hexdigit())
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

pub fn voip_topic(bundle_id: &str) -> String {
    let b = bundle_id.trim();
    if b.ends_with(".voip") {
        b.to_string()
    } else {
        format!("{b}.voip")
    }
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
        .timeout(Duration::from_secs(12))
        .build()
        .map_err(|e| format!("Nie można utworzyć klienta HTTP/2 APNs: {e}"))
}

async fn post_apns(
    support: &Path,
    token: &str,
    push_type: &str,
    topic: &str,
    expiration_sec: Option<u64>,
    payload: serde_json::Value,
) -> Result<(), String> {
    if !is_hex_token(token) {
        return Err("Brak poprawnego tokenu urządzenia iPhone.".into());
    }
    let cfg = load_config(support);
    if cfg.team_id.trim().is_empty() || cfg.key_id.trim().is_empty() {
        return Err("Skonfiguruj Team ID i Key ID dla Apple APNs.".into());
    }
    let pem = fs::read_to_string(key_path(support))
        .map_err(|_| "Brak klucza APNs (.p8). Wskaż plik AuthKey_*.p8 w ustawieniach.".to_string())?;
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    let jwt = sign_apns_jwt(&pem, &cfg.team_id, &cfg.key_id, now)?;
    let url = endpoint_url(cfg.sandbox, token);
    let client = build_h2_client()?;

    let mut req = client
        .post(&url)
        .header("authorization", format!("bearer {jwt}"))
        .header("apns-push-type", push_type)
        .header("apns-topic", topic)
        .header("apns-priority", "10")
        .header("content-type", "application/json")
        .body(payload.to_string());
    if let Some(exp) = expiration_sec {
        req = req.header("apns-expiration", exp.to_string());
    }

    let resp = req
        .send()
        .await
        .map_err(|e| format!("Połączenie z Apple APNs nie powiodło się: {e}"))?;
    let status = resp.status();
    if status.is_success() {
        return Ok(());
    }
    let body = resp.text().await.unwrap_or_default();
    Err(format!("Apple APNs odrzuciło push ({status}): {body}"))
}

pub async fn send_alert(support: &Path, title: &str, body: &str) -> Result<(), String> {
    let cfg = load_config(support);
    let payload = json!({
        "aps": {
            "alert": {
                "title": title.chars().take(120).collect::<String>(),
                "body": body.chars().take(240).collect::<String>(),
            },
            "sound": "default",
            "interruption-level": "time-sensitive"
        }
    });
    post_apns(support, &cfg.device_token, "alert", &cfg.bundle_id, None, payload).await
}

pub async fn send_voip_call(
    support: &Path,
    ring_id: &str,
    title: &str,
    reason: &str,
) -> Result<(), String> {
    let cfg = load_config(support);
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    let payload = json!({
        "ringId": ring_id,
        "title": title.chars().take(120).collect::<String>(),
        "body": reason.chars().take(240).collect::<String>(),
    });
    if is_hex_token(&cfg.voip_token) {
        let topic = voip_topic(&cfg.bundle_id);
        post_apns(support, &cfg.voip_token, "voip", &topic, Some(now + 60), payload).await
    } else if is_hex_token(&cfg.device_token) {
        send_alert(support, title, reason).await
    } else {
        Ok(())
    }
}

/// Fire-and-forget APNs wake push when an agent rings the user on macOS.
pub fn notify_incoming_call_async(ring_id: String, title: String, reason: String) {
    let support = crate::env::support_dir();
    let st = status_in(&support);
    if !st.configured {
        return;
    }
    tauri::async_runtime::spawn(async move {
        let _ = send_voip_call(&support, &ring_id, &title, &reason).await;
    });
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
    let support = crate::env::support_dir();
    let mut cfg = load_config(&support);
    if let Some(team) = input.team_id {
        cfg.team_id = team.trim().to_string();
    }
    if let Some(kid) = input.key_id {
        cfg.key_id = kid.trim().to_string();
    }
    if let Some(bundle) = input.bundle_id {
        let trimmed = bundle.trim();
        if !trimmed.is_empty() {
            cfg.bundle_id = trimmed.to_string();
        }
    }
    if let Some(sandbox) = input.sandbox {
        cfg.sandbox = sandbox;
    }
    if let Some(tok) = input.device_token {
        cfg.device_token = tok.trim().to_string();
    }
    if let Some(vtok) = input.voip_token {
        cfg.voip_token = vtok.trim().to_string();
    }
    if let Some(p8_src) = input.p8_path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let pem = fs::read_to_string(p8_src)
            .map_err(|e| format!("Nie można odczytać pliku .p8: {e}"))?;
        // Validate the key parses as a real ES256 PKCS#8 private key before saving.
        let _ = sign_apns_jwt(&pem, "TESTTEAMID", "TESTKEYID1", 1_700_000_000)?;
        fs::create_dir_all(&support).map_err(|e| e.to_string())?;
        let dst = key_path(&support);
        fs::write(&dst, pem.as_bytes()).map_err(|e| e.to_string())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&dst, fs::Permissions::from_mode(0o600));
        }
    }
    save_config(&support, &cfg)?;
    Ok(status_in(&support))
}

#[tauri::command]
pub async fn apns_test(
    lock: tauri::State<'_, crate::lock::Lock>,
    voip: Option<bool>,
) -> Result<(), String> {
    crate::unlocked(&lock)?;
    let support = crate::env::support_dir();
    if voip.unwrap_or(false) {
        send_voip_call(&support, "test-ring", "Desk 2", "Testowe połączenie CallKit").await
    } else {
        send_alert(&support, "Desk 2", "Testowe powiadomienie Apple APNs działa!").await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ring::signature::{ECDSA_P256_SHA256_FIXED, KeyPair, UnparsedPublicKey};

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
    fn builds_production_and_sandbox_endpoints_and_voip_topic() {
        assert_eq!(
            endpoint_url(false, "deadbeef"),
            "https://api.push.apple.com/3/device/deadbeef"
        );
        assert_eq!(
            endpoint_url(true, "deadbeef"),
            "https://api.sandbox.push.apple.com/3/device/deadbeef"
        );
        assert_eq!(voip_topic("app.desk2.mobile"), "app.desk2.mobile.voip");
        assert_eq!(voip_topic("app.desk2.mobile.voip"), "app.desk2.mobile.voip");
    }

    #[test]
    fn status_never_exposes_private_key_and_detects_ready_state() {
        let tmp = tempfile::tempdir().unwrap();
        let initial = status_in(tmp.path());
        assert!(!initial.configured);
        assert!(!initial.has_key);

        fs::write(key_path(tmp.path()), b"dummy").unwrap();
        save_config(
            tmp.path(),
            &ApnsConfig {
                team_id: "A2DCXJLSYL".into(),
                key_id: "KEY1234567".into(),
                bundle_id: "app.desk2.mobile".into(),
                sandbox: false,
                device_token: String::new(),
                voip_token: "a".repeat(64),
            },
        )
        .unwrap();

        let ready = status_in(tmp.path());
        assert!(ready.configured);
        assert!(ready.has_key);
        assert!(ready.has_voip_token);
        let serialized = serde_json::to_string(&ready).unwrap();
        assert!(!serialized.contains("dummy"));
    }
}
