//! System audio capture for meeting transcription.
//!
//! - **macOS 13+**: captures system output audio directly through
//!   ScreenCaptureKit (`SCStream` with `capturesAudio = YES`,
//!   `excludesCurrentProcessAudio = YES`) loaded dynamically via the Objective-C
//!   runtime and CoreMedia, with zero extra crate dependencies.
//! - **Windows / Linux**: documented stub for later implementation (WASAPI
//!   loopback on Windows, PipeWire monitor capture on Linux). Transcription
//!   requires selecting microphone-only explicitly on those platforms.

use super::{
    stt::RATE,
    transcription_flow::{AudioFrame, CaptureGate},
};
use serde::Serialize;
use std::sync::{Arc, mpsc};

/// CoreAudio Linear PCM format flags used by CoreMedia audio sample buffers.
pub const AUDIO_FORMAT_FLAG_IS_FLOAT: u32 = 1 << 0;
pub const AUDIO_FORMAT_FLAG_IS_BIG_ENDIAN: u32 = 1 << 1;
pub const AUDIO_FORMAT_FLAG_IS_SIGNED_INTEGER: u32 = 1 << 2;
pub const AUDIO_FORMAT_FLAG_IS_NON_INTERLEAVED: u32 = 1 << 5;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemAudioSupport {
    pub supported: bool,
    pub backend: &'static str,
    pub note: &'static str,
}

/// Honest platform capability report shown in the Głos transcription UI.
pub fn support_status() -> SystemAudioSupport {
    #[cfg(target_os = "macos")]
    {
        if objc2::available!(macos = 13.0) {
            return SystemAudioSupport {
                supported: true,
                backend: "ScreenCaptureKit",
                note: "Dźwięk systemu przez ScreenCaptureKit (macOS 13+, wymaga uprawnienia Nagrywanie ekranu).",
            };
        }
        return SystemAudioSupport {
            supported: false,
            backend: "ScreenCaptureKit",
            note: "Przechwytywanie dźwięku systemu wymaga macOS 13.0 lub nowszego.",
        };
    }
    #[cfg(target_os = "windows")]
    {
        return SystemAudioSupport {
            supported: false,
            backend: "WASAPI loopback (planowane)",
            note: "Dźwięk systemu na Windows (WASAPI loopback) zostanie dodany w kolejnym etapie - wybierz nagrywanie samego mikrofonu.",
        };
    }
    #[cfg(target_os = "linux")]
    {
        return SystemAudioSupport {
            supported: false,
            backend: "PipeWire (planowane)",
            note: "Dźwięk systemu na Linuksie (PipeWire monitor) zostanie dodany w kolejnym etapie - wybierz nagrywanie samego mikrofonu.",
        };
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        SystemAudioSupport {
            supported: false,
            backend: "unsupported",
            note: "Przechwytywanie dźwięku systemu nie jest obsługiwane na tej platformie.",
        }
    }
}

