//! On-demand MCP initialize probes. No tool is invoked and no response body is logged.
use serde::Serialize;
use serde_json::{Value, json};
use std::io::Read;
use std::process::Stdio;
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

const MAX_REPLY: usize = 1024 * 1024;
const MAX_PAGES: u64 = 16;
const TIMEOUT: Duration = Duration::from_secs(8);

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResultInfo { pub latency_ms: u64, pub tools: usize }

fn initialize() -> Value {
    json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"Desk","version":"2.0"}}})
}
fn initialized() -> Value { json!({"jsonrpc":"2.0","method":"notifications/initialized"}) }
fn tools(id:u64,cursor:Option<&str>) -> Value {
    let params=cursor.map_or_else(||json!({}),|cursor|json!({"cursor":cursor}));
    json!({"jsonrpc":"2.0","id":id,"method":"tools/list","params":params})
}

fn result(value: &Value, id: u64) -> Result<&Value, String> {
    if value.get("jsonrpc").and_then(Value::as_str) != Some("2.0") || value.get("id").and_then(Value::as_u64) != Some(id) {
        return Err("Serwer zwrócił niepoprawną odpowiedź MCP.".into());
    }
    if value.get("error").is_some() { return Err("Serwer MCP odrzucił żądanie inicjalizacji lub listy narzędzi.".into()); }
    value.get("result").filter(|v| v.is_object()).ok_or_else(|| "Brak wyniku MCP w odpowiedzi serwera.".into())
}
fn initialized_tools(value: &Value) -> Result<bool, String> {
    let response = result(value, 1)?;
    if response.get("protocolVersion").and_then(Value::as_str).is_none() || response.get("serverInfo").and_then(Value::as_object).is_none() || response.get("capabilities").and_then(Value::as_object).is_none() {
        return Err("Serwer nie zakończył uzgodnienia protokołu MCP.".into());
    }
    Ok(response["capabilities"].get("tools").is_some())
}
fn tool_page(value: &Value, id:u64) -> Result<(usize,Option<String>), String> {
    let response=result(value,id)?;
    let count=response.get("tools").and_then(Value::as_array).map(Vec::len).ok_or("Niepoprawna lista narzędzi MCP.")?;
    let cursor=match response.get("nextCursor") {
        None | Some(Value::Null) => None,
        Some(Value::String(cursor)) if !cursor.is_empty() && cursor.len()<=4096 => Some(cursor.clone()),
        _=>return Err("Niepoprawny kursor listy narzędzi MCP.".into()),
    };
    Ok((count,cursor))
}

fn env_value(text: &str) -> Result<String, String> {
    env_value_with(text, |key|std::env::var(key).ok())
}

fn env_value_with(text:&str, lookup:impl Fn(&str)->Option<String>) -> Result<String,String> {
    let mut rest=text; let mut out=String::new();
    while !rest.is_empty() {
        let prefixed=rest.strip_prefix("${").or_else(||rest.strip_prefix("{env:"));
        let variable=if let Some(prefixed)=prefixed {
            let (key,tail)=prefixed.split_once('}').ok_or("Niepoprawne odwołanie do zmiennej środowiskowej.")?;
            Some((key,tail))
        } else if let Some(after)=rest.strip_prefix('$') {
            let len=after.chars().take_while(|c|c.is_ascii_alphanumeric() || *c=='_').count();
            if len>0 { Some((&after[..len],&after[len..])) } else {None}
        } else { None };
        if let Some((key,tail))=variable {
            if key.is_empty() || !key.chars().enumerate().all(|(i,c)|c=='_' || c.is_ascii_alphabetic() || (i>0 && c.is_ascii_digit())) {
                return Err("Niepoprawne odwołanie do zmiennej środowiskowej.".into());
            }
            out.push_str(&lookup(key).ok_or("Brak wymaganej zmiennej środowiskowej serwera MCP.")?);
            rest=tail;
        } else {
            let c=rest.chars().next().unwrap(); out.push(c); rest=&rest[c.len_utf8()..];
        }
    }
    Ok(out)
}

struct ProbeChild(tokio::process::Child);
impl Drop for ProbeChild {
    fn drop(&mut self) {
        #[cfg(unix)]
        if let Some(pid) = self.0.id() {
            // The child owns a new process group; never signal an inherited group.
            unsafe { libc::kill(-(pid as i32), libc::SIGKILL); }
        }
        let _ = self.0.start_kill();
    }
}

