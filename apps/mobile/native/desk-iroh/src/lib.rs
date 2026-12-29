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

use iroh::endpoint::{Connection, RecvStream, SendStream, presets};
use iroh::{Endpoint, EndpointAddr, EndpointId, SecretKey};
use std::collections::HashMap;
use std::ffi::{CStr, CString, c_char};
use std::net::SocketAddr;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, LazyLock};
use std::time::Duration;
use tokio::runtime::{Handle, Runtime};
use tokio::sync::Notify;

pub const ALPN: &[u8] = b"desk/1";
/// The protocol's frame limit, the same number as the desktop's `remote::MAX_FRAME`
/// (a test in the desktop crate reads this line): a bigger frame is a protocol error.
pub const MAX_FRAME: usize = 1024 * 1024;
const MAX_AUDIO_FRAME: usize = 64 * 1024;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(30);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
const AUDIO_OPEN_TIMEOUT: Duration = Duration::from_secs(10);

/// An active bidirectional binary audio stream opened over an existing encrypted `desk/1` connection.
pub struct AudioStream {
    rt: Handle,
    send: tokio::sync::Mutex<SendStream>,
    recv: tokio::sync::Mutex<RecvStream>,
    closed: AtomicBool,
    cancel: Notify,
}

impl AudioStream {
    pub fn send_frame(&self, tag: u8, payload: &[u8]) -> Result<(), String> {
        if self.closed.load(Ordering::Acquire) {
            return Err("audio stream closed".into());
        }
        let total = 1usize.checked_add(payload.len()).ok_or("frame overflow")?;
        if total > MAX_AUDIO_FRAME {
            return Err("audio frame too large".into());
        }
        RUNTIME.block_on(async {
            let mut send = self.send.lock().await;
            if self.closed.load(Ordering::Acquire) {
                return Err("audio stream closed".into());
            }
            tokio::select! {
                _ = self.cancel.notified() => Err("audio stream closed".into()),
                res = tokio::time::timeout(Duration::from_secs(5), async {
                    send.write_all(&(total as u32).to_be_bytes()).await.map_err(|e| e.to_string())?;
                    send.write_all(&[tag]).await.map_err(|e| e.to_string())?;
                    if !payload.is_empty() {
                        send.write_all(payload).await.map_err(|e| e.to_string())?;
                    }
                    Ok::<(), String>(())
                }) => res.map_err(|_| "audio send timed out".to_string())?,
            }
        })
    }

    /// Reads the next binary frame `(tag, payload)`. Returns `Ok(None)` on clean EOF or close.
    pub fn recv_frame(&self) -> Result<Option<(u8, Vec<u8>)>, String> {
        if self.closed.load(Ordering::Acquire) {
            return Ok(None);
        }
        RUNTIME.block_on(async {
            let mut recv = self.recv.lock().await;
            if self.closed.load(Ordering::Acquire) {
                return Ok(None);
            }
            let mut len_buf = [0u8; 4];
            tokio::select! {
                _ = self.cancel.notified() => return Ok(None),
                res = recv.read_exact(&mut len_buf) => match res {
                    Ok(_) => {}
                    Err(iroh::endpoint::ReadExactError::FinishedEarly(0)) => return Ok(None),
                    Err(e) => return Err(e.to_string()),
                }
            }
            let total = u32::from_be_bytes(len_buf) as usize;
            if total == 0 || total > MAX_AUDIO_FRAME {
                return Err("audio response frame out of bounds".into());
            }
            let mut buf = vec![0u8; total];
            tokio::select! {
                _ = self.cancel.notified() => return Ok(None),
                res = recv.read_exact(&mut buf) => res.map_err(|e| e.to_string())?,
            }
            let tag = buf[0];
            Ok(Some((tag, buf[1..].to_vec())))
        })
    }

    pub fn close(&self) {
        if self.closed.swap(true, Ordering::AcqRel) {
            return;
        }
        self.cancel.notify_waiters();
        let _ = RUNTIME.block_on(async {
            if let Ok(mut send) = tokio::time::timeout(Duration::from_millis(200), self.send.lock()).await {
                let _ = send.finish();
            }
            if let Ok(mut recv) = tokio::time::timeout(Duration::from_millis(200), self.recv.lock()).await {
                let _ = recv.stop(0u32.into());
            }
        });
    }
}