/// Decode one CoreAudio buffer list payload into mono `f32` samples at `RATE`.
///
/// Handles 32-bit float, 16-bit signed PCM, and 32-bit signed PCM, both
/// interleaved and non-interleaved, little- or big-endian, any channel count.
pub fn decode_pcm_to_mono_f32(
    buffers: &[&[u8]],
    num_frames: usize,
    channels_per_frame: usize,
    sample_rate: f64,
    bits_per_channel: u32,
    format_flags: u32,
) -> Vec<f32> {
    if buffers.is_empty()
        || num_frames == 0
        || num_frames > 192_000
        || channels_per_frame == 0
        || channels_per_frame > 32
        || !sample_rate.is_finite()
        || !(8_000.0..=192_000.0).contains(&sample_rate)
    {
        return Vec::new();
    }

    let is_float = (format_flags & AUDIO_FORMAT_FLAG_IS_FLOAT) != 0;
    let is_int = (format_flags & AUDIO_FORMAT_FLAG_IS_SIGNED_INTEGER) != 0;
    let is_be = (format_flags & AUDIO_FORMAT_FLAG_IS_BIG_ENDIAN) != 0;
    let non_interleaved = (format_flags & AUDIO_FORMAT_FLAG_IS_NON_INTERLEAVED) != 0;

    let bytes_per_sample = (bits_per_channel / 8) as usize;
    if !matches!(
        (is_float, is_int, bits_per_channel),
        (true, _, 32) | (false, true, 16) | (false, true, 32)
    ) || bytes_per_sample == 0
    {
        return Vec::new();
    }

    let read_sample = |data: &[u8], byte_idx: usize| -> Option<f32> {
        let slice = data.get(byte_idx..byte_idx + bytes_per_sample)?;
        let val = if is_float {
            let arr: [u8; 4] = slice.try_into().ok()?;
            if is_be {
                f32::from_be_bytes(arr)
            } else {
                f32::from_le_bytes(arr)
            }
        } else if bits_per_channel == 16 {
            let arr: [u8; 2] = slice.try_into().ok()?;
            let s = if is_be {
                i16::from_be_bytes(arr)
            } else {
                i16::from_le_bytes(arr)
            };
            s as f32 / i16::MAX as f32
        } else {
            let arr: [u8; 4] = slice.try_into().ok()?;
            let s = if is_be {
                i32::from_be_bytes(arr)
            } else {
                i32::from_le_bytes(arr)
            };
            s as f32 / i32::MAX as f32
        };
        Some(if val.is_finite() {
            val.clamp(-1.0, 1.0)
        } else {
            0.0
        })
    };

    let mut mono = Vec::with_capacity(num_frames);
    if non_interleaved {
        let ch_count = buffers.len().min(channels_per_frame);
        for frame in 0..num_frames {
            let mut sum = 0.0f32;
            let mut used = 0usize;
            for buf in buffers.iter().take(ch_count) {
                if let Some(s) = read_sample(buf, frame * bytes_per_sample) {
                    sum += s;
                    used += 1;
                }
            }
            if used == 0 {
                break;
            }
            mono.push((sum / used as f32).clamp(-1.0, 1.0));
        }
    } else {
        let buf = buffers[0];
        let stride = channels_per_frame * bytes_per_sample;
        for frame in 0..num_frames {
            let base = frame * stride;
            let mut sum = 0.0f32;
            let mut used = 0usize;
            for ch in 0..channels_per_frame {
                if let Some(s) = read_sample(buf, base + ch * bytes_per_sample) {
                    sum += s;
                    used += 1;
                }
            }
            if used == 0 {
                break;
            }
            mono.push((sum / used as f32).clamp(-1.0, 1.0));
        }
    }

    let rate_u32 = sample_rate.round().max(1.0) as u32;
    if rate_u32 == RATE {
        mono
    } else {
        super::mic::resample(&mono, rate_u32)
    }
}

/// Active handle keeping the platform system-audio capture stream alive.
pub struct SystemAudioStream {
    #[cfg(target_os = "macos")]
    inner: Option<macos::MacSystemAudio>,
    #[cfg(not(target_os = "macos"))]
    _private: (),
}

impl SystemAudioStream {
    /// Start capturing system audio and deliver mono 16 kHz `f32` chunks to `tx`.
    pub fn start(
        tx: mpsc::SyncSender<AudioFrame<Vec<f32>>>,
        gate: Arc<CaptureGate>,
    ) -> Result<Self, String> {
        #[cfg(target_os = "macos")]
        {
            return macos::MacSystemAudio::start(tx, gate).map(|inner| Self { inner: Some(inner) });
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = (tx, gate);
            Err(support_status().note.into())
        }
    }

    pub(super) fn take_error(&self) -> Option<String> {
        #[cfg(target_os = "macos")]
        {
            self.inner
                .as_ref()
                .and_then(macos::MacSystemAudio::take_error)
        }
        #[cfg(not(target_os = "macos"))]
        {
            None
        }
    }
}

impl Drop for SystemAudioStream {
    fn drop(&mut self) {
        #[cfg(target_os = "macos")]
        if let Some(mut inner) = self.inner.take() {
            inner.stop();
        }
    }
}

#[cfg(target_os = "macos")]
mod macos {
    use super::{AudioFrame, CaptureGate, RATE, decode_pcm_to_mono_f32};
    use block2::RcBlock;
    use objc2::rc::{Retained, autoreleasepool};
    use objc2::runtime::{AnyClass, AnyObject, AnyProtocol, Bool, ClassBuilder, NSObject, Sel};
    use objc2::{ClassType, msg_send, sel};
    use objc2_core_graphics::CGPreflightScreenCaptureAccess;
    use objc2_foundation::NSString;
    use std::collections::HashMap;
    use std::ffi::{CStr, c_char, c_void};
    use std::ptr;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::{Arc, Mutex, OnceLock, mpsc};
    use std::time::Duration;

    const AUDIO_FORMAT_LINEAR_PCM: u32 = u32::from_be_bytes(*b"lpcm");
    const SC_STREAM_OUTPUT_TYPE_AUDIO: isize = 1;
    const CM_ASSURE_16BYTE_ALIGN: u32 = 1 << 0;
    const RTLD_LAZY: i32 = 1;

