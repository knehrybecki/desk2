//! iroh client for the Desk mobile app.
//!
//! Talks to the desktop endpoint (`apps/desktop/src-tauri/src/remote.rs`):
//! ALPN `desk/1`, one request per bidirectional stream, each message a `u32`
//! big-endian length followed by UTF-8 JSON (`RemoteRequest` in, `RemoteResponse`
//! out). This crate does the framing, so the JS side only deals with JSON.
//!
//! Exposed through a tiny C ABI (see `desk_iroh.h`) that the Expo module calls
//! from Swift. Strings returned by this library must be released with
//! `desk_iroh_free_string`; every function is blocking and meant to be called
//! off the UI thread.

use iroh::endpoint::{Connection, presets};
use iroh::{Endpoint, EndpointAddr, EndpointId, SecretKey};
use std::ffi::{CStr, CString, c_char};
use std::net::SocketAddr;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;
use tokio::runtime::Runtime;

pub const ALPN: &[u8] = b"desk/1";
/// The protocol's frame limit, the same number as the desktop's `remote::MAX_FRAME`
/// (a test in the desktop crate reads this line): a bigger frame is a protocol error.
pub const MAX_FRAME: usize = 1024 * 1024;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(30);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);

/// The socket and the connection over it.
#[derive(Clone)]
struct Link {
    endpoint: Endpoint,
    conn: Connection,
}

pub struct Client {
    rt: Runtime,
    /// None: put to sleep, nothing leaves or reaches the phone. The next request dials again.
    link: tokio::sync::Mutex<Option<Link>>,
    key: SecretKey,
    addr: EndpointAddr,
    /// Requests on their way, which `sleep` must not cut off.
    busy: AtomicUsize,
}

/// Counted out also when a request ends with an error.
struct Busy<'a>(&'a AtomicUsize);

impl Drop for Busy<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

pub fn generate_key_hex() -> String {
    hex::encode(SecretKey::generate().to_bytes())
}

fn parse_key(hex_key: &str) -> Result<SecretKey, String> {
    let bytes = hex::decode(hex_key.trim()).map_err(|e| format!("bad secret key: {e}"))?;
    let arr: [u8; 32] = bytes.try_into().map_err(|_| "bad secret key: need 32 bytes".to_string())?;
    Ok(SecretKey::from_bytes(&arr))
}

/// The node id (public key) for a secret key, so the app can show it.
pub fn public_id_hex(hex_key: &str) -> Result<String, String> {
    Ok(parse_key(hex_key)?.public().to_string())
}

pub fn build_addr(node: &str, relay: Option<&str>, addrs: &[String]) -> Result<EndpointAddr, String> {
    let id: EndpointId = node.trim().parse().map_err(|e| format!("bad node id: {e}"))?;
    let mut addr = EndpointAddr::new(id);
    if let Some(url) = relay.map(str::trim).filter(|u| !u.is_empty()) {
        addr = addr.with_relay_url(url.parse().map_err(|e| format!("bad relay url: {e}"))?);
    }
    for a in addrs.iter().map(|a| a.trim()).filter(|a| !a.is_empty()) {
        let sock: SocketAddr = a.parse().map_err(|e| format!("bad address {a}: {e}"))?;
        addr = addr.with_ip_addr(sock);
    }
    Ok(addr)
}

impl Client {
    pub fn connect(secret_hex: &str, node: &str, relay: Option<&str>, addrs: &[String]) -> Result<Self, String> {
        let key = parse_key(secret_hex)?;
        let addr = build_addr(node, relay, addrs)?;
        let rt = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .map_err(|e| e.to_string())?;
        let link = rt.block_on(open(&key, &addr))?;
        Ok(Self { rt, link: tokio::sync::Mutex::new(Some(link)), key, addr, busy: AtomicUsize::new(0) })
    }

    /// One framed JSON request, one framed JSON response. A connection known to be lost (phone slept,
    /// network changed, `sleep`) is dialed again first. When it gets lost on the way, it is redialed for
    /// the next call and the request itself is only replayed when it is safe to send twice (`is_idempotent`).
    pub fn request(&self, json: &str) -> Result<String, String> {
        // Validate early so the desktop never sees garbage.
        serde_json::from_str::<serde_json::Value>(json).map_err(|e| format!("request is not JSON: {e}"))?;
        let replay = is_idempotent(json);
        self.busy.fetch_add(1, Ordering::SeqCst);
        let _busy = Busy(&self.busy);
        self.rt.block_on(async {
            let conn = self.live().await?;
            match round_trip(&conn, json).await {
                Err(first) if conn.close_reason().is_some() => {
                    let fresh = self.live().await?;
                    if replay { round_trip(&fresh, json).await } else { Err(first) }
                }
                other => other,
            }
        })
    }

