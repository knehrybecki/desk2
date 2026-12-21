//! Text-only provider protocols. No model tools, cookies, file uploads or arbitrary endpoints.
use super::control::RequestControl;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::sync::Arc;
use std::time::Duration;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    Openai,
    Anthropic,
    Gemini,
    Grok,
}

#[derive(Clone, Debug)]
pub struct Reply {
    pub text: String,
    pub input: u64,
    pub output: u64,
}

pub fn valid_model(model: &str) -> bool {
    !model.is_empty()
        && model.len() <= 150
        && model.as_bytes()[0].is_ascii_alphanumeric()
        && model
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._:-".contains(&c))
}

pub fn request(
    provider: Provider,
    model: &str,
    prompt: &str,
    max_output: u32,
) -> Result<(String, Value), String> {
    if !valid_model(model)
        || prompt.trim().is_empty()
        || prompt.len() > 128 * 1024
        || !(1..=32768).contains(&max_output)
    {
        return Err("Nieprawidłowy model, polecenie lub limit odpowiedzi.".into());
    }
    let out = match provider {
        Provider::Openai => (
            "https://api.openai.com/v1/responses".into(),
            json!({"model":model,"input":prompt,"store":false,"tools":[],"max_output_tokens":max_output}),
        ),
        Provider::Anthropic => (
            "https://api.anthropic.com/v1/messages".into(),
            json!({"model":model,"messages":[{"role":"user","content":prompt}],"max_tokens":max_output}),
        ),
        Provider::Gemini => (
            format!(
                "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
            ),
            json!({"contents":[{"role":"user","parts":[{"text":prompt}]}],"generationConfig":{"maxOutputTokens":max_output}}),
        ),
        Provider::Grok => (
            "https://api.x.ai/v1/chat/completions".into(),
            json!({"model":model,"messages":[{"role":"user","content":prompt}],"max_tokens":max_output,"stream":false}),
        ),
    };
    Ok(out)
}

fn texts(value: &Value, kind: &str) -> String {
    value
        .as_array()
        .into_iter()
        .flatten()
        .filter(|part| part["type"] == kind)
        .filter_map(|part| part["text"].as_str())
        .collect::<Vec<_>>()
        .join("\n")
}
fn count(value: &Value) -> Result<u64, String> {
    value
        .as_u64()
        .ok_or("Brak rozliczenia tokenów. Rezerwacja kosztu pozostaje do sprawdzenia.".into())
}
pub fn parse(provider: Provider, value: &Value) -> Result<Reply, String> {
    let (text, input, output) = match provider {
        Provider::Openai => {
            let text = value["output"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|item| item["type"] == "message")
                .map(|item| texts(&item["content"], "output_text"))
                .collect::<Vec<_>>()
                .join("\n");
            (
                text,
                count(&value["usage"]["input_tokens"])?,
                count(&value["usage"]["output_tokens"])?,
            )
        }
        Provider::Anthropic => (
            texts(&value["content"], "text"),
            count(&value["usage"]["input_tokens"])?
                + value["usage"]["cache_read_input_tokens"]
                    .as_u64()
                    .unwrap_or(0)
                + value["usage"]["cache_creation_input_tokens"]
                    .as_u64()
                    .unwrap_or(0),
            count(&value["usage"]["output_tokens"])?,
        ),
        Provider::Gemini => {
            let text = value["candidates"][0]["content"]["parts"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|p| p["thought"] != true)
                .filter_map(|p| p["text"].as_str())
                .collect::<Vec<_>>()
                .join("\n");
            (
                text,
                count(&value["usageMetadata"]["promptTokenCount"])?,
                count(&value["usageMetadata"]["candidatesTokenCount"])?
                    + value["usageMetadata"]["thoughtsTokenCount"]
                        .as_u64()
                        .unwrap_or(0),
            )
        }
        Provider::Grok => (
            value["choices"][0]["message"]["content"]
                .as_str()
                .unwrap_or("")
                .into(),
            count(&value["usage"]["prompt_tokens"])?,
            count(&value["usage"]["completion_tokens"])?,
        ),
    };
    if text.trim().is_empty() {
        return Err("Dostawca nie zwrócił odpowiedzi tekstowej (odmowa lub błąd).".into());
    }
    Ok(Reply {
        text,
        input,
        output,
    })
}

pub(super) trait Transport {
    fn send(
        &self,
        provider: Provider,
        model: &str,
        prompt: &str,
        max_output: u32,
        key: &str,
        control: &RequestControl,
    ) -> Result<Reply, String>;
}