async fn read_message(reader: &mut BufReader<tokio::process::ChildStdout>, id: u64) -> Result<Value, String> {
    let mut total = 0;
    loop {
        let mut line = Vec::new();
        loop {
            let buf = reader.fill_buf().await.map_err(|_| "Nie można odczytać odpowiedzi serwera MCP.".to_string())?;
            if buf.is_empty() { return Err("Serwer MCP zakończył pracę przed odpowiedzią.".into()); }
            let len = buf.iter().position(|c| *c == b'\n').map_or(buf.len(), |i| i + 1);
            total += len;
            if total > MAX_REPLY { return Err("Odpowiedź MCP przekroczyła limit rozmiaru.".into()); }
            let done = buf[len - 1] == b'\n';
            line.extend_from_slice(&buf[..len]); reader.consume(len);
            if done { break; }
        }
        let value: Value = serde_json::from_slice(&line).map_err(|_| "Serwer stdio nie używa protokołu MCP JSON-RPC.".to_string())?;
        if value.get("id").and_then(Value::as_u64) == Some(id) { return Ok(value); }
        if value.get("method").is_none() { return Err("Odpowiedź MCP ma niezgodny identyfikator.".into()); }
    }
}

async fn send(stdin: &mut tokio::process::ChildStdin, value: &Value) -> Result<(), String> {
    let text = format!("{value}\n");
    stdin.write_all(text.as_bytes()).await.map_err(|_| "Nie można wysłać żądania do serwera MCP.".to_string())?;
    stdin.flush().await.map_err(|_| "Nie można wysłać żądania do serwera MCP.".to_string())
}

async fn stdio(config: Value, timeout: Duration) -> Result<usize, String> {
    let command = config.get("command").and_then(Value::as_str).filter(|v| !v.is_empty()).ok_or("Brak polecenia serwera MCP.")?;
    let mut cmd = tokio::process::Command::new(command);
    if let Some(args) = config.get("args").and_then(Value::as_array) {
        for arg in args { cmd.arg(arg.as_str().ok_or("Niepoprawny argument serwera MCP.")?); }
    }
    cmd.env_clear();
    for key in ["PATH", "HOME", "USERPROFILE", "SYSTEMROOT", "TEMP", "TMP"] {
        if let Some(value) = std::env::var_os(key) { cmd.env(key, value); }
    }
    // Windows programs (PowerShell, node via npx.cmd) do not start or cannot find
    // their files without these. They carry locations, not secrets.
    #[cfg(windows)]
    for key in ["SYSTEMDRIVE", "WINDIR", "COMSPEC", "PATHEXT", "APPDATA", "LOCALAPPDATA", "PROGRAMDATA",
        "PROGRAMFILES", "PROGRAMFILES(X86)", "COMMONPROGRAMFILES", "PSMODULEPATH", "HOMEDRIVE", "HOMEPATH",
        "USERNAME", "PROCESSOR_ARCHITECTURE", "NUMBER_OF_PROCESSORS", "OS"] {
        if let Some(value) = std::env::var_os(key) { cmd.env(key, value); }
    }
    if let Some(env) = config.get("env").and_then(Value::as_object) {
        for (key,value) in env { cmd.env(key, env_value(value.as_str().ok_or("Niepoprawna zmienna serwera MCP.")?)?); }
    }
    cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).kill_on_drop(true);
    #[cfg(unix)]
    { cmd.process_group(0); }
    let mut child = ProbeChild(cmd.spawn().map_err(|_| "Nie można uruchomić programu serwera MCP. Sprawdź polecenie i instalację.".to_string())?);
    let mut stdin = child.0.stdin.take().ok_or("Brak wejścia serwera MCP.")?;
    let mut reader = BufReader::new(child.0.stdout.take().ok_or("Brak wyjścia serwera MCP.")?);
    tokio::time::timeout(timeout, async {
        send(&mut stdin,&initialize()).await?;
        let init = read_message(&mut reader,1).await?;
        let has_tools = initialized_tools(&init)?;
        send(&mut stdin,&initialized()).await?;
        if !has_tools { return Ok(0); }
        let mut count=0; let mut cursor=None; let mut seen=std::collections::BTreeSet::new();
        for id in 2..2+MAX_PAGES {
            send(&mut stdin,&tools(id,cursor.as_deref())).await?;
            let (size,next)=tool_page(&read_message(&mut reader,id).await?,id)?;
            count+=size;
            let Some(next)=next else {return Ok(count);};
            if !seen.insert(next.clone()) {return Err("Serwer MCP powtarza stronę narzędzi.".into());}
            cursor=Some(next);
        }
        Err("Lista narzędzi MCP przekroczyła limit stron testu.".into())
    }).await.map_err(|_| "Upłynął czas oczekiwania na serwer MCP.".to_string())?
}