    /// The connection, dialed again when it is closed or asleep. The lock only guards the value, never a
    /// round trip, so a long request (callSay) does not block the others.
    async fn live(&self) -> Result<Connection, String> {
        let mut guard = self.link.lock().await;
        if let Some(link) = guard.as_mut() {
            if link.conn.close_reason().is_some() {
                link.conn = dial(&link.endpoint, &self.addr).await?;
            }
            return Ok(link.conn.clone());
        }
        let link = open(&self.key, &self.addr).await?;
        Ok(guard.insert(link).conn.clone())
    }

    /// Hangs up and closes the socket: an open connection sends a sign of life every 5 s, both ways, and
    /// each one wakes the phone and its radio. False, and nothing happens, while a request is on its way.
    pub fn sleep(&self) -> bool {
        self.rt.block_on(async {
            let mut guard = self.link.lock().await;
            if self.busy.load(Ordering::SeqCst) > 0 {
                return false;
            }
            if let Some(link) = guard.take() {
                let _ = tokio::time::timeout(Duration::from_secs(2), link.endpoint.close()).await;
            }
            true
        })
    }

    pub fn close(self) {
        let Client { rt, link, .. } = self;
        if let Some(link) = link.into_inner() {
            rt.block_on(async {
                let _ = tokio::time::timeout(Duration::from_secs(2), link.endpoint.close()).await;
            });
        }
        rt.shutdown_background();
    }
}

/// Request types that may safely be sent twice after a reconnect (reads only). Anything
/// else (sendText, callSay, callStart, answerPermission, ...) returns the error instead,
/// so a text is never typed twice and a call is never started twice.
pub fn is_idempotent(json: &str) -> bool {
    const SAFE: [&str; 4] = ["listSessions", "readLines", "listPermissions", "pendingCalls"];
    /// Actions of `do` that only read (see `phone.rs` on the desktop).
    const READS: [&str; 10] =
        ["computer", "overview", "chat", "choices", "bots", "usage", "screen", "clipboard", "files", "readFile"];
    let Ok(v) = serde_json::from_str::<serde_json::Value>(json) else { return false };
    match v["type"].as_str() {
        Some("do") => v["action"]["kind"].as_str().is_some_and(|k| READS.contains(&k)),
        Some(t) => SAFE.contains(&t),
        None => false,
    }
}

/// A Wake-on-LAN packet: six times FF and sixteen times the hardware address.
pub fn wake_packet(mac: &str) -> Result<[u8; 102], String> {
    let parts: Vec<u8> = mac.split(':').filter_map(|p| u8::from_str_radix(p, 16).ok()).collect();
    let mac: [u8; 6] = parts.try_into().map_err(|_| "bad hardware address".to_string())?;
    let mut packet = [0xff; 102];
    packet[6..].as_chunks_mut::<6>().0.fill(mac);
    Ok(packet)
}

/// Sends it a few times to every address (comma-separated IPv4). Works when at least one send did:
/// iOS refuses broadcast without a permit from Apple, and still lets the computer's own address through.
pub fn wake(mac: &str, targets: &str) -> Result<(), String> {
    let packet = wake_packet(mac)?;
    let socket = std::net::UdpSocket::bind("0.0.0.0:0").map_err(|e| e.to_string())?;
    let _ = socket.set_broadcast(true);
    let targets: Vec<std::net::Ipv4Addr> = targets.split(',').filter_map(|t| t.trim().parse().ok()).collect();
    let mut result = Err("no address to wake".to_string());
    for round in 0..3 {
        if round > 0 {
            std::thread::sleep(Duration::from_millis(150));
        }
        for ip in &targets {
            match socket.send_to(&packet, (*ip, 9)) {
                Ok(_) => result = Ok(()),
                Err(e) if result.is_err() => result = Err(e.to_string()),
                Err(_) => {}
            }
        }
    }
    result
}