    #[repr(C)]
    struct AudioStreamBasicDescription {
        m_sample_rate: f64,
        m_format_id: u32,
        m_format_flags: u32,
        m_bytes_per_packet: u32,
        m_frames_per_packet: u32,
        m_bytes_per_frame: u32,
        m_channels_per_frame: u32,
        m_bits_per_channel: u32,
        m_reserved: u32,
    }

    #[repr(C)]
    struct AudioBuffer {
        m_number_channels: u32,
        m_data_byte_size: u32,
        m_data: *mut c_void,
    }

    #[repr(C)]
    struct AudioBufferListHeader {
        m_number_buffers: u32,
        _pad: u32,
        // Followed by `m_number_buffers` AudioBuffer entries.
    }

    struct CoreMediaApi {
        data_is_ready: unsafe extern "C" fn(*const c_void) -> u8,
        get_format_desc: unsafe extern "C" fn(*const c_void) -> *const c_void,
        get_asbd: unsafe extern "C" fn(*const c_void) -> *const AudioStreamBasicDescription,
        get_num_samples: unsafe extern "C" fn(*const c_void) -> isize,
        get_audio_buffer_list: unsafe extern "C" fn(
            *const c_void,
            *mut usize,
            *mut AudioBufferListHeader,
            usize,
            *const c_void,
            *const c_void,
            u32,
            *mut *const c_void,
        ) -> i32,
    }

    unsafe extern "C" {
        fn dispatch_queue_create(label: *const c_char, attr: *const c_void) -> *mut c_void;
        fn dispatch_release(object: *mut c_void);
        fn CFRelease(cf: *const c_void);
    }

    struct SendDisplay(Retained<AnyObject>);
    // SAFETY: SCDisplay is immutable display metadata. Send it as an owned
    // retain so a completion that arrives after timeout drops it too.
    unsafe impl Send for SendDisplay {}

    static NEXT_TOKEN: AtomicU64 = AtomicU64::new(1);
    type Failure = Arc<Mutex<Option<String>>>;
    type Sink = (
        mpsc::SyncSender<AudioFrame<Vec<f32>>>,
        Arc<CaptureGate>,
        Failure,
    );
    static SINKS: OnceLock<Mutex<HashMap<u64, Sink>>> = OnceLock::new();
    static OUTPUT_CLASS: OnceLock<Result<&'static AnyClass, String>> = OnceLock::new();
    static CORE_MEDIA: OnceLock<Result<CoreMediaApi, String>> = OnceLock::new();