fn http_message(bytes: &[u8], id:u64) -> Option<Value> {
    if let Ok(value) = serde_json::from_slice::<Value>(bytes) { return Some(value); }
    let text = std::str::from_utf8(bytes).ok()?.replace("\r\n","\n").replace('\r',"\n");
    for event in text.split("\n\n") {
        let data = event.lines().filter_map(|line| line.strip_prefix("data:")).map(str::trim_start).collect::<Vec<_>>().join("\n");
        if let Ok(value) = serde_json::from_str::<Value>(&data) {
            if value.get("id").and_then(Value::as_u64) == Some(id) { return Some(value); }
        }
    }
    None
}

fn decode_http(bytes: &[u8], id: u64) -> Result<Value, String> {
    let value=http_message(bytes,id).ok_or("Serwer HTTP nie zwrócił wyniku MCP.")?;
    result(&value,id)?; Ok(value)
}

fn http(config: Value, timeout: Duration) -> Result<usize, String> {
    let address = config.get("url").and_then(Value::as_str).ok_or("Brak adresu serwera MCP.")?;
    let parsed = url::Url::parse(address).map_err(|_| "Niepoprawny adres serwera MCP.".to_string())?;
    if !matches!(parsed.scheme(),"http"|"https") || !parsed.username().is_empty() || parsed.password().is_some() { return Err("Niedozwolony adres serwera MCP.".into()); }
    if config.get("type").and_then(Value::as_str) == Some("sse") { return Err("Ten serwer używa starszego SSE. Podaj adres Streamable HTTP do testu.".into()); }
    let agent = ureq::AgentBuilder::new().timeout(timeout).redirects(0).build();
    let start = Instant::now();
    let post = |body: &Value, session: Option<&str>, protocol: Option<&str>| -> Result<(Vec<u8>,Option<String>),String> {
        let remaining = timeout.checked_sub(start.elapsed()).filter(|v| !v.is_zero()).ok_or("Upłynął czas oczekiwania na serwer MCP.")?;
        let mut request = agent.post(address).timeout(remaining).set("Content-Type","application/json").set("Accept","application/json, text/event-stream");
        if let Some(session) = session { request = request.set("Mcp-Session-Id",session); }
        if let Some(protocol) = protocol { request = request.set("MCP-Protocol-Version",protocol); }
        if let Some(headers) = config.get("headers").and_then(Value::as_object) {
            for (key,value) in headers { request = request.set(key,&env_value(value.as_str().ok_or("Niepoprawny nagłówek serwera MCP.")?)?); }
        }
        let response = request.send_string(&body.to_string()).map_err(|e| match e {
            ureq::Error::Status(code,_) => format!("Serwer MCP odpowiedział HTTP {code}."),
            _ => "Nie można połączyć się z serwerem MCP lub upłynął czas.".into(),
        })?;
        let session = response.header("Mcp-Session-Id").filter(|v| v.len() <= 512).map(str::to_string);
        let Some(id)=body["id"].as_u64() else { return Ok((vec![],session)); };
        let mut bytes=Vec::new(); let mut reader=response.into_reader(); let mut buffer=[0;8192];
        loop {
            let read=reader.read(&mut buffer).map_err(|_| "Nie można odczytać odpowiedzi MCP.".to_string())?;
            if read==0 {break;}
            bytes.extend_from_slice(&buffer[..read]);
            if bytes.len()>MAX_REPLY {break;}
            // Streamable HTTP may keep an SSE response open after its result.
            // Close our own response once the requested JSON-RPC result arrives.
            if http_message(&bytes,id).is_some() {break;}
        }
        if bytes.len() > MAX_REPLY { return Err("Odpowiedź MCP przekroczyła limit rozmiaru.".into()); }
        Ok((bytes,session))
    };
    let (body,session) = post(&initialize(),None,None)?;
    let init = decode_http(&body,1)?; let has_tools = initialized_tools(&init)?;
    let protocol = init["result"]["protocolVersion"].as_str();
    post(&initialized(),session.as_deref(),protocol)?;
    if !has_tools { return Ok(0); }
    let mut count=0; let mut cursor=None; let mut seen=std::collections::BTreeSet::new();
    for id in 2..2+MAX_PAGES {
        let (body,_) = post(&tools(id,cursor.as_deref()),session.as_deref(),protocol)?;
        let (size,next)=tool_page(&decode_http(&body,id)?,id)?; count+=size;
        let Some(next)=next else {return Ok(count);};
        if !seen.insert(next.clone()) {return Err("Serwer MCP powtarza stronę narzędzi.".into());}
        cursor=Some(next);
    }
    Err("Lista narzędzi MCP przekroczyła limit stron testu.".into())
}