async fn open(key: &SecretKey, addr: &EndpointAddr) -> Result<Link, String> {
    let endpoint = Endpoint::builder(presets::N0)
        .secret_key(key.clone())
        .bind()
        .await
        .map_err(|e| format!("could not start iroh: {e}"))?;
    match dial(&endpoint, addr).await {
        Ok(conn) => Ok(Link { endpoint, conn }),
        Err(e) => {
            // Not left to a drop: its tasks would go on looking for relays.
            let _ = tokio::time::timeout(Duration::from_secs(2), endpoint.close()).await;
            Err(e)
        }
    }
}

async fn dial(endpoint: &Endpoint, addr: &EndpointAddr) -> Result<Connection, String> {
    tokio::time::timeout(CONNECT_TIMEOUT, endpoint.connect(addr.clone(), ALPN))
        .await
        .map_err(|_| "connect timed out".to_string())?
        .map_err(|e| format!("connect failed: {e}"))
}

/// A request the desktop would reject at the frame layer is refused here, with the same limit.
pub fn check_request_len(len: usize) -> Result<(), String> {
    if len > MAX_FRAME {
        return Err("request too large".to_string());
    }
    Ok(())
}

async fn round_trip(conn: &Connection, json: &str) -> Result<String, String> {
    tokio::time::timeout(REQUEST_TIMEOUT, async {
        let (mut send, mut recv) = conn.open_bi().await.map_err(|e| e.to_string())?;
        let body = json.as_bytes();
        check_request_len(body.len())?;
        send.write_all(&(body.len() as u32).to_be_bytes()).await.map_err(|e| e.to_string())?;
        send.write_all(body).await.map_err(|e| e.to_string())?;
        send.finish().map_err(|e| e.to_string())?;
        let mut len = [0u8; 4];
        recv.read_exact(&mut len).await.map_err(|e| e.to_string())?;
        let len = u32::from_be_bytes(len) as usize;
        if len > MAX_FRAME {
            return Err("response frame too large".into());
        }
        let mut buf = vec![0u8; len];
        recv.read_exact(&mut buf).await.map_err(|e| e.to_string())?;
        String::from_utf8(buf).map_err(|e| format!("response is not UTF-8: {e}"))
    })
    .await
    .map_err(|_| "request timed out".to_string())?
}

// ------------------------------------------------------------------ C ABI ----

fn to_c(s: String) -> *mut c_char {
    CString::new(s.replace('\0', "")).map(CString::into_raw).unwrap_or(std::ptr::null_mut())
}

unsafe fn from_c<'a>(p: *const c_char) -> Option<&'a str> {
    if p.is_null() { None } else { unsafe { CStr::from_ptr(p) }.to_str().ok() }
}

unsafe fn set_err(err: *mut *mut c_char, msg: String) {
    if !err.is_null() {
        unsafe { *err = to_c(msg) };
    }
}

/// Android only: gives iroh the `JavaVM` and the application context. iroh reads the network
/// interfaces and the DNS servers through them, and without them it panics, which ends the app.
///
/// # Safety
/// Call it once in a process, before `desk_iroh_connect`. Both pointers must stay valid until
/// the process ends (`context` is a JNI global reference that is never released).
#[cfg(target_os = "android")]
#[unsafe(no_mangle)]
pub unsafe extern "C" fn desk_iroh_android_init(vm: *mut std::ffi::c_void, context: *mut std::ffi::c_void) {
    unsafe { iroh::dns::install_android_jni_context(vm, context) };
}

/// New secret key as 64 hex chars. Free with `desk_iroh_free_string`.
#[unsafe(no_mangle)]
pub extern "C" fn desk_iroh_generate_key() -> *mut c_char {
    to_c(generate_key_hex())
}

/// Node id for a secret key. NULL and `*err` set on failure.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn desk_iroh_public_id(secret_hex: *const c_char, err: *mut *mut c_char) -> *mut c_char {
    let Some(k) = (unsafe { from_c(secret_hex) }) else {
        unsafe { set_err(err, "secret key missing".into()) };
        return std::ptr::null_mut();
    };
    match public_id_hex(k) {
        Ok(id) => to_c(id),
        Err(e) => {
            unsafe { set_err(err, e) };
            std::ptr::null_mut()
        }
    }
}