    fn sinks() -> &'static Mutex<HashMap<u64, Sink>> {
        SINKS.get_or_init(|| Mutex::new(HashMap::new()))
    }

    unsafe fn sym<T: Copy>(handle: *mut c_void, name: &CStr) -> Result<T, String> {
        // SAFETY: caller ensures `handle` is a valid dlopen handle and `T` matches the C ABI.
        let p = unsafe { libc::dlsym(handle, name.as_ptr()) };
        if p.is_null() {
            return Err(format!(
                "CoreMedia symbol missing: {}",
                name.to_string_lossy()
            ));
        }
        // SAFETY: function pointer has same size as `*mut c_void` on macOS.
        Ok(unsafe { std::mem::transmute_copy::<*mut c_void, T>(&p) })
    }

    fn core_media() -> Result<&'static CoreMediaApi, String> {
        CORE_MEDIA
            .get_or_init(|| {
                let sck = c"/System/Library/Frameworks/ScreenCaptureKit.framework/ScreenCaptureKit";
                let cm = c"/System/Library/Frameworks/CoreMedia.framework/CoreMedia";
                // SAFETY: loading Apple system frameworks with RTLD_LAZY.
                let sck_handle = unsafe { libc::dlopen(sck.as_ptr(), RTLD_LAZY) };
                if sck_handle.is_null() {
                    return Err("Nie udało się załadować ScreenCaptureKit.framework".into());
                }
                let cm_handle = unsafe { libc::dlopen(cm.as_ptr(), RTLD_LAZY) };
                if cm_handle.is_null() {
                    return Err("Nie udało się załadować CoreMedia.framework".into());
                }
                // SAFETY: symbols match Apple CoreMedia C declarations on 64-bit macOS.
                unsafe {
                    Ok(CoreMediaApi {
                        data_is_ready: sym(cm_handle, c"CMSampleBufferDataIsReady")?,
                        get_format_desc: sym(cm_handle, c"CMSampleBufferGetFormatDescription")?,
                        get_asbd: sym(
                            cm_handle,
                            c"CMAudioFormatDescriptionGetStreamBasicDescription",
                        )?,
                        get_num_samples: sym(cm_handle, c"CMSampleBufferGetNumSamples")?,
                        get_audio_buffer_list: sym(
                            cm_handle,
                            c"CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer",
                        )?,
                    })
                }
            })
            .as_ref()
            .map_err(Clone::clone)
    }

    fn ns_error_text(err: *mut AnyObject) -> String {
        if err.is_null() {
            return "unknown error".into();
        }
        // SAFETY: `err` is an NSError passed by ScreenCaptureKit during this call.
        unsafe {
            let desc: *mut AnyObject = msg_send![err, localizedDescription];
            if desc.is_null() {
                return "ScreenCaptureKit error".into();
            }
            if let Some(s) = Retained::retain(desc.cast::<NSString>()) {
                return s.to_string();
            }
        }
        "ScreenCaptureKit error".into()
    }

    /// Look up the retained sink owned by the active capture token.
    /// SAFETY: this is a live instance of the registered output class.
    unsafe fn sink_for(this: *mut AnyObject) -> Option<Sink> {
        let this = unsafe { this.as_ref() }?;
        let cls = OUTPUT_CLASS.get()?.as_ref().ok()?;
        let ivar = cls.instance_variable(c"_deskToken")?;
        let token = unsafe { *ivar.load::<u64>(this) };
        let guard = sinks().lock().unwrap_or_else(|e| e.into_inner());
        guard.get(&token).cloned()
    }

    unsafe extern "C-unwind" fn handle_stream_error(
        this: *mut AnyObject,
        _cmd: Sel,
        _stream: *mut AnyObject,
        error: *mut AnyObject,
    ) {
        let Some((_, _, failure)) = (unsafe { sink_for(this) }) else {
            // Normal stop removes the token before asking macOS to finish.
            return;
        };
        *failure.lock().unwrap_or_else(|e| e.into_inner()) = Some(format!(
            "System audio zakończył pracę: {}",
            ns_error_text(error)
        ));
    }

    unsafe extern "C-unwind" fn handle_sample_buffer(
        this: *mut AnyObject,
        _cmd: Sel,
        _stream: *mut AnyObject,
        sample_buffer: *mut c_void,
        output_type: isize,
    ) {
        if output_type != SC_STREAM_OUTPUT_TYPE_AUDIO || sample_buffer.is_null() {
            return;
        }
        let Ok(cm) = core_media() else {
            return;
        };
        let Some((tx, gate, _)) = (unsafe { sink_for(this) }) else {
            return;
        };
        let epoch = gate.epoch();
        if !gate.captures(epoch) {
            return;
        }

        // SAFETY: `sample_buffer` is a valid CMSampleBufferRef for the duration of this callback.
        unsafe {
            if (cm.data_is_ready)(sample_buffer) == 0 {
                return;
            }
            let fmt = (cm.get_format_desc)(sample_buffer);
            if fmt.is_null() {
                return;
            }
            let asbd_ptr = (cm.get_asbd)(fmt);
            if asbd_ptr.is_null() {
                return;
            }
            let asbd = &*asbd_ptr;
            if asbd.m_format_id != AUDIO_FORMAT_LINEAR_PCM {
                return;
            }
            let num_frames = (cm.get_num_samples)(sample_buffer);
            if num_frames <= 0 || num_frames > 192_000 {
                return;
            }

            let mut needed = 0usize;
            let _size_status = (cm.get_audio_buffer_list)(
                sample_buffer,
                &mut needed,
                ptr::null_mut(),
                0,
                ptr::null(),
                ptr::null(),
                0,
                ptr::null_mut(),
            );
            // A sizing-only call may return ArrayTooSmall while still supplying
            // the required byte count. The second call must succeed before use.
            if needed < std::mem::size_of::<AudioBufferListHeader>() || needed > 4096 {
                return;
            }
            // Vec<u64> guarantees 8-byte alignment for AudioBufferListHeader and AudioBuffer.
            let words = (needed + 7) / 8;
            let mut storage = vec![0u64; words];
            let abl_ptr = storage.as_mut_ptr().cast::<AudioBufferListHeader>();
            let mut block_buf: *const c_void = ptr::null();
            let status = (cm.get_audio_buffer_list)(
                sample_buffer,
                ptr::null_mut(),
                abl_ptr,
                needed,
                ptr::null(),
                ptr::null(),
                CM_ASSURE_16BYTE_ALIGN,
                &mut block_buf,
            );
            if status == 0 {
                let header = &*abl_ptr;
                let max_buffers = (needed - std::mem::size_of::<AudioBufferListHeader>())
                    / std::mem::size_of::<AudioBuffer>();
                let n = (header.m_number_buffers as usize).min(max_buffers);
                let bufs_ptr = abl_ptr.add(1).cast::<AudioBuffer>();
                let mut slices: Vec<&[u8]> = Vec::with_capacity(n);
                for i in 0..n {
                    let b = &*bufs_ptr.add(i);
                    if !b.m_data.is_null() && b.m_data_byte_size > 0 {
                        slices.push(std::slice::from_raw_parts(
                            b.m_data.cast::<u8>(),
                            b.m_data_byte_size as usize,
                        ));
                    }
                }
                let mono = decode_pcm_to_mono_f32(
                    &slices,
                    num_frames as usize,
                    asbd.m_channels_per_frame as usize,
                    asbd.m_sample_rate,
                    asbd.m_bits_per_channel,
                    asbd.m_format_flags,
                );
                if !mono.is_empty()
                    && let Some(frame) = gate.frame(epoch, mono)
                {
                    let _ = tx.try_send(frame);
                }
            }
            if !block_buf.is_null() {
                CFRelease(block_buf);
            }
        }
    }

    fn output_class() -> Result<&'static AnyClass, String> {
        OUTPUT_CLASS
            .get_or_init(|| {
                if let Some(existing) = AnyClass::get(c"DeskSckAudioOutput") {
                    return Ok(existing);
                }
                let mut builder = ClassBuilder::new(c"DeskSckAudioOutput", NSObject::class())
                    .ok_or_else(|| "Nie udało się utworzyć klasy DeskSckAudioOutput".to_string())?;
                builder.add_ivar::<u64>(c"_deskToken");
                for name in [c"SCStreamOutput", c"SCStreamDelegate"] {
                    if let Some(protocol) = AnyProtocol::get(name) {
                        builder.add_protocol(protocol);
                    }
                }
                // SAFETY: selectors and the raw pointer ABI match the
                // ScreenCaptureKit output and stream-delegate protocols.
                unsafe {
                    builder.add_method(
                        sel!(stream:didOutputSampleBuffer:ofType:),
                        handle_sample_buffer
                            as unsafe extern "C-unwind" fn(
                                *mut AnyObject,
                                Sel,
                                *mut AnyObject,
                                *mut c_void,
                                isize,
                            ),
                    );
                    builder.add_method(
                        sel!(stream:didStopWithError:),
                        handle_stream_error
                            as unsafe extern "C-unwind" fn(
                                *mut AnyObject,
                                Sel,
                                *mut AnyObject,
                                *mut AnyObject,
                            ),
                    );
                }
                Ok(builder.register())
            })
            .as_ref()
            .copied()
            .map_err(Clone::clone)
    }

    fn audio_configuration() -> Result<Retained<AnyObject>, String> {
        let config_class = AnyClass::get(c"SCStreamConfiguration")
            .ok_or("ScreenCaptureKit: brak klasy SCStreamConfiguration")?;
        // Audio only: no video output delegate is registered. Supply a
        // minimal frame size because the display stream still expects one.
        let config: Retained<AnyObject> = unsafe { msg_send![config_class, new] };
        unsafe {
            let _: () = msg_send![&*config, setWidth: 2usize];
            let _: () = msg_send![&*config, setHeight: 2usize];
            let _: () = msg_send![&*config, setShowsCursor: Bool::NO];
            let _: () = msg_send![&*config, setCapturesAudio: Bool::YES];
            let _: () = msg_send![&*config, setExcludesCurrentProcessAudio: Bool::YES];
            let _: () = msg_send![&*config, setSampleRate: RATE as isize];
            let _: () = msg_send![&*config, setChannelCount: 1isize];
        }
        Ok(config)
    }

    pub struct MacSystemAudio {
        token: u64,
        stream: Retained<AnyObject>,
        output: Retained<AnyObject>,
        queue: *mut c_void,
        failure: Failure,
    }

    impl MacSystemAudio {
        pub fn start(
            tx: mpsc::SyncSender<AudioFrame<Vec<f32>>>,
            gate: Arc<CaptureGate>,
        ) -> Result<Self, String> {
            if !objc2::available!(macos = 13.0) {
                return Err(
                    "Dźwięk systemu (ScreenCaptureKit) wymaga macOS 13.0 lub nowszego.".into(),
                );
            }
            if !CGPreflightScreenCaptureAccess() {
                return Err(tr!(
                    "Włącz Nagrywanie ekranu dla Desk w ustawieniach prywatności macOS, aby przechwytywać dźwięk systemu.",
                    "Enable Screen Recording for Desk in macOS Privacy & Security to capture system audio."
                )
                .into());
            }
            let _ = core_media()?;
            let out_cls = output_class()?;

            let token = NEXT_TOKEN.fetch_add(1, Ordering::Relaxed);
            let failure = Failure::default();
            sinks()
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .insert(token, (tx, gate, failure.clone()));

            let result = autoreleasepool(|_| -> Result<Self, String> {
                let content_cls = AnyClass::get(c"SCShareableContent")
                    .ok_or("ScreenCaptureKit: brak klasy SCShareableContent")?;
                let filter_cls = AnyClass::get(c"SCContentFilter")
                    .ok_or("ScreenCaptureKit: brak klasy SCContentFilter")?;
                let stream_cls =
                    AnyClass::get(c"SCStream").ok_or("ScreenCaptureKit: brak klasy SCStream")?;
                let nsarray_cls =
                    AnyClass::get(c"NSArray").ok_or("Foundation: brak klasy NSArray")?;

                // 1. Fetch primary display from SCShareableContent.
                let (disp_tx, disp_rx) = mpsc::channel::<Result<SendDisplay, String>>();
                let cb = RcBlock::new(move |content: *mut AnyObject, err: *mut AnyObject| {
                    if !err.is_null() || content.is_null() {
                        let _ =
                            disp_tx.send(Err(format!("ScreenCaptureKit: {}", ns_error_text(err))));
                        return;
                    }
                    // SAFETY: `content` is a valid SCShareableContent for this callback.
                    let first_display = unsafe {
                        let displays: *mut AnyObject = msg_send![content, displays];
                        if displays.is_null() {
                            None
                        } else {
                            let first: *mut AnyObject = msg_send![displays, firstObject];
                            Retained::retain(first)
                        }
                    };
                    let result = first_display
                        .map(SendDisplay)
                        .ok_or_else(|| "ScreenCaptureKit: nie znaleziono ekranu".into());
                    let _ = disp_tx.send(result);
                });
                // SAFETY: selector matches SCShareableContent class method.
                unsafe {
                    let _: () = msg_send![
                        content_cls,
                        getShareableContentExcludingDesktopWindows: Bool::YES,
                        onScreenWindowsOnly: Bool::NO,
                        completionHandler: &*cb
                    ];
                }
                let SendDisplay(display) =
                    disp_rx.recv_timeout(Duration::from_secs(5)).map_err(|_| {
                        "ScreenCaptureKit: przekroczono czas oczekiwania na listę ekranów"
                            .to_string()
                    })??;

                // 2. Build display content filter with no excluded windows.
                let empty_windows: Retained<AnyObject> = unsafe {
                    let raw: *mut AnyObject = msg_send![nsarray_cls, array];
                    Retained::retain(raw).ok_or("Foundation: nie udało się utworzyć NSArray")?
                };
                let filter: Retained<AnyObject> = unsafe {
                    let raw: *mut AnyObject = msg_send![filter_cls, alloc];
                    let raw: *mut AnyObject = msg_send![
                        raw,
                        initWithDisplay: &*display,
                        excludingWindows: &*empty_windows
                    ];
                    Retained::from_raw(raw)
                        .ok_or("ScreenCaptureKit: nie udało się utworzyć SCContentFilter")?
                };

                let cfg = audio_configuration()?;

                // 4. Instantiate output delegate and set its sink token.
                let output: Retained<AnyObject> = unsafe {
                    let raw: *mut AnyObject = msg_send![out_cls, new];
                    Retained::from_raw(raw)
                        .ok_or("ScreenCaptureKit: nie udało się utworzyć DeskSckAudioOutput")?
                };
                let ivar = out_cls
                    .instance_variable(c"_deskToken")
                    .ok_or("DeskSckAudioOutput missing _deskToken")?;
                // SAFETY: `_deskToken` is a registered `u64` ivar on our freshly allocated object.
                unsafe {
                    let base = Retained::as_ptr(&output) as *mut u8;
                    let slot = base.offset(ivar.offset()).cast::<u64>();
                    *slot = token;
                }

                // 5. Create stream and serial dispatch queue.
                let stream: Retained<AnyObject> = unsafe {
                    let raw: *mut AnyObject = msg_send![stream_cls, alloc];
                    let raw: *mut AnyObject = msg_send![
                        raw,
                        initWithFilter: &*filter,
                        configuration: &*cfg,
                        delegate: &*output
                    ];
                    Retained::from_raw(raw)
                        .ok_or("ScreenCaptureKit: nie udało się utworzyć SCStream")?
                };
                let queue = unsafe {
                    dispatch_queue_create(c"local.desk2.sck-audio".as_ptr(), ptr::null())
                };
                if queue.is_null() {
                    return Err("Nie udało się utworzyć kolejki dispatch dla audio".into());
                }

                let mut err: *mut AnyObject = ptr::null_mut();
                let added: Bool = unsafe {
                    msg_send![
                        &*stream,
                        addStreamOutput: &*output,
                        type: SC_STREAM_OUTPUT_TYPE_AUDIO,
                        sampleHandlerQueue: queue.cast::<AnyObject>(),
                        error: &mut err
                    ]
                };
                if !added.as_bool() {
                    unsafe { dispatch_release(queue) };
                    return Err(format!(
                        "ScreenCaptureKit addStreamOutput: {}",
                        ns_error_text(err)
                    ));
                }

                // 6. Start capture and wait for completion callback.
                let (start_tx, start_rx) = mpsc::channel::<Result<(), String>>();
                let start_cb = RcBlock::new(move |err: *mut AnyObject| {
                    if err.is_null() {
                        let _ = start_tx.send(Ok(()));
                    } else {
                        let _ = start_tx.send(Err(format!(
                            "ScreenCaptureKit startCapture: {}",
                            ns_error_text(err)
                        )));
                    }
                });
                unsafe {
                    let _: () = msg_send![&*stream, startCaptureWithCompletionHandler: &*start_cb];
                }
                if let Err(e) = start_rx
                    .recv_timeout(Duration::from_secs(5))
                    .map_err(|_| {
                        "ScreenCaptureKit: przekroczono czas startu nagrywania".to_string()
                    })
                    .and_then(|r| r)
                {
                    unsafe {
                        let mut rm_err: *mut AnyObject = ptr::null_mut();
                        let _: Bool = msg_send![
                            &*stream,
                            removeStreamOutput: &*output,
                            type: SC_STREAM_OUTPUT_TYPE_AUDIO,
                            error: &mut rm_err
                        ];
                        let _: () = msg_send![&*stream, stopCaptureWithCompletionHandler: ptr::null::<AnyObject>()];
                        dispatch_release(queue);
                    }
                    return Err(e);
                }

                Ok(Self {
                    token,
                    stream,
                    output,
                    queue,
                    failure,
                })
            });

            if result.is_err() {
                sinks()
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .remove(&token);
            }
            result
        }

        pub fn take_error(&self) -> Option<String> {
            self.failure
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .take()
        }

        pub fn stop(&mut self) {
            sinks()
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(&self.token);
            autoreleasepool(|_| {
                let (stop_tx, stop_rx) = mpsc::channel::<()>();
                let stop_cb = RcBlock::new(move |_err: *mut AnyObject| {
                    let _ = stop_tx.send(());
                });
                unsafe {
                    let mut rm_err: *mut AnyObject = ptr::null_mut();
                    let _: Bool = msg_send![
                        &*self.stream,
                        removeStreamOutput: &*self.output,
                        type: SC_STREAM_OUTPUT_TYPE_AUDIO,
                        error: &mut rm_err
                    ];
                    let _: () =
                        msg_send![&*self.stream, stopCaptureWithCompletionHandler: &*stop_cb];
                }
                let _ = stop_rx.recv_timeout(Duration::from_secs(3));
                if !self.queue.is_null() {
                    unsafe { dispatch_release(self.queue) };
                    self.queue = ptr::null_mut();
                }
            });
        }
    }
    #[test]
    fn mac_configuration_selectors_and_error_callback_need_no_capture_device() {
        if !objc2::available!(macos = 13.0) {
            return;
        }
        core_media().unwrap();
        autoreleasepool(|_| {
            let cfg = audio_configuration().unwrap();
            let captures: Bool = unsafe { msg_send![&*cfg, capturesAudio] };
            let rate: isize = unsafe { msg_send![&*cfg, sampleRate] };
            assert!(captures.as_bool());
            assert_eq!(rate, RATE as isize);

            let class = output_class().unwrap();
            let output: Retained<AnyObject> = unsafe { msg_send![class, new] };
            let token = NEXT_TOKEN.fetch_add(1, Ordering::Relaxed);
            let ivar = class.instance_variable(c"_deskToken").unwrap();
            // The test uses an Objective-C output object, no display/SCStream.
            unsafe {
                let base = Retained::as_ptr(&output) as *mut u8;
                *base.offset(ivar.offset()).cast::<u64>() = token;
            }
            let failure = Failure::default();
            let (tx, _rx) = mpsc::sync_channel(1);
            sinks()
                .lock()
                .unwrap()
                .insert(token, (tx, Arc::default(), failure.clone()));
            unsafe {
                let _: () = msg_send![&*output,
                    stream: ptr::null::<AnyObject>(),
                    didStopWithError: ptr::null::<AnyObject>()
                ];
            }
            sinks().lock().unwrap().remove(&token);
            assert!(
                failure
                    .lock()
                    .unwrap()
                    .as_ref()
                    .is_some_and(|s| s.contains("System audio"))
            );
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_interleaved_and_non_interleaved_f32_stereo_to_mono() {
        // Interleaved stereo: (0.2, 0.6), (-0.4, 0.0)
        let mut inter = Vec::new();
        for s in [0.2f32, 0.6, -0.4, 0.0] {
            inter.extend_from_slice(&s.to_le_bytes());
        }
        let out =
            decode_pcm_to_mono_f32(&[&inter], 2, 2, RATE as f64, 32, AUDIO_FORMAT_FLAG_IS_FLOAT);
        assert_eq!(out.len(), 2);
        assert!((out[0] - 0.4).abs() < 1e-5);
        assert!((out[1] + 0.2).abs() < 1e-5);

        // Non-interleaved stereo: ch0=[0.2, -0.4], ch1=[0.6, 0.0]
        let mut ch0 = Vec::new();
        let mut ch1 = Vec::new();
        for s in [0.2f32, -0.4] {
            ch0.extend_from_slice(&s.to_le_bytes());
        }
        for s in [0.6f32, 0.0] {
            ch1.extend_from_slice(&s.to_le_bytes());
        }
        let out = decode_pcm_to_mono_f32(
            &[&ch0, &ch1],
            2,
            2,
            RATE as f64,
            32,
            AUDIO_FORMAT_FLAG_IS_FLOAT | AUDIO_FORMAT_FLAG_IS_NON_INTERLEAVED,
        );
        assert_eq!(out.len(), 2);
        assert!((out[0] - 0.4).abs() < 1e-5);
        assert!((out[1] + 0.2).abs() < 1e-5);
    }

    #[test]
    fn decodes_signed_i16_and_i32_and_resamples_48k_to_16k() {
        let mut i16_buf = Vec::new();
        for _ in 0..480 {
            i16_buf.extend_from_slice(&(i16::MAX / 2).to_le_bytes());
        }
        let out = decode_pcm_to_mono_f32(
            &[&i16_buf],
            480,
            1,
            48_000.0,
            16,
            AUDIO_FORMAT_FLAG_IS_SIGNED_INTEGER,
        );
        assert_eq!(out.len(), 160);
        assert!((out[0] - 0.5).abs() < 0.01);

        let mut i32_buf = Vec::new();
        for _ in 0..4 {
            i32_buf.extend_from_slice(&(-(i32::MAX / 4)).to_le_bytes());
            i32_buf.extend_from_slice(&(i32::MAX / 4).to_le_bytes());
        }
        let out32 = decode_pcm_to_mono_f32(
            &[&i32_buf],
            4,
            2,
            RATE as f64,
            32,
            AUDIO_FORMAT_FLAG_IS_SIGNED_INTEGER,
        );
        assert_eq!(out32.len(), 4);
        assert!(out32.iter().all(|v| v.abs() < 1e-4));
    }

    #[test]
    fn rejects_empty_invalid_or_unsupported_formats() {
        assert!(
            decode_pcm_to_mono_f32(&[], 10, 1, 16_000.0, 32, AUDIO_FORMAT_FLAG_IS_FLOAT).is_empty()
        );
        assert!(
            decode_pcm_to_mono_f32(&[&[0u8; 8]], 2, 1, 0.0, 32, AUDIO_FORMAT_FLAG_IS_FLOAT)
                .is_empty()
        );
        assert!(
            decode_pcm_to_mono_f32(
                &[&[0u8; 8]],
                2,
                1,
                16_000.0,
                24,
                AUDIO_FORMAT_FLAG_IS_SIGNED_INTEGER
            )
            .is_empty()
        );
    }

    #[test]
    fn support_status_reports_platform_backend_honestly() {
        let st = support_status();
        assert!(!st.backend.is_empty());
        assert!(!st.note.is_empty());
        #[cfg(target_os = "macos")]
        assert_eq!(st.backend, "ScreenCaptureKit");
        #[cfg(target_os = "windows")]
        assert!(!st.supported);
        #[cfg(target_os = "linux")]
        assert!(!st.supported);
    }
}