static AUDIO_NEXT_ID: AtomicUsize = AtomicUsize::new(1);
static AUDIO_STREAMS: LazyLock<std::sync::Mutex<HashMap<usize, Arc<AudioStream>>>> =
    LazyLock::new(|| std::sync::Mutex::new(HashMap::new()));

fn insert_audio_stream(stream: AudioStream) -> *mut AudioStream {
    let id = AUDIO_NEXT_ID.fetch_add(1, Ordering::Relaxed).max(1);
    AUDIO_STREAMS.lock().unwrap().insert(id, Arc::new(stream));
    id as *mut AudioStream
}

fn get_audio_stream(ptr: *mut AudioStream) -> Option<Arc<AudioStream>> {
    if ptr.is_null() {
        return None;
    }
    AUDIO_STREAMS.lock().unwrap().get(&(ptr as usize)).cloned()
}

fn remove_audio_stream(ptr: *mut AudioStream) -> Option<Arc<AudioStream>> {
    if ptr.is_null() {
        return None;
    }
    AUDIO_STREAMS.lock().unwrap().remove(&(ptr as usize))
}

/// One for all clients: a socket that they share must outlive the client that opened it.
static RUNTIME: LazyLock<Runtime> = LazyLock::new(|| {
    tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build().expect("tokio runtime")
});

/// The socket of one key and how many clients use it.
struct Socket {
    endpoint: Endpoint,
    users: usize,
}

/// One socket for each key of the phone, with a connection to every computer over it. The relay knows a
/// phone by its key: two sockets with the same key would push each other off it.
static SOCKETS: LazyLock<tokio::sync::Mutex<HashMap<[u8; 32], Socket>>> = LazyLock::new(Default::default);

/// The socket of this key, opened by the first who needs it. Every success needs one `let_go`.
async fn take_socket(key: &SecretKey) -> Result<Endpoint, String> {
    let mut all = SOCKETS.lock().await;
    if let Some(socket) = all.get_mut(&key.to_bytes()) {
        socket.users += 1;
        return Ok(socket.endpoint.clone());
    }
    let endpoint = Endpoint::builder(presets::N0)
        .secret_key(key.clone())
        .bind()
        .await
        .map_err(|e| format!("could not start iroh: {e}"))?;
    all.insert(key.to_bytes(), Socket { endpoint: endpoint.clone(), users: 1 });
    Ok(endpoint)
}

/// The last one closes it. Not left to a drop: its tasks would go on looking for relays. The lock stays
/// till it is closed, so that a new socket with the same key never stands beside it.
async fn let_go(key: &SecretKey) {
    let mut all = SOCKETS.lock().await;
    let Some(socket) = all.get_mut(&key.to_bytes()) else { return };
    socket.users -= 1;
    if socket.users > 0 {
        return;
    }
    if let Some(socket) = all.remove(&key.to_bytes()) {
        let _ = tokio::time::timeout(Duration::from_secs(2), socket.endpoint.close()).await;
    }
}

/// The socket, counted by `take_socket`, and the connection over it.
struct Link {
    endpoint: Endpoint,
    conn: Connection,
}