/// Dials the desktop. `relay` and `addrs` (comma-separated `ip:port`) may be NULL.
/// Returns an opaque handle, or NULL with `*err` set.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn desk_iroh_connect(
    secret_hex: *const c_char,
    node: *const c_char,
    relay: *const c_char,
    addrs: *const c_char,
    err: *mut *mut c_char,
) -> *mut Client {
    let result = std::panic::catch_unwind(|| {
        let key = unsafe { from_c(secret_hex) }.ok_or("secret key missing")?;
        let node = unsafe { from_c(node) }.ok_or("node id missing")?;
        let relay = unsafe { from_c(relay) };
        let addrs: Vec<String> = unsafe { from_c(addrs) }
            .map(|s| s.split(',').map(str::to_string).collect())
            .unwrap_or_default();
        Client::connect(key, node, relay, &addrs)
    })
    .unwrap_or_else(|_| Err("iroh client panicked".into()));
    match result {
        Ok(c) => Box::into_raw(Box::new(c)),
        Err(e) => {
            unsafe { set_err(err, e) };
            std::ptr::null_mut()
        }
    }
}

/// Sends one JSON request, returns the JSON response. NULL and `*err` on failure.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn desk_iroh_request(
    client: *mut Client,
    json: *const c_char,
    err: *mut *mut c_char,
) -> *mut c_char {
    if client.is_null() {
        unsafe { set_err(err, "not connected".into()) };
        return std::ptr::null_mut();
    }
    let client = unsafe { &*client };
    let result = match unsafe { from_c(json) } {
        Some(j) => client.request(j),
        None => Err("request missing".into()),
    };
    match result {
        Ok(s) => to_c(s),
        Err(e) => {
            unsafe { set_err(err, e) };
            std::ptr::null_mut()
        }
    }
}

/// Hangs up until the next request, which dials again. False when a request is on its way.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn desk_iroh_sleep(client: *mut Client) -> bool {
    !client.is_null() && unsafe { &*client }.sleep()
}

/// Closes the connection and frees the handle. The pointer is invalid afterwards.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn desk_iroh_close(client: *mut Client) {
    if !client.is_null() {
        unsafe { Box::from_raw(client) }.close();
    }
}