pub(super) struct Http;
impl Transport for Http {
    fn send(
        &self,
        provider: Provider,
        model: &str,
        prompt: &str,
        max_output: u32,
        key: &str,
        control: &RequestControl,
    ) -> Result<Reply, String> {
        use reqwest::header::{CONNECTION, CONTENT_TYPE, HeaderValue};
        const MAX_RESPONSE: usize = 2 * 1024 * 1024;
        control.check()?;
        let (url, body) = request(provider, model, prompt, max_output)?;
        if key.is_empty() || key.bytes().any(|b| b.is_ascii_control()) {
            return Err("Nieprawidłowy klucz API.".into());
        }
        let (header, value) = match provider {
            Provider::Anthropic => ("x-api-key", key.to_owned()),
            Provider::Gemini => ("x-goog-api-key", key.to_owned()),
            _ => ("authorization", format!("Bearer {key}")),
        };
        let mut secret = HeaderValue::from_str(&value).map_err(|_| "Nieprawidłowy klucz API.")?;
        secret.set_sensitive(true);
        // Keep TLS verification local to this client and use the same public
        // trust roots as before. Do not change the process-global crypto provider.
        let mut roots = rustls::RootCertStore::empty();
        roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
        // ring has no post-quantum key exchange; the API endpoints accept classic TLS 1.2/1.3.
        #[allow(deprecated)]
        let crypto = rustls::crypto::ring::default_provider();
        let tls = rustls::ClientConfig::builder_with_provider(Arc::new(crypto))
        .with_safe_default_protocol_versions()
        .map_err(|_| "Nie można skonfigurować TLS dla API.")?
        .with_root_certificates(roots)
        .with_no_client_auth();

        // This is a synchronous boundary only for the existing workflow/scheduler
        // workers. The isolated runtime owns the connection, not a blocking IO thread.
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|_| "Nie można uruchomić klienta API.")?;
        let result = rt.block_on(async {
            let client = reqwest::Client::builder()
                .https_only(true)
                .tls_backend_preconfigured(tls)
                .no_proxy()
                .http1_only()
                .pool_max_idle_per_host(0)
                .redirect(reqwest::redirect::Policy::none())
                .retry(reqwest::retry::never())
                .timeout(Duration::from_secs(120))
                .build()
                .map_err(|_| "Nie można skonfigurować klienta API.")?;
            let mut req = client
                .post(url)
                .header(CONTENT_TYPE, "application/json")
                .header(CONNECTION, "close")
                .header(header, secret)
                .body(body.to_string());
            if provider == Provider::Anthropic {
                req = req.header("anthropic-version", "2023-06-01");
            }
            // Cancellation covers connection, upload, and response body. There
            // are no redirect, retry, or detached send paths outside this future.
            let bytes = control.send_once(async {
                let mut response = req.send().await.map_err(|_| {
                    "API: błąd sieci lub limit czasu. Rezerwacja kosztu pozostaje do sprawdzenia."
                })?;
                let status = response.status();
                if !status.is_success() {
                    return Err(format!(
                        "API: HTTP {}. Sprawdź konto lub limit; automatyczne ponowienie jest wyłączone.",
                        status.as_u16()
                    ));
                }
                let mut bytes = Vec::new();
                while let Some(chunk) = response.chunk().await.map_err(|_| "Nie można odczytać odpowiedzi API.")? {
                    if chunk.len() > MAX_RESPONSE - bytes.len() {
                        return Err("Odpowiedź API przekroczyła limit.".into());
                    }
                    bytes.extend_from_slice(&chunk);
                }
                Ok(bytes)
            }).await?;
            let value = serde_json::from_slice(&bytes).map_err(|_| "Nieprawidłowa odpowiedź API.")?;
            let mut reply = parse(provider, &value)?;
            reply.text = reply.text.replace(key, "[klucz ukryty]");
            Ok(reply)
        });
        // Drop any connection task on this runtime as well. A platform DNS
        // operation may finish independently, but it doesn't own the HTTP body/key.
        rt.shutdown_background();
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn four_protocols_have_fixed_hosts_no_tools_or_query_secrets() {
        for p in [
            Provider::Openai,
            Provider::Anthropic,
            Provider::Gemini,
            Provider::Grok,
        ] {
            let (url, body) = request(p, "fixture-model", "hello", 100).unwrap();
            assert!(url.starts_with("https://"));
            assert!(!url.contains('?'));
            assert!(!body.to_string().contains("credential"));
            assert!(body.get("tools").is_none_or(|v| v == &json!([])));
            assert!(request(p, "../../bad", "hello", 100).is_err());
        }
        assert_eq!(
            request(Provider::Openai, "m", "x", 1).unwrap().1["store"],
            false
        );
    }
    #[test]
    fn parses_all_provider_results_including_gemini_thinking_tokens() {
        let fixtures = [
            (
                Provider::Openai,
                json!({"output":[{"type":"message","content":[{"type":"output_text","text":"ok"}]}],"usage":{"input_tokens":10,"output_tokens":4}}),
            ),
            (
                Provider::Anthropic,
                json!({"content":[{"type":"text","text":"ok"}],"usage":{"input_tokens":10,"output_tokens":4}}),
            ),
            (
                Provider::Gemini,
                json!({"candidates":[{"content":{"parts":[{"text":"ok"}]}}],"usageMetadata":{"promptTokenCount":10,"candidatesTokenCount":3,"thoughtsTokenCount":1}}),
            ),
            (
                Provider::Grok,
                json!({"choices":[{"message":{"content":"ok"}}],"usage":{"prompt_tokens":10,"completion_tokens":4}}),
            ),
        ];
        for (p, value) in fixtures {
            let r = parse(p, &value).unwrap();
            assert_eq!((r.text, r.input, r.output), ("ok".into(), 10, 4));
        }
        assert!(parse(Provider::Openai, &json!({"error":{"message":"secret"}})).is_err());
    }
}