pub struct Client {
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
        let link = RUNTIME.block_on(open(&key, &addr))?;
        Ok(Self { link: tokio::sync::Mutex::new(Some(link)), key, addr, busy: AtomicUsize::new(0) })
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
        RUNTIME.block_on(async {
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

    /// Opens a full-duplex binary audio stream for an already-started `call_id` on this connection.
    pub fn open_audio(&self, call_id: &str) -> Result<AudioStream, String> {
        let req = serde_json::json!({
            "type": "callAudio",
            "callId": call_id,
            "codec": "adpcm",
            "sampleRate": 16000
        })
        .to_string();
        let rt_handle = RUNTIME.handle().clone();
        self.busy.fetch_add(1, Ordering::SeqCst);
        let _busy = Busy(&self.busy);
        RUNTIME.block_on(async {
            let conn = self.live().await?;
            tokio::time::timeout(AUDIO_OPEN_TIMEOUT, async {
                let (mut send, mut recv) = conn.open_bi().await.map_err(|e| e.to_string())?;
                let body = req.as_bytes();
                send.write_all(&(body.len() as u32).to_be_bytes()).await.map_err(|e| e.to_string())?;
                send.write_all(body).await.map_err(|e| e.to_string())?;
                let mut len = [0u8; 4];
                recv.read_exact(&mut len).await.map_err(|e| e.to_string())?;
                let len = u32::from_be_bytes(len) as usize;
                if len > MAX_FRAME {
                    return Err("audio handshake frame too large".into());
                }
                let mut buf = vec![0u8; len];
                recv.read_exact(&mut buf).await.map_err(|e| e.to_string())?;
                let v: serde_json::Value =
                    serde_json::from_slice(&buf).map_err(|e| format!("bad audio handshake: {e}"))?;
                match v["type"].as_str() {
                    Some("callAudioReady") => Ok(AudioStream {
                        rt: rt_handle,
                        send: tokio::sync::Mutex::new(send),
                        recv: tokio::sync::Mutex::new(recv),
                        closed: AtomicBool::new(false),
                        cancel: Notify::new(),
                    }),
                    Some("error") => {
                        let code = v["code"].as_str().unwrap_or("error");
                        let msg = v["message"].as_str().unwrap_or("audio unavailable");
                        Err(format!("{code}:{msg}"))
                    }
                    other => Err(format!("unexpected audio handshake: {other:?}")),
                }
            })
            .await
            .map_err(|_| "audio open timed out".to_string())?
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

    /// Hangs up, and the last one closes the socket: an open connection sends a sign of life every 5 s, both
    /// ways, and each one wakes the phone and its radio. False, and nothing happens, while a request is on its way.
    pub fn sleep(&self) -> bool {
        RUNTIME.block_on(async {
            let mut guard = self.link.lock().await;
            if self.busy.load(Ordering::SeqCst) > 0 {
                return false;
            }
            if let Some(link) = guard.take() {
                self.hang_up(link).await;
            }
            true
        })
    }

    async fn hang_up(&self, link: Link) {
        // The socket may stay for another computer, so this connection has to be ended by itself.
        link.conn.close(0u32.into(), b"");
        let_go(&self.key).await;
    }

    pub fn close(self) {
        RUNTIME.block_on(async {
            if let Some(link) = self.link.lock().await.take() {
                self.hang_up(link).await;
            }
        });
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
    let endpoint = take_socket(key).await?;
    match dial(&endpoint, addr).await {
        Ok(conn) => Ok(Link { endpoint, conn }),
        Err(e) => {
            let_go(key).await;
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

/// Opens a full-duplex encrypted binary audio stream for `call_id`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn desk_iroh_audio_open(
    client: *mut Client,
    call_id: *const c_char,
    err: *mut *mut c_char,
) -> *mut AudioStream {
    if client.is_null() {
        unsafe { set_err(err, "not connected".into()) };
        return std::ptr::null_mut();
    }
    let Some(call_id) = (unsafe { from_c(call_id) }) else {
        unsafe { set_err(err, "call id missing".into()) };
        return std::ptr::null_mut();
    };
    let client = unsafe { &*client };
    match client.open_audio(call_id) {
        Ok(stream) => insert_audio_stream(stream),
        Err(e) => {
            unsafe { set_err(err, e) };
            std::ptr::null_mut()
        }
    }
}

/// Sends one binary audio/control frame on an open audio stream.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn desk_iroh_audio_send(
    audio: *mut AudioStream,
    tag: u8,
    data: *const u8,
    len: usize,
    err: *mut *mut c_char,
) -> bool {
    let Some(audio) = get_audio_stream(audio) else {
        unsafe { set_err(err, "audio stream closed".into()) };
        return false;
    };
    let slice = if len == 0 {
        &[]
    } else if data.is_null() {
        unsafe { set_err(err, "null audio buffer".into()) };
        return false;
    } else {
        unsafe { std::slice::from_raw_parts(data, len) }
    };
    audio
        .send_frame(tag, slice)
        .map_err(|e| unsafe { set_err(err, e) })
        .is_ok()
}

/// Reads the next binary frame into `out_buf`. Returns payload length (>= 0), -1 on EOF, -2 on error.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn desk_iroh_audio_recv(
    audio: *mut AudioStream,
    out_tag: *mut u8,
    out_buf: *mut u8,
    max_len: usize,
    err: *mut *mut c_char,
) -> i32 {
    if out_tag.is_null() || (max_len > 0 && out_buf.is_null()) {
        unsafe { set_err(err, "invalid audio recv arguments".into()) };
        return -2;
    }
    let Some(audio) = get_audio_stream(audio) else {
        return -1;
    };
    match audio.recv_frame() {
        Ok(None) => -1,
        Ok(Some((tag, payload))) => {
            if payload.len() > max_len {
                unsafe { set_err(err, "audio frame exceeds buffer".into()) };
                return -2;
            }
            unsafe { *out_tag = tag };
            if !payload.is_empty() {
                unsafe { std::ptr::copy_nonoverlapping(payload.as_ptr(), out_buf, payload.len()) };
            }
            payload.len() as i32
        }
        Err(e) => {
            unsafe { set_err(err, e) };
            -2
        }
    }
}

/// Closes an open audio stream and frees its handle safely even if recv/send is in flight.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn desk_iroh_audio_close(audio: *mut AudioStream) {
    if let Some(stream) = remove_audio_stream(audio) {
        stream.close();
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
    fn two_computers_share_one_socket_and_leaving_one_does_not_cut_off_the_other() {
        let rt = Runtime::new().unwrap();
        let ((_a, id_a, addr_a), (_b, id_b, addr_b)) = (computer(&rt), computer(&rt));
        let key = generate_key_hex();
        let bytes = parse_key(&key).unwrap().to_bytes();
        let users = || SOCKETS.blocking_lock().get(&bytes).map(|s| s.users);
        let a = Client::connect(&key, &id_a, None, &[addr_a]).unwrap();
        let b = Client::connect(&key, &id_b, None, &[addr_b]).unwrap();
        assert_eq!(users(), Some(2), "the same socket");
        let left = a.link.blocking_lock().as_ref().unwrap().conn.clone();
        a.close();
        assert!(left.close_reason().is_some(), "the computer that was left hears nothing more");
        assert_eq!(users(), Some(1));
        assert_eq!(b.request(r#"{"type":"sendText"}"#).unwrap(), "{}");
        assert!(b.sleep());
        assert_eq!(users(), None, "nobody needs it");
        assert_eq!(b.request(r#"{"type":"sendText"}"#).unwrap(), "{}");
        b.close();
        assert_eq!(users(), None);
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

    #[test]
    fn audio_close_wakes_concurrent_recv_safely() {
        let rt = Runtime::new().unwrap();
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
            if let Some(incoming) = server.accept().await {
                let conn = incoming.await.unwrap();
                if let Ok((mut send, mut recv)) = conn.accept_bi().await {
                    let mut len = [0u8; 4];
                    let _ = recv.read_exact(&mut len).await;
                    let mut req = vec![0u8; u32::from_be_bytes(len) as usize];
                    let _ = recv.read_exact(&mut req).await;
                    let ready = br#"{"type":"callAudioReady","codec":"adpcm","sampleRate":16000,"voice":"reverb"}"#;
                    let _ = send.write_all(&(ready.len() as u32).to_be_bytes()).await;
                    let _ = send.write_all(ready).await;
                    // Keep stream open without sending frames so client blocks in recv_frame.
                    tokio::time::sleep(Duration::from_secs(5)).await;
                }
            }
        });
        let addr = endpoint.addr().ip_addrs().next().unwrap().to_string();
        let id = endpoint.id().to_string();
        let client = Client::connect(&generate_key_hex(), &id, None, &[addr]).unwrap();
        let stream = client.open_audio("call-1").unwrap();
        let handle = insert_audio_stream(stream) as usize;
        let reader = std::thread::spawn(move || {
            let mut tag = 0u8;
            let mut buf = [0u8; 1024];
            let mut err: *mut c_char = std::ptr::null_mut();
            let n = unsafe { desk_iroh_audio_recv(handle as *mut AudioStream, &mut tag, buf.as_mut_ptr(), buf.len(), &mut err) };
            (n, err.is_null())
        });
        std::thread::sleep(Duration::from_millis(80));
        unsafe { desk_iroh_audio_close(handle as *mut AudioStream) };
        let (n, no_err) = reader.join().unwrap();
        assert_eq!(n, -1);
        assert!(no_err);
        client.close();
    }

    #[test]
    #[ignore = "runs against a live DESK_AUDIO_PROBE server (e.g. from Android emulator)"]
    fn live_audio_stream_probe() {
        let secret = std::env::var("DESK_PROBE_SECRET").expect("DESK_PROBE_SECRET");
        let node = std::env::var("DESK_PROBE_NODE").expect("DESK_PROBE_NODE");
        let addr = std::env::var("DESK_PROBE_ADDR").expect("DESK_PROBE_ADDR");
        let wav_path = std::env::var("DESK_PROBE_WAV").expect("DESK_PROBE_WAV");
        let wav = std::fs::read(&wav_path).expect("read wav");
        // Parse minimal 16-bit mono PCM WAV header (find "data" chunk).
        let data_pos = wav.windows(4).position(|w| w == b"data").expect("wav data chunk");
        let data_len = u32::from_le_bytes(wav[data_pos + 4..data_pos + 8].try_into().unwrap()) as usize;
        let pcm_bytes = &wav[data_pos + 8..(data_pos + 8 + data_len).min(wav.len())];
        let pcm: Vec<i16> = pcm_bytes
            .chunks_exact(2)
            .map(|c| i16::from_le_bytes([c[0], c[1]]))
            .collect();

        // Standard IMA ADPCM encoder matching CallAudioEngine.kt / remote_audio.rs.
        const INDEX_TABLE: [i8; 16] = [-1, -1, -1, -1, 2, 4, 6, 8, -1, -1, -1, -1, 2, 4, 6, 8];
        const STEP_TABLE: [i32; 89] = [
            7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66,
            73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449,
            494, 544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272,
            2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493,
            10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767,
        ];
        let encode_adpcm = |samples: &[i16]| -> Vec<u8> {
            let mut pred = i32::from(samples[0]);
            let mut idx: i32 = 0;
            let rest = samples.len() - 1;
            let mut out = Vec::with_capacity(4 + rest.div_ceil(2));
            out.extend_from_slice(&samples[0].to_le_bytes());
            out.push(0);
            out.push((rest % 2) as u8);
            let mut pending: Option<u8> = None;
            for &s in &samples[1..] {
                let step = STEP_TABLE[idx as usize];
                let mut diff = i32::from(s) - pred;
                let mut nib: u8 = 0;
                if diff < 0 { nib = 8; diff = -diff; }
                let mut delta = step >> 3;
                if diff >= step { nib |= 4; diff -= step; delta += step; }
                if diff >= (step >> 1) { nib |= 2; diff -= step >> 1; delta += step >> 1; }
                if diff >= (step >> 2) { nib |= 1; delta += step >> 2; }
                pred = if (nib & 8) != 0 { pred - delta } else { pred + delta }.clamp(-32768, 32767);
                idx = (idx + i32::from(INDEX_TABLE[nib as usize])).clamp(0, 88);
                if let Some(lo) = pending.take() { out.push(lo | (nib << 4)); } else { pending = Some(nib); }
            }
            if let Some(lo) = pending { out.push(lo); }
            out
        };

        let client = if std::env::var("DESK_PROBE_DIRECT").as_deref() == Ok("1") {
            let key = parse_key(&secret).expect("key");
            let ep_addr = build_addr(&node, None, &[addr]).expect("addr");
            let link = RUNTIME.block_on(async {
                let endpoint = Endpoint::builder(presets::Minimal)
                    .relay_mode(iroh::RelayMode::Disabled)
                    .secret_key(key.clone())
                    .bind()
                    .await
                    .expect("bind");
                let conn = dial(&endpoint, &ep_addr).await.expect("dial");
                Link { endpoint, conn }
            });
            Client { link: tokio::sync::Mutex::new(Some(link)), key, addr: ep_addr, busy: AtomicUsize::new(0) }
        } else {
            Client::connect(&secret, &node, None, &[addr]).expect("connect")
        };
        let start_resp: serde_json::Value =
            serde_json::from_str(&client.request(r#"{"type":"callStart","project":null,"incomingId":null}"#).unwrap()).unwrap();
        let call_id = start_resp["callId"].as_str().expect("callId").to_string();
        let can = start_resp["can"].as_array().cloned().unwrap_or_default();
        assert!(can.iter().any(|v| v == "audio"), "expected audio cap: {start_resp}");
        let audio = client.open_audio(&call_id).expect("open_audio");

        // Drain initial listening event.
        let (tag, payload) = audio.recv_frame().unwrap().expect("initial event");
        assert_eq!(tag, 0x13);
        eprintln!("PROBE_INIT={}", String::from_utf8_lossy(&payload));

        let mut seq = 0u32;
        let silence = encode_adpcm(&[0i16; 320]);
        for turn in 1..=2 {
            let mut up_bytes = 0usize;
            for chunk in pcm.chunks(320) {
                let mut frame = vec![0i16; 320];
                frame[..chunk.len()].copy_from_slice(chunk);
                let adpcm = encode_adpcm(&frame);
                let mut p = Vec::with_capacity(4 + adpcm.len());
                p.extend_from_slice(&seq.to_be_bytes());
                p.extend_from_slice(&adpcm);
                audio.send_frame(0x01, &p).expect("send speech");
                up_bytes += 5 + p.len();
                seq += 1;
                std::thread::sleep(Duration::from_millis(20));
            }
            let end_of_speech = std::time::Instant::now();
            // Send 800 ms of real-time trailing silence so 650 ms VAD triggers cleanly.
            for _ in 0..40 {
                let mut p = Vec::with_capacity(4 + silence.len());
                p.extend_from_slice(&seq.to_be_bytes());
                p.extend_from_slice(&silence);
                audio.send_frame(0x01, &p).expect("send silence");
                up_bytes += 5 + p.len();
                seq += 1;
                std::thread::sleep(Duration::from_millis(20));
            }
            let mut first_audio_ms: Option<u128> = None;
            let mut final_ms: Option<u128> = None;
            let mut down_frames = 0usize;
            let mut down_bytes = 0usize;
            let mut recognized = String::new();
            let mut replied = String::new();
            loop {
                let (tag, payload) = audio.recv_frame().unwrap().expect("frame");
                match tag {
                    0x11 => {
                        if first_audio_ms.is_none() {
                            first_audio_ms = Some(end_of_speech.elapsed().as_millis());
                        }
                        down_frames += 1;
                        down_bytes += 5 + payload.len();
                    }
                    0x12 => break,
                    0x13 => {
                        let ev: serde_json::Value = serde_json::from_slice(&payload).unwrap();
                        if ev["kind"] == "final" {
                            final_ms = Some(end_of_speech.elapsed().as_millis());
                            recognized = ev["text"].as_str().unwrap_or("").to_string();
                        } else if ev["kind"] == "reply" && ev["final"] == true {
                            replied = ev["text"].as_str().unwrap_or("").to_string();
                        }
                    }
                    _ => {}
                }
            }
            let total_ms = end_of_speech.elapsed().as_millis();
            assert!(down_frames > 0 && !recognized.is_empty() && !replied.is_empty(),
                "turn {turn} failed: frames={down_frames} recognized={recognized:?} replied={replied:?}");
            eprintln!(
                "PROBE_TURN={turn} stt_ms={} first_audio_ms={} total_ms={total_ms} down_frames={down_frames} up_bytes={up_bytes} down_bytes={down_bytes} recognized={recognized:?}",
                final_ms.unwrap_or(0),
                first_audio_ms.unwrap_or(0),
            );
        }
        // Verify barge-in frame works cleanly.
        audio.send_frame(0x02, &[]).expect("barge_in");
        audio.close();
        let _ = client.request(&serde_json::json!({"type":"callEnd","callId":call_id}).to_string());
        client.close();
    }
}