/// Sends a wake-up packet; needs no connection. True when it left the phone, else `*err` is set.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn desk_iroh_wake(mac: *const c_char, targets: *const c_char, err: *mut *mut c_char) -> bool {
    let result = match (unsafe { from_c(mac) }, unsafe { from_c(targets) }) {
        (Some(mac), Some(targets)) => wake(mac, targets),
        _ => Err("address missing".into()),
    };
    result.map_err(|e| unsafe { set_err(err, e) }).is_ok()
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn desk_iroh_free_string(s: *mut c_char) {
    if !s.is_null() {
        drop(unsafe { CString::from_raw(s) });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn requests_over_the_protocol_frame_limit_are_refused_before_sending() {
        assert_eq!(MAX_FRAME, 1024 * 1024, "the desktop's limit");
        assert!(check_request_len(MAX_FRAME).is_ok());
        assert!(check_request_len(MAX_FRAME + 1).is_err());
    }

    /// A computer that answers every request with the same text, on this machine only.
    fn computer(rt: &Runtime) -> (Endpoint, String, String) {
        let endpoint = rt.block_on(async {
            Endpoint::builder(presets::Minimal)
                .relay_mode(iroh::RelayMode::Disabled)
                .alpns(vec![ALPN.to_vec()])
                .clear_ip_transports()
                .bind_addr("127.0.0.1:0")
                .unwrap()
                .bind()
                .await
                .unwrap()
        });
        let server = endpoint.clone();
        rt.spawn(async move {
            while let Some(incoming) = server.accept().await {
                tokio::spawn(async move {
                    let conn = incoming.await.unwrap();
                    while let Ok((mut send, mut recv)) = conn.accept_bi().await {
                        tokio::spawn(async move {
                            let asked = recv.read_to_end(MAX_FRAME).await.unwrap();
                            if asked.ends_with(b"\"slow\"}") {
                                tokio::time::sleep(Duration::from_millis(600)).await;
                            }
                            send.write_all(&2u32.to_be_bytes()).await.unwrap();
                            send.write_all(b"{}").await.unwrap();
                            send.finish().unwrap();
                        });
                    }
                });
            }
        });
        let addr = endpoint.addr().ip_addrs().next().unwrap().to_string();
        let id = endpoint.id().to_string();
        (endpoint, id, addr)
    }

    #[test]
    fn a_sleeping_client_dials_again_for_any_request_and_never_sleeps_in_the_middle_of_one() {
        let rt = Runtime::new().unwrap();
        let (_computer, id, addr) = computer(&rt);
        let client = Client::connect(&generate_key_hex(), &id, None, &[addr]).unwrap();
        // Not a read: it would not be sent twice, so a connection closed on purpose must not cost it.
        assert_eq!(client.request(r#"{"type":"sendText"}"#).unwrap(), "{}");
        let before = client.link.blocking_lock().as_ref().unwrap().conn.clone();
        assert!(client.sleep());
        assert!(before.close_reason().is_some() && client.link.blocking_lock().is_none(), "no socket is left");
        assert!(client.sleep(), "asleep already");
        assert_eq!(client.request(r#"{"type":"sendText"}"#).unwrap(), "{}");
        std::thread::scope(|t| {
            let long = t.spawn(|| client.request(r#"{"type":"slow"}"#));
            std::thread::sleep(Duration::from_millis(200));
            assert!(!client.sleep(), "the answer is still to come");
            assert_eq!(long.join().unwrap().unwrap(), "{}");
        });
        // Lost without a word from this side: also dialed again before anything is sent.
        client.link.blocking_lock().as_ref().unwrap().conn.close(0u32.into(), b"");
        assert_eq!(client.request(r#"{"type":"sendText"}"#).unwrap(), "{}");
        client.close();
    }

    #[test]
    fn key_round_trip_and_node_id() {
        let k = generate_key_hex();
        assert_eq!(k.len(), 64);
        let id = public_id_hex(&k).unwrap();
        assert_eq!(id, public_id_hex(&k).unwrap());
        assert!(public_id_hex("zz").is_err());
        assert!(public_id_hex("abcd").is_err());
    }

    #[test]
    fn only_reads_are_replayed_after_a_reconnect() {
        for t in ["listSessions", "readLines", "listPermissions", "pendingCalls"] {
            assert!(is_idempotent(&format!(r#"{{"type":"{t}"}}"#)), "{t}");
        }
        for t in ["sendText", "callSay", "callStart", "callEnd", "answerPermission", "pair"] {
            assert!(!is_idempotent(&format!(r#"{{"type":"{t}"}}"#)), "{t}");
        }
        for k in ["computer", "overview", "chat", "screen", "readFile"] {
            assert!(is_idempotent(&format!(r#"{{"type":"do","action":{{"kind":"{k}"}}}}"#)), "{k}");
        }
        for k in ["say", "input", "power", "newSession", "runBot", "upload", "setClipboard"] {
            assert!(!is_idempotent(&format!(r#"{{"type":"do","action":{{"kind":"{k}"}}}}"#)), "{k}");
        }
        assert!(!is_idempotent("not json"));
        assert!(!is_idempotent(r#"{"nope":1}"#));
    }

    #[test]
    fn the_wake_packet_repeats_the_address_sixteen_times() {
        let packet = wake_packet("aa:bb:cc:dd:ee:0f").unwrap();
        assert_eq!(packet[..6], [0xff; 6]);
        assert!(packet[6..].chunks(6).all(|c| c == [0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0x0f]));
        assert!(wake_packet("aa:bb").is_err());
        assert!(wake("aa:bb:cc:dd:ee:0f", "not an address").is_err());
        assert!(wake("aa:bb:cc:dd:ee:0f", "127.0.0.1").is_ok());
    }

    #[test]
    fn addr_parsing() {
        let id = public_id_hex(&generate_key_hex()).unwrap();
        let a = build_addr(&id, Some("https://relay.example./"), &["127.0.0.1:9".into()]).unwrap();
        assert_eq!(a.ip_addrs().count(), 1);
        assert_eq!(a.relay_urls().count(), 1);
        assert!(build_addr("nope", None, &[]).is_err());
        assert!(build_addr(&id, None, &["bad".into()]).is_err());
        assert_eq!(build_addr(&id, Some(" "), &[]).unwrap().relay_urls().count(), 0);
    }
}