pub async fn probe(config: Value) -> Result<ResultInfo,String> { probe_with_timeout(config,TIMEOUT).await }

async fn probe_with_timeout(config: Value, timeout: Duration) -> Result<ResultInfo,String> {
    let start = Instant::now();
    let tools = if config.get("url").is_some() {
        tokio::task::spawn_blocking(move || http(config,timeout)).await.map_err(|_| "Przerwano test połączenia MCP.".to_string())??
    } else { stdio(config,timeout).await? };
    Ok(ResultInfo {latency_ms:start.elapsed().as_millis().min(u64::MAX as u128) as u64,tools})
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(not(windows))]
    fn stdio_fixture(dir: &std::path::Path, scenario: &str) -> Value {
        let file = dir.join(format!("{scenario}.sh"));
        std::fs::write(&file, r#"
expect() {
    IFS= read -r line || exit 2
    case "$line" in *"\"method\":\"$1\""*) ;; *) exit 3;; esac
}
expect initialize
case "$1" in
    wait) read -r line; exit ;;
    invalid) printf '%s\n' not-json; exit ;;
esac
printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2024-11-05","serverInfo":{},"capabilities":{"tools":{}}}}'
expect notifications/initialized
expect tools/list
if [ "$1" = paged ]; then
    printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{"tools":[{}],"nextCursor":"page2"}}'
    expect tools/list
    case "$line" in *'"cursor":"page2"'*) ;; *) exit 4;; esac
    printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{"tools":[{},{}]}}'
else
    printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{"tools":[{},{}]}}'
fi
"#).unwrap();
        json!({"command":"/bin/sh","args":[file,scenario]})
    }

    #[cfg(windows)]
    fn stdio_fixture(dir: &std::path::Path, scenario: &str) -> Value {
        let file = dir.join(format!("{scenario}.ps1"));
        std::fs::write(&file, r#"
param([string]$Scenario)
$ErrorActionPreference = 'Stop'
function Expect-Request($Method, $Cursor) {
    $request = [Console]::ReadLine() | ConvertFrom-Json
    if ($request.method -cne $Method -or $request.params.cursor -cne $Cursor) { exit 3 }
}
Expect-Request 'initialize'
switch ($Scenario) {
    'wait' { [void][Console]::ReadLine(); exit }
    'invalid' { [Console]::WriteLine('not-json'); exit }
}
[Console]::WriteLine('{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2024-11-05","serverInfo":{},"capabilities":{"tools":{}}}}')
Expect-Request 'notifications/initialized'
Expect-Request 'tools/list'
if ($Scenario -eq 'paged') {
    [Console]::WriteLine('{"jsonrpc":"2.0","id":2,"result":{"tools":[{}],"nextCursor":"page2"}}')
    Expect-Request 'tools/list' 'page2'
    [Console]::WriteLine('{"jsonrpc":"2.0","id":3,"result":{"tools":[{},{}]}}')
} else {
    [Console]::WriteLine('{"jsonrpc":"2.0","id":2,"result":{"tools":[{},{}]}}')
}
"#).unwrap();
        json!({"command":"powershell.exe","args":["-NoProfile","-NonInteractive","-ExecutionPolicy","Bypass","-File",file,scenario]})
    }

    #[tokio::test]
    async fn stdio_uses_initialize_and_tools_list_and_never_tools_call() {
        let t = tempfile::tempdir().unwrap();
        let result = probe_with_timeout(stdio_fixture(t.path(), "single"), TIMEOUT).await.unwrap();
        assert_eq!(result.tools,2);
    }
    #[tokio::test]
    async fn stdio_timeout_invalid_response_and_missing_binary_are_errors() {
        let t = tempfile::tempdir().unwrap();
        let result = probe_with_timeout(stdio_fixture(t.path(), "wait"), Duration::from_secs(1)).await;
        assert!(result.unwrap_err().contains("czas"));
        let invalid = probe_with_timeout(stdio_fixture(t.path(), "invalid"), TIMEOUT).await.unwrap_err();
        assert!(invalid.contains("JSON-RPC"), "{invalid}");
        let missing = probe_with_timeout(json!({"command":t.path().join("missing")}), TIMEOUT).await.unwrap_err();
        assert!(missing.contains("Nie można uruchomić"), "{missing}");
    }
    #[tokio::test]
    async fn http_initializes_with_session_and_reports_real_tool_count() {
        use std::io::{BufRead, BufReader, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap(); let addr = listener.local_addr().unwrap();
        let fixture = std::thread::spawn(move || {
            for i in 0..3 {
                let (stream,_) = listener.accept().unwrap(); stream.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
                let mut reader = BufReader::new(stream); let mut headers=String::new();
                loop {let mut line=String::new(); reader.read_line(&mut line).unwrap(); headers.push_str(&line); if line=="\r\n" {break;}}
                let len = headers.lines().find_map(|s| s.to_lowercase().strip_prefix("content-length:").and_then(|v| v.trim().parse::<usize>().ok())).unwrap();
                let mut body=vec![0;len]; reader.read_exact(&mut body).unwrap();
                let request:Value=serde_json::from_slice(&body).unwrap();
                let response=match i {
                    0=>{assert_eq!(request["method"],"initialize");json!({"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2024-11-05","serverInfo":{"name":"fixture","version":"1"},"capabilities":{"tools":{}}}}).to_string()},
                    1=>{assert_eq!(request["method"],"notifications/initialized");assert!(headers.contains("fixture-session"));String::new()},
                    _=>{assert_eq!(request["method"],"tools/list");json!({"jsonrpc":"2.0","id":2,"result":{"tools":[{}]}}).to_string()},
                };
                let output=format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nMcp-Session-Id: fixture-session\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{response}",response.len());
                reader.get_mut().write_all(output.as_bytes()).unwrap();
            }
        });
        assert_eq!(probe(json!({"url":format!("http://{addr}/mcp")})).await.unwrap().tools,1);
        fixture.join().unwrap();
    }
    #[test]
    fn malformed_or_error_initialize_never_counts_as_success() {
        assert!(initialized_tools(&json!({"jsonrpc":"2.0","id":1,"result":{}})).is_err());
        assert!(decode_http(b"{\"jsonrpc\":\"2.0\",\"id\":1,\"error\":{\"message\":\"private body\"}}",1).unwrap_err().contains("odrzucił"));
    }
    #[test]
    fn environment_references_support_native_and_header_syntax_without_exposing_values() {
        let lookup=|key:&str| if key=="FIXTURE_KEY" {Some("fixture-value".into())} else {None};
        for form in ["${FIXTURE_KEY}","$FIXTURE_KEY","{env:FIXTURE_KEY}"] {
            assert_eq!(env_value_with(form,lookup).unwrap(),"fixture-value");
        }
        assert_eq!(env_value_with("Bearer ${FIXTURE_KEY}",lookup).unwrap(),"Bearer fixture-value");
        assert!(env_value_with("Bearer ${MISSING}",lookup).unwrap_err().contains("Brak wymaganej"));
        assert!(env_value_with("${1INVALID}",lookup).is_err());
    }
    #[test]
    fn http_sse_accepts_crlf_and_ignores_notifications() {
        let body = b"event: message\r\ndata: {\"jsonrpc\":\"2.0\",\"method\":\"notifications/progress\"}\r\n\r\nevent: message\r\ndata: {\"jsonrpc\":\"2.0\",\"id\":2,\"result\":{\"tools\":[]}}\r\n\r\n";
        assert!(decode_http(body,2).is_ok());
    }
    #[tokio::test]
    async fn stdio_counts_tools_from_each_page() {
        let t = tempfile::tempdir().unwrap();
        assert_eq!(probe_with_timeout(stdio_fixture(t.path(), "paged"), TIMEOUT).await.unwrap().tools, 3);
    }
}
